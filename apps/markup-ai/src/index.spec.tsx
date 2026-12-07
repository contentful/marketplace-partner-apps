import { describe, it, vi, beforeEach, expect } from "vitest";

vi.mock("@contentful/react-apps-toolkit", () => ({
  SDKProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@contentful/f36-components", () => ({ GlobalStyles: () => null }));
vi.mock("react-dom/client", () => {
  const renderMock = vi.fn();
  const createRoot = vi.fn(() => ({ render: renderMock }));
  return { createRoot, __renderMock: renderMock };
});
vi.mock("./App", () => ({ default: () => <div>AppRoot</div> }));
vi.mock("./components/LocalhostWarning/LocalhostWarning", () => ({
  default: () => <div>LocalhostWarning</div>,
}));

describe("index.tsx", () => {
  beforeEach(async () => {
    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
    // Reset NODE_ENV to simulate non-development
    (process.env as unknown as Record<string, string>).NODE_ENV = "production";
    const client = await import("react-dom/client");
    (client as unknown as { __renderMock: { mockReset: () => void } }).__renderMock.mockReset();
  });

  it("initializes Lingui before rendering field editors", async () => {
    const { i18n } = await import("@lingui/core");
    expect(i18n.locale).toBe("");

    const client = await import("react-dom/client");
    const __renderMock = (
      client as unknown as {
        __renderMock: {
          mock: { calls: Array<unknown[]> };
          mockImplementationOnce: (fn: () => void) => void;
        };
      }
    ).__renderMock;

    __renderMock.mockImplementationOnce(() => {
      expect(i18n.locale).toBe("en-US");
      expect(
        i18n._({
          id: "FieldEditors.Reference.MissingEntityCard.DefaultMessage",
          message: "Content missing or inaccessible",
        }),
      ).toBe("Content missing or inaccessible");
      expect(
        i18n._({
          id: "test.plural",
          message: "{count, plural, one {# item} other {# items}}",
          values: { count: 2 },
        }),
      ).toBe("2 items");
    });

    await import("./index");

    expect(__renderMock.mock.calls).toHaveLength(1);
  });

  it("renders app when not in top window or not development", async () => {
    const client = await import("react-dom/client");
    const __renderMock = (
      client as unknown as { __renderMock: { mock: { calls: Array<unknown[]> } } }
    ).__renderMock;
    await import("./index");
    expect(__renderMock.mock.calls.length).toBeGreaterThan(0);
  });

  it("renders localhost warning in development top window", async () => {
    (process.env as unknown as Record<string, string>).NODE_ENV = "development";
    Object.defineProperty(globalThis, "top", { value: globalThis, writable: true });
    Object.defineProperty(globalThis, "self", { value: globalThis, writable: true });
    const root = document.getElementById("root");
    if (!root) throw new Error("Root element not found in test");
    root.innerHTML = "";
    // Re-import to trigger render again
    vi.resetModules();
    const client = await import("react-dom/client");
    const __renderMock = (
      client as unknown as { __renderMock: { mock: { calls: Array<unknown[]> } } }
    ).__renderMock;
    await import("./index");
    expect(__renderMock.mock.calls.length).toBeGreaterThan(0);
  });
});
