export type UserSettings = {
  apiKey: string | null;
};

const STORAGE_KEYS = {
  apiKey: "markupai.apiKey",
} as const;

export function getUserSettings(): UserSettings {
  if (typeof globalThis === "undefined") {
    return { apiKey: null };
  }
  return {
    apiKey: localStorage.getItem(STORAGE_KEYS.apiKey),
  };
}

// Neither writer dispatches a `storage` event on its own window. The browser
// already delivers a real one to every other same-origin frame (the other
// Contentful locations), and this window updates its own state directly. A
// synthetic event here re-entered the auth check in AuthContext and turned one
// failed session restore into an endless retry loop.
export function setApiKey(apiKey: string | null) {
  if (typeof globalThis === "undefined") return;
  if (apiKey) {
    localStorage.setItem(STORAGE_KEYS.apiKey, apiKey);
  } else {
    localStorage.removeItem(STORAGE_KEYS.apiKey);
  }
}

export function clearAllUserSettings() {
  if (typeof globalThis === "undefined") return;
  localStorage.removeItem(STORAGE_KEYS.apiKey);
}
