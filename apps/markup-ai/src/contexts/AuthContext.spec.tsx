import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import * as React from "react";
import { AuthProvider, useAuth, type AuthContextType } from "./AuthContext";
import * as userSettings from "../utils/userSettings";
import {
  createMockAppConfig,
  createLoadingAppConfigMock,
  createErrorAppConfigMock,
  createInvalidAppConfigMock,
} from "../../test/utils/authTestHelpers";

// Create mock Auth0 client instance that will be shared
const mockAuthMethods = {
  isAuthenticated: vi.fn(),
  getTokenSilently: vi.fn(),
  getTokenWithPopup: vi.fn(),
  getUser: vi.fn(),
  getIdTokenClaims: vi.fn(),
  loginWithPopup: vi.fn(),
  logout: vi.fn(),
};

// Mock the Auth0Client class
vi.mock("@auth0/auth0-spa-js", () => {
  return {
    Auth0Client: class {
      isAuthenticated = mockAuthMethods.isAuthenticated;
      getTokenSilently = mockAuthMethods.getTokenSilently;
      getTokenWithPopup = mockAuthMethods.getTokenWithPopup;
      getUser = mockAuthMethods.getUser;
      getIdTokenClaims = mockAuthMethods.getIdTokenClaims;
      loginWithPopup = mockAuthMethods.loginWithPopup;
      logout = mockAuthMethods.logout;
    },
  };
});

// Mock user settings
vi.mock("../utils/userSettings", () => ({
  setApiKey: vi.fn(),
  clearAllUserSettings: vi.fn(),
  getUserSettings: vi.fn().mockReturnValue({ apiKey: null }),
}));

// Mock useAppConfig hook
const mockUseAppConfig = vi.fn();
vi.mock("../hooks/useAppConfig", () => ({
  useAppConfig: () =>
    mockUseAppConfig() as ReturnType<typeof import("../hooks/useAppConfig").useAppConfig>,
}));

/** Build an unsigned JWT carrying the given claims (e.g. org_id / org_name). */
function makeJwt(payload: Record<string, unknown>): string {
  const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64url({ alg: "none", typ: "JWT" })}.${b64url(payload)}.`;
}

// Test component that uses the auth context
const TestComponent = () => {
  const auth = useAuth();
  return (
    <div>
      <div data-testid="loading">{auth.isLoading.toString()}</div>
      <div data-testid="authenticated">{auth.isAuthenticated.toString()}</div>
      <div data-testid="user-email">{(auth.user?.email as string) || "no-email"}</div>
      <div data-testid="token">{auth.token ? "has-token" : "no-token"}</div>
      <div data-testid="error">{auth.error || "no-error"}</div>
      <button onClick={() => auth.loginWithPopup()}>Login</button>
      <button onClick={() => auth.logout()}>Logout</button>
      <button onClick={() => auth.getAccessToken()}>Get Token</button>
    </div>
  );
};

describe("AuthContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default config
    mockUseAppConfig.mockReturnValue(createMockAppConfig());
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("should throw error when useAuth is used outside AuthProvider", () => {
    // Suppress console.error for this test
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => {
      const Component = () => {
        useAuth();
        return null;
      };
      render(<Component />);
    }).toThrow("useAuth must be used within an AuthProvider");

    consoleError.mockRestore();
  });

  it("should show loading state while config is loading", () => {
    mockUseAppConfig.mockReturnValue(createLoadingAppConfigMock());

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    // The loading state should include config loading
    expect(screen.getByTestId("loading")).toHaveTextContent("true");
  });

  it("should handle configuration error from useAppConfig", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    mockUseAppConfig.mockReturnValue(createErrorAppConfigMock("Failed to load config"));

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(screen.getByTestId("error")).toHaveTextContent("Failed to load config");
    expect(userSettings.setApiKey).toHaveBeenCalledWith(null);

    consoleError.mockRestore();
  });

  it("should handle missing auth0 config in appConfig", async () => {
    mockUseAppConfig.mockReturnValue(
      createMockAppConfig({
        config: {},
      }),
    );

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(screen.getByTestId("error")).toHaveTextContent(
      "Failed to load authentication configuration",
    );
  });

  it("should handle invalid auth0 config (missing domain)", async () => {
    mockUseAppConfig.mockReturnValue(
      createMockAppConfig({
        config: {
          auth0: {
            domain: "",
            clientId: "test-client-id",
            audience: "test-audience",
          },
        },
      }),
    );

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(screen.getByTestId("error")).toHaveTextContent("Invalid authentication configuration");
    expect(userSettings.setApiKey).toHaveBeenCalledWith(null);
  });

  it("should initialize with unauthenticated state", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(screen.getByTestId("user-email")).toHaveTextContent("no-email");
    expect(screen.getByTestId("token")).toHaveTextContent("no-token");
    expect(screen.getByTestId("error")).toHaveTextContent("no-error");
    expect(userSettings.setApiKey).toHaveBeenCalledWith(null);
  });

  it("should restore authenticated session with token", async () => {
    const mockUser = { email: "test@example.com", sub: "user123" };
    const mockToken = "test-access-token";

    mockAuthMethods.isAuthenticated.mockResolvedValue(true);
    mockAuthMethods.getTokenSilently.mockResolvedValue(mockToken);
    mockAuthMethods.getUser.mockResolvedValue(mockUser);

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(screen.getByTestId("user-email")).toHaveTextContent("test@example.com");
    expect(screen.getByTestId("token")).toHaveTextContent("has-token");
    expect(userSettings.setApiKey).toHaveBeenCalledWith(mockToken);
  });

  it("should clear session when token fetch fails (expired token)", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(true);
    mockAuthMethods.getTokenSilently.mockRejectedValue(new Error("Token expired"));

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    // Should NOT be authenticated when token fetch fails (expired/invalid token)
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(screen.getByTestId("user-email")).toHaveTextContent("no-email");
    expect(screen.getByTestId("token")).toHaveTextContent("no-token");
    // Should clear localStorage when token is invalid
    expect(userSettings.clearAllUserSettings).toHaveBeenCalled();
  });

  describe("failed session restore (refresh token retry loop)", () => {
    type TokenOptions = { cacheMode?: string } | undefined;

    /** An Auth0 SDK `GenericError`-shaped rejection, e.g. `invalid_grant`. */
    const auth0Error = (code: string, description: string) =>
      Object.assign(new Error(description), { error: code, error_description: description });

    /**
     * Program `getTokenSilently` the way the SDK behaves: `networkResult` is what
     * a real token request does, `cachedToken` what a `cache-only` read finds.
     */
    const mockTokenCalls = (
      networkResult: () => Promise<string>,
      cachedToken: () => string | undefined = () => undefined,
    ) => {
      mockAuthMethods.getTokenSilently.mockImplementation((options: TokenOptions) =>
        options?.cacheMode === "cache-only" ? Promise.resolve(cachedToken()) : networkResult(),
      );
    };

    /** Calls that would have sent a token request (everything but cache-only reads). */
    const tokenRequests = () =>
      (mockAuthMethods.getTokenSilently.mock.calls as [TokenOptions][]).filter(
        ([options]) => options?.cacheMode !== "cache-only",
      );

    /** Fire every trigger of the cross-location auth check and let it settle. */
    const fireAuthCheckTriggers = async () => {
      for (const trigger of [
        () => globalThis.dispatchEvent(new StorageEvent("storage")),
        () => globalThis.dispatchEvent(new Event("focus")),
        () => document.dispatchEvent(new Event("visibilitychange")),
      ]) {
        await act(async () => {
          trigger();
          await Promise.resolve();
        });
      }
    };

    const renderAndWaitForSignedOut = async () => {
      render(
        <AuthProvider>
          <TestComponent />
        </AuthProvider>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("loading")).toHaveTextContent("false");
      });
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    };

    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      mockAuthMethods.getIdTokenClaims.mockResolvedValue({ __raw: "session-1" });
      mockAuthMethods.getUser.mockResolvedValue({ email: "test@example.com" });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      mockAuthMethods.getTokenSilently.mockReset();
      mockAuthMethods.getIdTokenClaims.mockReset();
      mockAuthMethods.logout.mockReset();
    });

    it.each(["invalid_grant", "missing_refresh_token"])(
      "clears the Auth0 cache and stops retrying when the session is rejected (%s)",
      async (code) => {
        // Like the real SDK: a rejected refresh leaves the cached ID token in place,
        // so isAuthenticated() stays true until logout() clears the cache.
        let auth0CacheCleared = false;
        mockAuthMethods.isAuthenticated.mockImplementation(() =>
          Promise.resolve(!auth0CacheCleared),
        );
        mockAuthMethods.logout.mockImplementation(() => {
          auth0CacheCleared = true;
          return Promise.resolve();
        });
        mockTokenCalls(() => Promise.reject(auth0Error(code, "Unknown or invalid refresh token.")));

        await renderAndWaitForSignedOut();

        expect(mockAuthMethods.logout).toHaveBeenCalledWith({ openUrl: false });
        expect(userSettings.clearAllUserSettings).toHaveBeenCalled();

        await fireAuthCheckTriggers();
        await fireAuthCheckTriggers();

        // Exactly one token request for one dead refresh token.
        expect(tokenRequests()).toHaveLength(1);
        expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
      },
    );

    it("keeps the Auth0 session on a transient failure and retries only after the cooldown", async () => {
      const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      mockTokenCalls(() => Promise.reject(new TypeError("Failed to fetch")));

      await renderAndWaitForSignedOut();

      // The refresh token may still be valid, so the session is not thrown away...
      expect(mockAuthMethods.logout).not.toHaveBeenCalled();

      // ...but the still-cached session must not be sent again on every event.
      await fireAuthCheckTriggers();
      await fireAuthCheckTriggers();
      expect(tokenRequests()).toHaveLength(1);

      // Once the cooldown has passed, the next check retries and can recover.
      now.mockReturnValue(1_000_000 + 30_000);
      mockTokenCalls(() => Promise.resolve("recovered-token"));
      await act(async () => {
        globalThis.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
      });
      expect(tokenRequests()).toHaveLength(2);
    });

    // Only the allowlisted codes end a session. Anything else, including codes
    // we have never seen (an Auth0 outage answering 5xx), must keep the shared
    // refresh token and take the cooldown path.
    it.each([
      "timeout",
      "too_many_requests",
      "request_error",
      "service_unavailable",
      "access_denied",
      "Service Unavailable",
    ])("does not sign the user out on the Auth0 error code %s", async (code) => {
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      mockTokenCalls(() => Promise.reject(auth0Error(code, code)));

      await renderAndWaitForSignedOut();
      await fireAuthCheckTriggers();

      expect(mockAuthMethods.logout).not.toHaveBeenCalled();
      expect(tokenRequests()).toHaveLength(1);
    });

    it("picks up a session another location stored during the cooldown, without a token request", async () => {
      vi.spyOn(Date, "now").mockReturnValue(1_000_000);
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      const sharedCache: { token?: string } = {};
      mockTokenCalls(
        () => Promise.reject(auth0Error("timeout", "Timeout")),
        () => sharedCache.token,
      );

      await renderAndWaitForSignedOut();

      // Still in the cooldown and nothing new in the cache: stay signed out.
      await fireAuthCheckTriggers();
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");

      // Another location signs in (or finishes the refresh) and its storage
      // event reaches this frame while the cooldown is still running.
      sharedCache.token = "token-from-other-location";
      await act(async () => {
        globalThis.dispatchEvent(new StorageEvent("storage"));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
      });
      expect(userSettings.setApiKey).toHaveBeenCalledWith("token-from-other-location");
      expect(tokenRequests()).toHaveLength(1);
    });

    it("does not wipe a session another location stored while the rejected request was in flight", async () => {
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      // The cache holds session-1 when the request starts and session-2 (a new
      // sign-in from another location) by the time Auth0 rejects session-1.
      let rejectStaleRequest: (err: unknown) => void = () => {};
      mockAuthMethods.getIdTokenClaims.mockResolvedValue({ __raw: "session-1" });
      mockAuthMethods.getTokenSilently
        .mockImplementationOnce(
          () =>
            new Promise<string>((_resolve, reject) => {
              rejectStaleRequest = reject;
            }),
        )
        .mockResolvedValue("token-of-session-2");

      render(
        <AuthProvider>
          <TestComponent />
        </AuthProvider>,
      );
      await waitFor(() => {
        expect(mockAuthMethods.getTokenSilently).toHaveBeenCalledTimes(1);
      });

      mockAuthMethods.getIdTokenClaims.mockResolvedValue({ __raw: "session-2" });
      await act(async () => {
        rejectStaleRequest(auth0Error("invalid_grant", "Unknown or invalid refresh token."));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
      });
      expect(mockAuthMethods.logout).not.toHaveBeenCalled();
      expect(userSettings.clearAllUserSettings).not.toHaveBeenCalled();
      expect(userSettings.setApiKey).toHaveBeenCalledWith("token-of-session-2");
    });

    it("stops after the second attempt when the cached session keeps being replaced", async () => {
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      // Every rejected request finds a different session in the cache afterwards,
      // so the cache is never ours to clear. The restore must still give up.
      let sessionNumber = 1;
      mockAuthMethods.getIdTokenClaims.mockImplementation(() =>
        Promise.resolve({ __raw: `session-${String(sessionNumber)}` }),
      );
      mockTokenCalls(() => {
        sessionNumber += 1;
        return Promise.reject(auth0Error("invalid_grant", "Unknown or invalid refresh token."));
      });

      await renderAndWaitForSignedOut();

      expect(tokenRequests()).toHaveLength(2);
      // The session in the cache is not the one Auth0 rejected: keep it.
      expect(mockAuthMethods.logout).not.toHaveBeenCalled();

      // The cooldown is set, so auth checks send nothing more.
      await fireAuthCheckTriggers();
      await fireAuthCheckTriggers();
      expect(tokenRequests()).toHaveLength(2);
      expect(mockAuthMethods.logout).not.toHaveBeenCalled();
    });

    it("waits for the cooldown when the token request resolves without a token", async () => {
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      mockTokenCalls(() => Promise.resolve(""));

      await renderAndWaitForSignedOut();

      expect(mockAuthMethods.logout).not.toHaveBeenCalled();
      expect(userSettings.setApiKey).not.toHaveBeenCalled();

      await fireAuthCheckTriggers();
      await fireAuthCheckTriggers();
      expect(tokenRequests()).toHaveLength(1);
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    });

    it("falls back to the cooldown when the rejected session cannot be cleared", async () => {
      // logout() fails, so the rejected session stays in the Auth0 cache and
      // isAuthenticated() stays true: only the cooldown stops the next request.
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      mockAuthMethods.logout.mockRejectedValue(new Error("storage unavailable"));
      mockTokenCalls(() =>
        Promise.reject(auth0Error("invalid_grant", "Unknown or invalid refresh token.")),
      );

      await renderAndWaitForSignedOut();

      expect(mockAuthMethods.logout).toHaveBeenCalledTimes(1);

      await fireAuthCheckTriggers();
      await fireAuthCheckTriggers();
      expect(tokenRequests()).toHaveLength(1);
      expect(mockAuthMethods.logout).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    });

    it("shares one token request between overlapping restore triggers", async () => {
      let resolveToken: (token: string) => void = () => {};
      mockAuthMethods.isAuthenticated.mockResolvedValue(true);
      mockAuthMethods.getTokenSilently.mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveToken = resolve;
          }),
      );

      render(
        <AuthProvider>
          <TestComponent />
        </AuthProvider>,
      );
      await waitFor(() => {
        expect(mockAuthMethods.getTokenSilently).toHaveBeenCalledTimes(1);
      });

      // Auth checks arriving while the first restore is still in flight.
      await fireAuthCheckTriggers();
      expect(mockAuthMethods.getTokenSilently).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveToken("shared-token");
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
      });
      expect(mockAuthMethods.getTokenSilently).toHaveBeenCalledTimes(1);
    });
  });

  it("should handle initialization error", async () => {
    mockAuthMethods.isAuthenticated.mockRejectedValue(new Error("Init error"));

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("error")).toHaveTextContent("Init error");
  });

  it("should handle loginWithPopup successfully", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    const mockUser = { email: "test@example.com", sub: "user123" };
    const mockToken = "new-access-token";

    mockAuthMethods.loginWithPopup.mockResolvedValue(undefined);
    mockAuthMethods.getTokenSilently.mockResolvedValue(mockToken);
    mockAuthMethods.getUser.mockResolvedValue(mockUser);

    act(() => {
      fireEvent.click(screen.getByText("Login"));
    });

    await waitFor(
      () => {
        expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
      },
      { timeout: 3000 },
    );

    expect(screen.getByTestId("user-email")).toHaveTextContent("test@example.com");
    expect(screen.getByTestId("token")).toHaveTextContent("has-token");
  });

  it("should handle loginWithPopup with getTokenSilently failure and fallback to getTokenWithPopup", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    const mockUser = { email: "test@example.com", sub: "user123" };
    const mockToken = "popup-token";

    mockAuthMethods.loginWithPopup.mockResolvedValue(undefined);
    mockAuthMethods.getTokenSilently.mockRejectedValue(new Error("Silent token error"));
    mockAuthMethods.getTokenWithPopup.mockResolvedValue(mockToken);
    mockAuthMethods.getUser.mockResolvedValue(mockUser);

    act(() => {
      fireEvent.click(screen.getByText("Login"));
    });

    await waitFor(
      () => {
        expect(mockAuthMethods.getTokenWithPopup).toHaveBeenCalled();
      },
      { timeout: 3000 },
    );

    await waitFor(
      () => {
        expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
      },
      { timeout: 3000 },
    );
  });

  it("should handle loginWithPopup failure when both token methods fail", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    let authContext!: AuthContextType;
    const TestComponentWithAuth = () => {
      authContext = useAuth();
      return <TestComponent />;
    };

    render(
      <AuthProvider>
        <TestComponentWithAuth />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    mockAuthMethods.loginWithPopup.mockResolvedValue(undefined);
    mockAuthMethods.getTokenSilently.mockRejectedValue(new Error("Silent token error"));
    mockAuthMethods.getTokenWithPopup.mockRejectedValue(new Error("Popup token error"));

    // Assert that loginWithPopup rejects with the expected error
    await expect(authContext.loginWithPopup()).rejects.toThrow("Popup token error");

    // Verify the error is displayed in the UI
    await waitFor(
      () => {
        expect(screen.getByTestId("error")).toHaveTextContent("Popup token error");
      },
      { timeout: 1000 },
    );
  });

  it("should handle loginWithPopup error", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    let authContext!: AuthContextType;
    const TestComponentWithAuth = () => {
      authContext = useAuth();
      return <TestComponent />;
    };

    render(
      <AuthProvider>
        <TestComponentWithAuth />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    mockAuthMethods.loginWithPopup.mockRejectedValue(new Error("Login failed"));

    // Assert that loginWithPopup rejects with the expected error
    await expect(authContext.loginWithPopup()).rejects.toThrow("Login failed");

    // Verify the error is displayed in the UI
    await waitFor(
      () => {
        expect(screen.getByTestId("error")).toHaveTextContent("Login failed");
      },
      { timeout: 1000 },
    );
  });

  it("should handle loginWithPopup when auth0 client is not configured", async () => {
    mockUseAppConfig.mockReturnValue(createInvalidAppConfigMock());

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    // The error is already set during initialization due to invalid config
    expect(screen.getByTestId("error")).toHaveTextContent("Invalid authentication configuration");
  });

  it("should throw error when loginWithPopup is called without auth0 client", async () => {
    // Use invalid config so auth0Ref stays null
    mockUseAppConfig.mockReturnValue(createInvalidAppConfigMock());

    let testError: unknown = null;
    let authContext!: AuthContextType;

    const TestComponentThatCapturesAuth = () => {
      authContext = useAuth();
      return <div>Test</div>;
    };

    render(
      <AuthProvider>
        <TestComponentThatCapturesAuth />
      </AuthProvider>,
    );

    // Wait for the error state to be set
    await waitFor(() => {
      expect(authContext.error).toBeTruthy();
    });

    // Try to call loginWithPopup and catch the error
    try {
      await authContext.loginWithPopup();
    } catch (e) {
      testError = e;
    }

    expect((testError as Error).message).toBe("Authentication is not configured");
  });

  it("should handle getAccessToken with auth0 client", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    const mockToken = "fresh-token";
    mockAuthMethods.getTokenSilently.mockResolvedValue(mockToken);

    act(() => {
      fireEvent.click(screen.getByText("Get Token"));
    });

    await waitFor(
      () => {
        expect(screen.getByTestId("token")).toHaveTextContent("has-token");
      },
      { timeout: 3000 },
    );

    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
  });

  it("should handle getAccessToken failure and return stored key", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);
    vi.mocked(userSettings.getUserSettings).mockReturnValue({
      apiKey: "stored-token",
    });

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    mockAuthMethods.getTokenSilently.mockRejectedValue(new Error("Token error"));

    act(() => {
      fireEvent.click(screen.getByText("Get Token"));
    });

    // Give it time to attempt token fetch and fall back to stored
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(userSettings.getUserSettings).toHaveBeenCalled();
  });

  it("should handle logout successfully", async () => {
    const mockUser = { email: "test@example.com", sub: "user123" };
    const mockToken = "test-access-token";

    mockAuthMethods.isAuthenticated.mockResolvedValue(true);
    mockAuthMethods.getTokenSilently.mockResolvedValue(mockToken);
    mockAuthMethods.getUser.mockResolvedValue(mockUser);
    mockAuthMethods.logout.mockResolvedValue(undefined);

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    });

    act(() => {
      fireEvent.click(screen.getByText("Logout"));
    });

    await waitFor(() => {
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("user-email")).toHaveTextContent("no-email");
    expect(screen.getByTestId("token")).toHaveTextContent("no-token");
    expect(userSettings.clearAllUserSettings).toHaveBeenCalled();
    expect(mockAuthMethods.logout).toHaveBeenCalledWith({ openUrl: false });
  });

  it("switchOrganization re-auths with the org param and updates the current org", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    let authContext!: AuthContextType;
    const TestComponentWithAuth = () => {
      authContext = useAuth();
      return <div data-testid="org-name">{authContext.currentOrgName ?? "none"}</div>;
    };

    render(
      <AuthProvider>
        <TestComponentWithAuth />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("org-name")).toHaveTextContent("none");
    });

    const orgToken = makeJwt({ org_id: "org_acme", org_name: "acme" });
    mockAuthMethods.loginWithPopup.mockResolvedValue(undefined);
    mockAuthMethods.getTokenSilently.mockResolvedValue(orgToken);
    mockAuthMethods.getUser.mockResolvedValue({ email: "test@example.com" });

    await act(async () => {
      await authContext.switchOrganization("org_acme");
    });

    expect(mockAuthMethods.loginWithPopup).toHaveBeenCalledWith({
      authorizationParams: { organization: "org_acme" },
    });
    expect(userSettings.setApiKey).toHaveBeenCalledWith(orgToken);

    await waitFor(() => {
      expect(screen.getByTestId("org-name")).toHaveTextContent("acme");
    });
  });

  it("switchOrganization surfaces an error and clears the switching flag on failure", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    let authContext!: AuthContextType;
    const TestComponentWithAuth = () => {
      authContext = useAuth();
      return <div data-testid="switching">{authContext.isSwitchingOrg.toString()}</div>;
    };

    render(
      <AuthProvider>
        <TestComponentWithAuth />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(authContext).toBeDefined();
    });

    mockAuthMethods.loginWithPopup.mockRejectedValue(new Error("Popup closed"));

    await expect(authContext.switchOrganization("org_acme")).rejects.toThrow("Popup closed");

    await waitFor(() => {
      expect(screen.getByTestId("switching")).toHaveTextContent("false");
    });
    expect(authContext.error).toBe("Popup closed");
  });

  it("switchOrganization throws and stays unauthenticated when no token is returned", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    let authContext!: AuthContextType;
    const TestComponentWithAuth = () => {
      authContext = useAuth();
      return <TestComponent />;
    };

    render(
      <AuthProvider>
        <TestComponentWithAuth />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    // Popup "succeeds" but the silent token fetch yields nothing — the context
    // must not flip to isAuthenticated=true with a null token.
    mockAuthMethods.loginWithPopup.mockResolvedValue(undefined);
    mockAuthMethods.getTokenSilently.mockResolvedValue(null);
    mockAuthMethods.getUser.mockResolvedValue({ email: "test@example.com" });

    await expect(authContext.switchOrganization("org_acme")).rejects.toThrow(/no access token/i);

    await waitFor(() => {
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    });
    expect(screen.getByTestId("token")).toHaveTextContent("no-token");
    expect(authContext.isSwitchingOrg).toBe(false);
  });

  it("should handle non-Error exceptions during initialization", async () => {
    mockAuthMethods.isAuthenticated.mockRejectedValue("String error");

    render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    expect(screen.getByTestId("error")).toHaveTextContent("String error");
  });

  it("should handle non-Error exceptions during login", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    let authContext!: AuthContextType;
    const TestComponentWithAuth = () => {
      authContext = useAuth();
      return <TestComponent />;
    };

    render(
      <AuthProvider>
        <TestComponentWithAuth />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    mockAuthMethods.loginWithPopup.mockRejectedValue("Login string error");

    // Assert that loginWithPopup rejects with the expected error
    await expect(authContext.loginWithPopup()).rejects.toBe("Login string error");

    // Verify the error is displayed in the UI
    await waitFor(
      () => {
        expect(screen.getByTestId("error")).toHaveTextContent("Login string error");
      },
      { timeout: 1000 },
    );
  });

  it("should cleanup on unmount", async () => {
    mockAuthMethods.isAuthenticated.mockResolvedValue(false);

    const { unmount } = render(
      <AuthProvider>
        <TestComponent />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading")).toHaveTextContent("false");
    });

    // Unmount should not cause any errors
    unmount();
  });
});
