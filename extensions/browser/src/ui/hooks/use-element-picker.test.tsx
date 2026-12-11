/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SpiritDesktopWebViewPageApi } from "@spiritagent/extension-toolkit/desktop-ui";
import { useElementPicker } from "./use-element-picker.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function createWebViewMock(): SpiritDesktopWebViewPageApi {
  return {
    viewId: "wv-1",
    navigate: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    getState: vi.fn(),
    capture: vi.fn(async () => "data:image/png;base64,PICK"),
    executeScript: vi.fn(async () => false),
    insertCss: vi.fn(async () => "css-key-1"),
    removeCss: vi.fn(async () => undefined),
    openDevTools: vi.fn(),
    closeDevTools: vi.fn(),
    setInteractive: vi.fn(),
    destroy: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
    onNewWindow: vi.fn(() => () => undefined),
    onDevToolsToggle: vi.fn(() => () => undefined),
  };
}

test("useElementPicker injects picker, exits on Escape, and logs cleanup errors", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const webView = createWebViewMock();
  webView.executeScript = vi.fn(async (code: string) => {
    if (code.includes("window.__spiritPickerCleanup=null;")) {
      throw new Error("Cleanup script failed");
    }
    return false;
  });
  webView.removeCss = vi.fn(async () => {
    throw new Error("Remove CSS failed");
  });

  const page = { addAttachment: vi.fn(async () => undefined) };
  const webViewRef = { current: webView };

  const { result } = renderHook(() =>
    useElementPicker({
      webViewRef,
      page,
      showNewTab: false,
      webViewReady: true,
      visible: true,
      pageUrl: "http://127.0.0.1:3000/",
      navigationToken: 0,
    }),
  );

  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(true);
  expect(webView.insertCss).toHaveBeenCalledOnce();

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(false);
  expect(warnSpy).toHaveBeenCalledWith(
    "[browser] picker cleanup script failed:",
    expect.any(Error),
  );
  expect(warnSpy).toHaveBeenCalledWith("[browser] picker remove CSS failed:", expect.any(Error));
});

test("useElementPicker captures selected element, attaches it, and resets on navigation", async () => {
  let rafCallback: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafCallback = cb;
    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

  const webView = createWebViewMock();
  webView.executeScript = vi.fn(async (code: string) => {
    if (code === "window.__spiritPickerDone || false") {
      return true;
    }
    if (code === "window.__spiritPickerResult") {
      return {
        x: 10,
        y: 20,
        width: 100,
        height: 40,
        tagName: "BUTTON",
        outerHTML: "<button>Click</button>",
      };
    }
    return undefined;
  });

  const page = { addAttachment: vi.fn(async () => undefined) };
  const webViewRef = { current: webView };

  const { result, rerender } = renderHook(
    ({ navigationToken }) =>
      useElementPicker({
        webViewRef,
        page,
        showNewTab: false,
        webViewReady: true,
        visible: true,
        pageUrl: "http://127.0.0.1:3000/",
        navigationToken,
      }),
    { initialProps: { navigationToken: 0 } },
  );

  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(true);

  await act(async () => {
    rafCallback?.(16);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(webView.capture).toHaveBeenCalledWith({ x: 10, y: 20, width: 100, height: 40 });
  expect(page.addAttachment).toHaveBeenCalledWith({
    kind: "browserElement",
    tagName: "button",
    outerHtml: "<button>Click</button>",
    screenshotDataUrl: "data:image/png;base64,PICK",
    pageUrl: "http://127.0.0.1:3000/",
  });
  expect(result.current.isPickerActive).toBe(false);

  // Re-activate picker and verify navigationToken change deactivates it immediately.
  act(() => {
    result.current.togglePicker();
  });
  expect(result.current.isPickerActive).toBe(true);

  rerender({ navigationToken: 1 });
  expect(result.current.isPickerActive).toBe(false);
});

test("useElementPicker removes CSS and logs warning if exited while insertCss is in flight", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let resolveInsertCss!: (key: string) => void;
  const webView = createWebViewMock();
  webView.insertCss = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        resolveInsertCss = resolve;
      }),
  );
  webView.removeCss = vi.fn(async () => {
    throw new Error("Late removeCss failed");
  });

  const page = { addAttachment: vi.fn(async () => undefined) };
  const webViewRef = { current: webView };

  const { result } = renderHook(() =>
    useElementPicker({
      webViewRef,
      page,
      showNewTab: false,
      webViewReady: true,
      visible: true,
      pageUrl: "http://127.0.0.1:3000/",
      navigationToken: 0,
    }),
  );

  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
  });
  expect(webView.insertCss).toHaveBeenCalledOnce();

  await act(async () => {
    result.current.exitPicker();
    await Promise.resolve();
  });

  await act(async () => {
    resolveInsertCss("late-css-key");
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(webView.removeCss).toHaveBeenCalledWith("late-css-key");
  expect(warnSpy).toHaveBeenCalledWith(
    "[browser] picker remove cancelled CSS failed:",
    expect.any(Error),
  );
});
