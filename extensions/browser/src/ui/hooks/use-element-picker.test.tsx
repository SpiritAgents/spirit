/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SpiritDesktopWebViewPageApi } from "@spiritagent/extension-sdk";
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

test("useElementPicker exits on Escape even when cleanup fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const webView = createWebViewMock();
  vi.mocked(webView.executeScript)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("Cleanup failed"));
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
  expect(webView.removeCss).toHaveBeenCalledWith("css-key-1");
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

  act(() => {
    result.current.togglePicker();
  });
  expect(result.current.isPickerActive).toBe(true);

  rerender({ navigationToken: 1 });
  expect(result.current.isPickerActive).toBe(false);
});

test("useElementPicker removes late CSS if exited while insertCss is in flight", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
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
});

test("useElementPicker cleans up injected overlay if exited while buildPickerInjectScript is in flight", async () => {
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  let resolveInject!: () => void;
  const webView = createWebViewMock();
  vi.mocked(webView.executeScript).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveInject = resolve;
      }),
  );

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

  await act(async () => {
    result.current.exitPicker();
    await Promise.resolve();
  });
  const scripts = vi.mocked(webView.executeScript).mock.calls;
  expect(scripts).toHaveLength(2);
  expect(scripts[1]?.[0]).not.toBe(scripts[0]?.[0]);

  // When the cancelled inject script resolves late, cleanup script must run again so no overlay leaks.
  await act(async () => {
    resolveInject();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(scripts).toHaveLength(3);
  expect(scripts[2]).toEqual(scripts[1]);
  expect(webView.insertCss).not.toHaveBeenCalled();
});

test("useElementPicker does not exit a reopened picker when a cancelled capture resolves late", async () => {
  let rafCallback: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafCallback = cb;
    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

  let resolveCapture!: (dataUrl: string) => void;
  let pickerDone = true;
  const webView = createWebViewMock();
  webView.executeScript = vi.fn(async (code: string) => {
    if (code === "window.__spiritPickerDone || false") {
      return pickerDone;
    }
    if (code === "window.__spiritPickerResult") {
      return {
        x: 5,
        y: 5,
        width: 50,
        height: 20,
        tagName: "DIV",
        outerHTML: "<div>Box</div>",
      };
    }
    return undefined;
  });
  webView.capture = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        resolveCapture = resolve;
      }),
  );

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

  await act(async () => {
    rafCallback?.(16);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(webView.capture).toHaveBeenCalledOnce();

  pickerDone = false;
  await act(async () => {
    result.current.exitPicker();
    await Promise.resolve();
  });
  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(true);

  await act(async () => {
    resolveCapture("data:image/png;base64,STALE");
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(page.addAttachment).not.toHaveBeenCalled();
  expect(result.current.isPickerActive).toBe(true);
});

test("useElementPicker does not reinject on pageUrl changes and attaches with the latest pageUrl", async () => {
  let rafCallback: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafCallback = cb;
    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

  let pickerDone = false;
  const webView = createWebViewMock();
  webView.executeScript = vi.fn(async (code: string) => {
    if (code === "window.__spiritPickerDone || false") {
      return pickerDone;
    }
    if (code === "window.__spiritPickerResult") {
      return {
        x: 1,
        y: 2,
        width: 30,
        height: 15,
        tagName: "SPAN",
        outerHTML: "<span>Item</span>",
      };
    }
    return undefined;
  });

  const page = { addAttachment: vi.fn(async () => undefined) };
  const webViewRef = { current: webView };

  const { result, rerender } = renderHook(
    ({ pageUrl }) =>
      useElementPicker({
        webViewRef,
        page,
        showNewTab: false,
        webViewReady: true,
        visible: true,
        pageUrl,
        navigationToken: 0,
      }),
    { initialProps: { pageUrl: "http://127.0.0.1:3000/initial" } },
  );

  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(webView.insertCss).toHaveBeenCalledTimes(1);

  // SPA route update changes pageUrl without changing navigationToken.
  rerender({ pageUrl: "http://127.0.0.1:3000/updated" });
  await act(async () => {
    await Promise.resolve();
  });
  expect(webView.insertCss).toHaveBeenCalledTimes(1);
  expect(webView.removeCss).not.toHaveBeenCalled();

  pickerDone = true;
  await act(async () => {
    rafCallback?.(16);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(page.addAttachment).toHaveBeenCalledWith(
    expect.objectContaining({
      pageUrl: "http://127.0.0.1:3000/updated",
    }),
  );
});
