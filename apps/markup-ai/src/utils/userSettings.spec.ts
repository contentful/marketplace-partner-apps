import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAllUserSettings, getUserSettings, setApiKey } from "./userSettings";

describe("userSettings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns apiKey=null when no key is stored", () => {
    expect(getUserSettings()).toEqual({ apiKey: null });
  });

  it("persists an apiKey and reads it back", () => {
    setApiKey("token-123");
    expect(getUserSettings().apiKey).toBe("token-123");
    expect(localStorage.getItem("markupai.apiKey")).toBe("token-123");
  });

  it("removes the apiKey when set to null", () => {
    setApiKey("token-123");
    setApiKey(null);
    expect(getUserSettings().apiKey).toBeNull();
    expect(localStorage.getItem("markupai.apiKey")).toBeNull();
  });

  it("clearAllUserSettings wipes the apiKey", () => {
    setApiKey("token-123");
    clearAllUserSettings();
    expect(getUserSettings().apiKey).toBeNull();
  });

  // Other locations are separate frames and get the browser's own storage event.
  // A synthetic one on this window re-enters AuthContext's auth check, which is
  // how a single failed session restore became an endless token-refresh loop.
  it("does not dispatch a storage event on its own window when the apiKey changes", () => {
    const listener = vi.fn();
    globalThis.addEventListener("storage", listener);

    setApiKey("token-123");
    setApiKey(null);
    setApiKey("token-456");
    clearAllUserSettings();

    expect(listener).not.toHaveBeenCalled();

    globalThis.removeEventListener("storage", listener);
  });
});
