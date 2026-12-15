import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { AuthProvider, useAuth } from "./AuthContext";
import { getUserSettings } from "../utils/userSettings";
import { createMockAppConfig } from "../../test/utils/authTestHelpers";

/**
 * Runs AuthProvider against the real Auth0 SDK and the real userSettings (only
 * the network is faked) to cover what the mocked specs cannot: that the SDK
 * keeps its cache after a rejected refresh, and that our recovery clears it.
 *
 * Regression: a revoked refresh token made the app send the same dead token to
 * Auth0's /oauth/token in an endless loop (one request per round trip).
 */

const mockUseAppConfig = vi.fn();
vi.mock("../hooks/useAppConfig", () => ({
  useAppConfig: () =>
    mockUseAppConfig() as ReturnType<typeof import("../hooks/useAppConfig").useAppConfig>,
}));

const AUTH0 = {
  domain: "test-domain.auth0.com",
  clientId: "test-client-id",
  audience: "test-audience",
};
const { domain, clientId, audience } = AUTH0;
const SCOPE = "openid profile email offline_access";
const TOKEN_CACHE_KEY = `@@auth0spajs@@::${clientId}::${audience}::${SCOPE}`;
const ID_TOKEN_CACHE_KEY = `@@auth0spajs@@::${clientId}::@@user@@`;
const API_KEY_STORAGE_KEY = "markupai.apiKey";

/** Write a session into the Auth0 SDK's localStorage cache, as a sign-in would. */
function storeAuth0Session(session: {
  idToken: string;
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires; negative for one already expired. */
  accessTokenTtl: number;
}) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  localStorage.setItem(
    ID_TOKEN_CACHE_KEY,
    JSON.stringify({
      id_token: session.idToken,
      decodedToken: {
        claims: { __raw: session.idToken, sub: "auth0|user", exp: nowSeconds + 86400 },
        user: { sub: "auth0|user", email: "test@example.com" },
      },
    }),
  );
  localStorage.setItem(
    TOKEN_CACHE_KEY,
    JSON.stringify({
      body: {
        client_id: clientId,
        access_token: session.accessToken,
        refresh_token: session.refreshToken,
        scope: SCOPE,
        oauthTokenScope: SCOPE,
        expires_in: 86400,
        token_type: "Bearer",
        audience,
      },
      expiresAt: nowSeconds + session.accessTokenTtl,
    }),
  );
}

/** The state a browser is left in once its refresh token has been revoked. */
function seedSessionWithDeadRefreshToken() {
  storeAuth0Session({
    idToken: "cached.id.token",
    accessToken: "expired-access-token",
    refreshToken: "revoked-refresh-token",
    // Access token already expired, so the SDK has to use the refresh token.
    accessTokenTtl: -3600,
  });
  localStorage.setItem(API_KEY_STORAGE_KEY, "expired-access-token");
}

/** What another location leaves in the shared cache after a successful sign-in. */
function storeFreshSessionFromAnotherLocation() {
  storeAuth0Session({
    idToken: "fresh.id.token",
    accessToken: "fresh-access-token",
    refreshToken: "fresh-refresh-token",
    accessTokenTtl: 3600,
  });
  localStorage.setItem(API_KEY_STORAGE_KEY, "fresh-access-token");
}

const invalidGrantResponse = () =>
  new Response(
    JSON.stringify({
      error: "invalid_grant",
      error_description: "Unknown or invalid refresh token.",
    }),
    { status: 403, headers: { "Content-Type": "application/json" } },
  );

const tokenRequests = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes("/oauth/token"));

const AuthState = () => {
  const { isLoading, isAuthenticated } = useAuth();
  return (
    <div>
      <div data-testid="loading">{String(isLoading)}</div>
      <div data-testid="authenticated">{String(isAuthenticated)}</div>
    </div>
  );
};

describe("AuthContext with the real Auth0 SDK: rejected refresh token", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    mockUseAppConfig.mockReturnValue(createMockAppConfig({ config: { auth0: AUTH0 } }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Auth0's answer for a revoked or unknown refresh token.
    fetchMock.mockReset();
    fetchMock.mockImplementation(() => Promise.resolve(invalidGrantResponse()));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("sends the dead refresh token once, clears the Auth0 cache and never retries", async () => {
    seedSessionWithDeadRefreshToken();

    render(
      <AuthProvider>
        <AuthState />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(tokenRequests(fetchMock)).toHaveLength(1);
    expect(String(tokenRequests(fetchMock)[0][0])).toContain(domain);

    // Nothing of the rejected session is left to retry with.
    expect(localStorage.getItem(TOKEN_CACHE_KEY)).toBeNull();
    expect(localStorage.getItem(ID_TOKEN_CACHE_KEY)).toBeNull();
    expect(getUserSettings().apiKey).toBeNull();

    // Every trigger of the cross-location auth check, repeatedly.
    for (let round = 0; round < 3; round++) {
      for (const trigger of [
        () => globalThis.dispatchEvent(new StorageEvent("storage")),
        () => globalThis.dispatchEvent(new Event("focus")),
        () => document.dispatchEvent(new Event("visibilitychange")),
      ]) {
        await act(async () => {
          trigger();
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
    }

    expect(tokenRequests(fetchMock)).toHaveLength(1);
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
  });

  it("keeps a session another location stored while the rejected request was in flight", async () => {
    seedSessionWithDeadRefreshToken();
    // The user signs in again from another location before Auth0's rejection of
    // the old refresh token arrives here.
    fetchMock.mockImplementation(() => {
      storeFreshSessionFromAnotherLocation();
      return Promise.resolve(invalidGrantResponse());
    });

    render(
      <AuthProvider>
        <AuthState />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    });

    // The stale rejection must not delete the new session or its API key.
    expect(localStorage.getItem(TOKEN_CACHE_KEY)).toContain("fresh-refresh-token");
    expect(localStorage.getItem(ID_TOKEN_CACHE_KEY)).toContain("fresh.id.token");
    expect(getUserSettings().apiKey).toBe("fresh-access-token");
    expect(tokenRequests(fetchMock)).toHaveLength(1);
  });

  it("after a network failure, picks up a session stored by another location without a token request", async () => {
    seedSessionWithDeadRefreshToken();
    fetchMock.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));

    render(
      <AuthProvider>
        <AuthState />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    // A network failure is not a rejection: the session stays in the cache.
    expect(localStorage.getItem(TOKEN_CACHE_KEY)).toContain("revoked-refresh-token");
    // The SDK retries a failed fetch itself; this is all one restore attempt.
    const requestsForOneAttempt = tokenRequests(fetchMock).length;
    expect(requestsForOneAttempt).toBeGreaterThan(0);

    // Inside the cooldown, auth checks send nothing.
    await act(async () => {
      globalThis.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(tokenRequests(fetchMock)).toHaveLength(requestsForOneAttempt);
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");

    // Another location signs in; its storage event arrives during the cooldown.
    storeFreshSessionFromAnotherLocation();
    await act(async () => {
      globalThis.dispatchEvent(new StorageEvent("storage"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await waitFor(() => {
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    });
    expect(getUserSettings().apiKey).toBe("fresh-access-token");
    expect(tokenRequests(fetchMock)).toHaveLength(requestsForOneAttempt);
  });
});
