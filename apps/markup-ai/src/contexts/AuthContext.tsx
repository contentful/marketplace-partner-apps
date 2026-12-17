import React, {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Auth0Client, PopupLoginOptions } from "@auth0/auth0-spa-js";
import { getUserSettings, setApiKey, clearAllUserSettings } from "../utils/userSettings";
import { useAppConfig } from "../hooks/useAppConfig";
import { queryClient } from "../hooks/useApiClient";
import { AGENT_SELECTION_STORAGE_KEY, AGENT_CONFIG_STORAGE_KEY } from "../constants/storageKeys";
import { getOrgInfoFromToken } from "../utils/jwt";

type AuthState = {
  isLoading: boolean;
  isAuthenticated: boolean;
  user: Record<string, unknown> | null;
  token: string | null;
  error: string | null;
  /** True while a `switchOrganization` re-auth is in flight. */
  isSwitchingOrg: boolean;
};

export type AuthContextType = {
  isLoading: boolean;
  isAuthenticated: boolean;
  user: Record<string, unknown> | null;
  token: string | null;
  error: string | null;
  /** Auth0 organization id (e.g. `org_xxx`) from the current access token's `org_id` claim. */
  currentOrgId: string | null;
  /** Auth0 organization machine name from the current access token's `org_name` claim. */
  currentOrgName: string | null;
  /** True while a `switchOrganization` re-auth is in flight. */
  isSwitchingOrg: boolean;
  loginWithPopup: (options?: PopupLoginOptions) => Promise<string | null>;
  getAccessToken: () => Promise<string | null>;
  logout: () => Promise<void>;
  /**
   * Re-authenticate into a different Auth0 organization via popup, scoping the
   * new access token (and its `org_id` / `org_name` claims) to `organizationId`.
   * On success `currentOrgId` / `currentOrgName` update and org-scoped caches
   * are dropped so the next reads resolve against the new org.
   */
  switchOrganization: (organizationId: string) => Promise<void>;
};

const AuthContext = createContext<AuthContextType | null>(null);

/**
 * How long a failed session restore blocks further token requests while a
 * session is still in the Auth0 cache (a failure that is not a rejection, or a
 * session we must not or could not clear). Storage, focus and visibility events
 * may send the next request once it has passed. It starts when the failed
 * request returns, so the 30 s periodic auth check usually lands just inside
 * it: a frame woken only by that check retries about every 60 s.
 */
const RESTORE_RETRY_COOLDOWN_MS = 30000;

/**
 * A restore runs a second time only when the session in the shared cache was
 * replaced while the first token request was in flight.
 */
const MAX_RESTORE_ATTEMPTS = 2;

/**
 * The only Auth0 error codes that mean the stored session is gone for good:
 * `invalid_grant` (Auth0 rejected the refresh token: revoked, expired or unknown)
 * and `missing_refresh_token` (the SDK has no refresh token to send).
 *
 * This is an allowlist on purpose. Clearing the session deletes a refresh token
 * that every frame shares, so a code we did not anticipate (an Auth0 outage
 * answering 5xx, a rate limit, a timeout) must not be read as a rejection: it
 * takes the cooldown path instead, which costs one token request per interval.
 */
const TERMINAL_AUTH_ERROR_CODES = new Set(["invalid_grant", "missing_refresh_token"]);

/** True when the error says the stored session can never be refreshed again. */
function isTerminalAuthError(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("error" in err)) return false;
  const code = err.error;
  return typeof code === "string" && TERMINAL_AUTH_ERROR_CODES.has(code);
}

/**
 * Identifies the session currently in the Auth0 cache (by its raw ID token)
 * without a network request. Null when there is none. The cache is shared by
 * every location, so it can change while a token request is in flight.
 */
async function getCachedSessionId(auth0Client: Auth0Client): Promise<string | null> {
  try {
    const claims = await auth0Client.getIdTokenClaims();
    return claims?.__raw ?? null;
  } catch {
    return null;
  }
}

// Removed getAuthConfig function - now using useAppConfig hook

interface AuthProviderProps {
  children: React.ReactNode;
}

export function AuthProvider({ children }: Readonly<AuthProviderProps>) {
  const auth0Ref = useRef<Auth0Client | null>(null);
  // The restore currently running, shared by every trigger (init, storage, focus,
  // visibility, poll) so overlapping triggers cost a single token request.
  const restoreInFlightRef = useRef<Promise<void> | null>(null);
  // Earliest time (epoch ms) the auth check may start another restore after a
  // failed one. See RESTORE_RETRY_COOLDOWN_MS.
  const restoreRetryAfterRef = useRef(0);
  const [{ isLoading, isAuthenticated, user, token, error, isSwitchingOrg }, setState] =
    useState<AuthState>(() => ({
      isLoading: true,
      isAuthenticated: false,
      user: null,
      token: null,
      error: null,
      isSwitchingOrg: false,
    }));

  // Fetch configuration from API instead of environment variables
  const { config: appConfig, isLoading: configLoading, error: configError } = useAppConfig();

  // Helper: Handle config errors and invalid config
  const handleConfigError = useCallback((mounted: boolean, error?: string | null) => {
    console.error("[Auth] Configuration error:", error);
    setApiKey(null);
    if (mounted) {
      setState((s) => ({
        ...s,
        isLoading: false,
        isAuthenticated: false,
        token: null,
        error: error || "Failed to load authentication configuration",
      }));
    }
  }, []);

  // Helper: Restore authenticated session
  const restoreSession = useCallback(
    (
      auth0Client: Auth0Client,
      mounted: boolean,
      { cacheOnly = false }: { cacheOnly?: boolean } = {},
    ): Promise<void> => {
      if (restoreInFlightRef.current) {
        return restoreInFlightRef.current;
      }

      // Helper: Clear session when token is invalid/expired
      const clearSession = () => {
        clearAllUserSettings();
        if (mounted) {
          setState({
            isLoading: false,
            isAuthenticated: false,
            user: null,
            token: null,
            error: null,
            isSwitchingOrg: false,
          });
        }
      };

      // Helper: Adopt a token the Auth0 SDK handed us
      const applySession = async (accessToken: string) => {
        const userInfo = await auth0Client.getUser();
        restoreRetryAfterRef.current = 0;
        setApiKey(accessToken);
        if (mounted) {
          setState({
            isLoading: false,
            isAuthenticated: true,
            user: userInfo || null,
            token: accessToken,
            error: null,
            isSwitchingOrg: false,
          });
        }
      };

      // Helper: Restore during the cooldown. Reads the shared Auth0 cache and
      // never sends a token request, so it is safe on every storage/focus event.
      // It picks up a valid session another location has stored since our
      // failure (a sign-in, or a refresh that finished there); on a miss it
      // leaves the state and the cooldown as they are.
      const restoreFromCache = async () => {
        let cachedToken: string | undefined;
        try {
          cachedToken = await auth0Client.getTokenSilently({ cacheMode: "cache-only" });
        } catch {
          return;
        }
        if (cachedToken) {
          await applySession(cachedToken);
        }
      };

      // Helper: Stop a failed restore from being retried straight away. The Auth0
      // SDK keeps its cached ID token and refresh token after a failed refresh, so
      // `isAuthenticated()` stays true and every auth check would send the same
      // dead refresh token again. Resolves to true when the restore should run
      // again right now.
      const handleRestoreFailure = async (
        err: unknown,
        sessionBefore: string | null,
        canRetry: boolean,
      ): Promise<boolean> => {
        let auth0CacheCleared = false;
        if (isTerminalAuthError(err)) {
          // The rejection is about the session we sent. If another location has
          // stored a different one meanwhile (the user signed in again while our
          // request was in flight), clearing the cache would delete the new
          // session: leave it alone and restore from it instead.
          // (An emptied cache is not a new session: another frame already cleared
          // the rejected one, and clearing it again is harmless.)
          const sessionNow = await getCachedSessionId(auth0Client);
          const sessionReplaced = sessionNow !== null && sessionNow !== sessionBefore;
          if (sessionReplaced && canRetry) {
            return true;
          }
          if (!sessionReplaced) {
            try {
              // Auth0 rejected the session: drop the SDK cache (no redirect in an
              // embedded app) so `isAuthenticated()` turns false and the user is
              // sent back to sign-in.
              await auth0Client.logout({ openUrl: false });
              auth0CacheCleared = true;
            } catch (logoutErr) {
              console.warn("[Auth] Failed to clear the rejected session:", logoutErr);
            }
          }
        }
        if (!auth0CacheCleared) {
          // A session is still cached (transient failure, or a new session we
          // must not delete), so the auth check will want to restore it again:
          // make token requests wait. Cache-only restores stay allowed.
          restoreRetryAfterRef.current = Date.now() + RESTORE_RETRY_COOLDOWN_MS;
        }
        clearSession();
        return false;
      };

      const run = async () => {
        for (let attempt = 1; attempt <= MAX_RESTORE_ATTEMPTS; attempt++) {
          const sessionBefore = await getCachedSessionId(auth0Client);
          let accessToken: string | null;
          try {
            accessToken = await auth0Client.getTokenSilently();
          } catch (err) {
            // Token fetch failed - token is expired or invalid
            console.warn("[Auth] Failed to restore session, token may be expired:", err);
            const retry = await handleRestoreFailure(
              err,
              sessionBefore,
              attempt < MAX_RESTORE_ATTEMPTS,
            );
            if (retry) continue;
            return;
          }

          // Only proceed if we successfully got a valid token
          if (!accessToken) {
            restoreRetryAfterRef.current = Date.now() + RESTORE_RETRY_COOLDOWN_MS;
            clearSession();
            return;
          }

          await applySession(accessToken);
          return;
        }
      };

      const inFlight = (cacheOnly ? restoreFromCache() : run()).finally(() => {
        restoreInFlightRef.current = null;
      });
      restoreInFlightRef.current = inFlight;
      return inFlight;
    },
    [],
  );

  // Helper: Clear authentication state
  const clearAuthState = useCallback((mounted: boolean) => {
    setApiKey(null);
    if (mounted) {
      setState((s) => ({ ...s, isLoading: false, isAuthenticated: false }));
    }
  }, []);

  // Helper: Set authentication error state
  const setAuthError = useCallback((mounted: boolean, error: unknown) => {
    if (mounted) {
      setState((s) => ({
        ...s,
        isLoading: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        // Wait for configuration to be loaded
        if (configLoading) {
          return; // Still loading configuration
        }

        // Handle configuration error
        if (configError || !appConfig?.auth0) {
          handleConfigError(mounted, configError);
          return;
        }

        const { domain, clientId, audience } = appConfig.auth0;

        if (!domain || !clientId || !audience) {
          handleConfigError(mounted, "Invalid authentication configuration");
          return;
        }

        auth0Ref.current = new Auth0Client({
          domain,
          clientId,
          authorizationParams: {
            audience,
            scope: "openid profile email offline_access",
          },
          cacheLocation: "localstorage",
          useRefreshTokens: true,
        });

        // Restore session if present
        const authed = await auth0Ref.current.isAuthenticated();
        if (authed) {
          await restoreSession(auth0Ref.current, mounted);
          return;
        }

        // Clear any old API key that might be stored and set not authenticated
        clearAuthState(mounted);
      } catch (e) {
        setAuthError(mounted, e);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [
    appConfig,
    configLoading,
    configError,
    handleConfigError,
    restoreSession,
    clearAuthState,
    setAuthError,
  ]);

  // Listen for storage events to detect auth changes from other locations (e.g., Dialog, Config)
  // This handles the case when user logs in/out from another Contentful location
  useEffect(() => {
    let checkingAuth = false;

    const checkAuthState = async () => {
      const auth0Client = auth0Ref.current;
      if (!auth0Client || checkingAuth) return;
      checkingAuth = true;

      try {
        const currentApiKey = getUserSettings().apiKey;
        const nowAuthenticated = await auth0Client.isAuthenticated();
        // A restore that just failed without clearing the Auth0 cache must not
        // send another token request on every storage/focus event. During the
        // cooldown it may only read the shared cache, which is how this frame
        // picks up a session another location has stored in the meantime.
        const restoreOptions = { cacheOnly: Date.now() < restoreRetryAfterRef.current };

        setState((prevState) => {
          const wasAuthenticated = prevState.isAuthenticated;

          if (nowAuthenticated && !wasAuthenticated) {
            // User logged in from another location - trigger session restore
            void restoreSession(auth0Client, true, restoreOptions);
          } else if (!nowAuthenticated && wasAuthenticated) {
            // User logged out from another location - clear state
            return {
              isLoading: false,
              isAuthenticated: false,
              user: null,
              token: null,
              error: null,
              isSwitchingOrg: false,
            };
          } else if (nowAuthenticated && !currentApiKey) {
            // Session exists but API key was cleared - restore it
            void restoreSession(auth0Client, true, restoreOptions);
          }
          return prevState;
        });
      } catch {
        // Ignore errors from auth check
      } finally {
        checkingAuth = false;
      }
    };

    // Wrap checkAuthState to use as event handler
    const handleStorageEvent = () => {
      void checkAuthState();
    };

    // Listen for storage events (triggered when localStorage changes from another tab/iframe)
    globalThis.addEventListener("storage", handleStorageEvent);

    // Also check on visibility change (when tab/iframe becomes visible again)
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void checkAuthState();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Check on window focus (useful for embedded iframes)
    const handleFocus = () => {
      void checkAuthState();
    };
    globalThis.addEventListener("focus", handleFocus);

    // Fallback periodic check every 30 seconds as a safety net for edge cases
    // in Contentful's iframe-based architecture. Only check when document is visible
    // to minimize CPU/network overhead.
    const intervalId = globalThis.setInterval(() => {
      if (document.visibilityState === "visible") {
        void checkAuthState();
      }
    }, 30000);

    return () => {
      globalThis.removeEventListener("storage", handleStorageEvent);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      globalThis.removeEventListener("focus", handleFocus);
      globalThis.clearInterval(intervalId);
    };
  }, [restoreSession]);

  const loginWithPopup = useCallback(async (options?: PopupLoginOptions) => {
    if (!auth0Ref.current) {
      throw new Error("Authentication is not configured");
    }

    setState((s) => ({ ...s, isLoading: true, error: null }));

    try {
      await auth0Ref.current.loginWithPopup(options);
      let accessToken: string | null = null;
      try {
        const t = await auth0Ref.current.getTokenSilently();
        accessToken = t;
      } catch {
        try {
          // Fallback to explicit popup token fetch if silent fails
          const t2 = await auth0Ref.current.getTokenWithPopup(options);
          accessToken = t2 ?? null;
        } catch (err) {
          setState((s) => ({
            ...s,
            isLoading: false,
            error: err instanceof Error ? err.message : String(err),
          }));
          throw err;
        }
      }
      const userInfo = await auth0Ref.current.getUser();
      if (accessToken) setApiKey(accessToken);
      const newState = {
        isLoading: false,
        isAuthenticated: true,
        user: userInfo || null,
        token: accessToken,
        error: null,
        isSwitchingOrg: false,
      };
      setState(newState);
      return accessToken;
    } catch (err) {
      setState((s) => ({
        ...s,
        isLoading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
      throw err;
    }
  }, []);

  const getAccessToken = useCallback(async () => {
    if (auth0Ref.current) {
      const t = await auth0Ref.current.getTokenSilently().catch(() => null);
      if (t) {
        setApiKey(t);
        setState((s) => ({ ...s, token: t, isAuthenticated: true }));
        return t;
      }
    }
    const stored = getUserSettings().apiKey;
    return stored;
  }, []);

  const logout = useCallback(async () => {
    clearAllUserSettings();
    const newState = {
      isLoading: false,
      isAuthenticated: false,
      user: null,
      token: null,
      error: null,
      isSwitchingOrg: false,
    };
    setState(newState);
    if (auth0Ref.current) {
      // In an embedded app, avoid full-page redirect
      await auth0Ref.current.logout({ openUrl: false });
    }
  }, []);

  // Re-authenticate into a different Auth0 organization. Auth0's SDK has no
  // "switch org" primitive, so we re-run the popup login with the
  // `organization` parameter; on success the new access token carries the
  // target org's `org_id` / `org_name` claims.
  const switchOrganization = useCallback(async (organizationId: string) => {
    if (!auth0Ref.current) {
      throw new Error("Authentication is not configured");
    }
    if (!organizationId) {
      return;
    }
    setState((s) => ({ ...s, isSwitchingOrg: true, error: null }));
    try {
      await auth0Ref.current.loginWithPopup({
        authorizationParams: { organization: organizationId },
      });
      // Fetch explicitly scoped to the new org rather than a bare
      // getTokenSilently(), which could return a token for the previous org
      // from the SDK cache during this transition.
      const accessToken = await auth0Ref.current.getTokenSilently({
        authorizationParams: { organization: organizationId },
      });
      // A successful popup that yields no token would otherwise leave the
      // context lying (isAuthenticated=true, token=null). Treat it as a failed
      // switch: throw so the catch below resets isSwitchingOrg and surfaces the
      // error, and the success setState is never reached.
      if (!accessToken) {
        throw new Error("No access token returned after organization switch");
      }
      const userInfo = await auth0Ref.current.getUser();
      setApiKey(accessToken);

      // The previous org's agent selection/config (sessionStorage) and cached
      // API responses (react-query) reference targets / style guides from the
      // old org. Token-fingerprinted query keys already prevent cross-org
      // bleed, but we clear both so nothing stale flashes before refetch.
      // The global queryClient.clear() is safe here: the only non-org-scoped
      // data is the Auth0 app config, which lives in useAppConfig's plain React
      // state (not react-query), so clearing the cache can't trigger a
      // user-visible config refetch mid-popup.
      sessionStorage.removeItem(AGENT_SELECTION_STORAGE_KEY);
      sessionStorage.removeItem(AGENT_CONFIG_STORAGE_KEY);
      queryClient.clear();

      setState((s) => ({
        ...s,
        isAuthenticated: true,
        user: userInfo || null,
        token: accessToken,
        error: null,
        isSwitchingOrg: false,
      }));
    } catch (err) {
      setState((s) => ({
        ...s,
        isSwitchingOrg: false,
        error: err instanceof Error ? err.message : String(err),
      }));
      throw err instanceof Error ? err : new Error(String(err));
    }
  }, []);

  // Derive the active org from the access token's claims. Present only when the
  // user authenticated against a specific Auth0 organization.
  const { orgId: currentOrgId, orgName: currentOrgName } = useMemo(
    () => (token ? getOrgInfoFromToken(token) : { orgId: null, orgName: null }),
    [token],
  );

  const contextValue: AuthContextType = useMemo(
    () => ({
      isLoading: isLoading || configLoading, // Include configuration loading in overall loading state
      isAuthenticated,
      user,
      token,
      error: error || configError, // Include configuration errors
      currentOrgId,
      currentOrgName,
      isSwitchingOrg,
      loginWithPopup,
      getAccessToken,
      logout,
      switchOrganization,
    }),
    [
      isLoading,
      configLoading,
      isAuthenticated,
      user,
      token,
      error,
      configError,
      currentOrgId,
      currentOrgName,
      isSwitchingOrg,
      loginWithPopup,
      getAccessToken,
      logout,
      switchOrganization,
    ],
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
