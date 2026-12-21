/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createWebViewMock } from "../../test-fixtures/web-view.js";
import { useElementPicker } from "./use-element-picker.js";

afterEach(() => {
  vi.restoreAllMocks();
});

test("useElementPicker exits on Escape even when cleanup fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const webView = createWebViewMock();
  let resolvePicker!: (value: unknown) => void;
  vi.mocked(webView.executeScript)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePicker = resolve;
        }),
    )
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
  expect(webView.executeScript).toHaveBeenCalledOnce();

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    resolvePicker(null);
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(false);
  expect(webView.removeCss).toHaveBeenCalledWith("css-key-1");
});

test("useElementPicker awaits a single event-driven Promise without rAF polling, attaches element, and resets on navigation", async () => {
  const rafSpy = vi.spyOn(window, "requestAnimationFrame");
  let resolvePicker!: (value: unknown) => void;

  const webView = createWebViewMock();
  webView.executeScript = vi.fn(
    () =>
      new Promise((resolve) => {
        resolvePicker = resolve;
      }),
  );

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
  expect(rafSpy).not.toHaveBeenCalled();
  expect(webView.executeScript).toHaveBeenCalledOnce();

  await act(async () => {
    resolvePicker({
      x: 10,
      y: 20,
      width: 100,
      height: 40,
      tagName: "BUTTON",
      outerHTML: "<button>Click</button>",
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(webView.executeScript).toHaveBeenCalledOnce();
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

test("useElementPicker exits cleanly when guest reports cancellation or script rejects", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let resolvePicker!: (value: unknown) => void;
  const webView = createWebViewMock();
  webView.executeScript = vi.fn(
    () =>
      new Promise((resolve) => {
        resolvePicker = resolve;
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
  expect(result.current.isPickerActive).toBe(true);

  await act(async () => {
    resolvePicker({ cancelled: true });
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(false);
  expect(webView.capture).not.toHaveBeenCalled();
  expect(page.addAttachment).not.toHaveBeenCalled();

  // Guest cleanup resolving to null also exits picker mode.
  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(true);
  await act(async () => {
    resolvePicker(null);
    await Promise.resolve();
  });
  expect(result.current.isPickerActive).toBe(false);

  // Script rejection (e.g. guest navigation/crash) exits picker mode instead of getting stuck.
  webView.executeScript = vi.fn(async () => {
    throw new Error("Execution context destroyed");
  });
  await act(async () => {
    result.current.togglePicker();
    await Promise.resolve();
    await Promise.resolve();
  });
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

test("useElementPicker cleans up injected overlay if exited while buildPickerInjectScript resolves late", async () => {
  let resolveInject!: (value: unknown) => void;
  const webView = createWebViewMock();
  vi.mocked(webView.executeScript).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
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

  // When a cancelled inject script resolves late with non-null, cleanup runs again so no overlay leaks.
  await act(async () => {
    resolveInject(true);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(scripts).toHaveLength(3);
  expect(scripts[2]).toEqual(scripts[1]);
});

test("useElementPicker does not exit a reopened picker when a cancelled capture resolves late", async () => {
  let resolveCapture!: (dataUrl: string) => void;
  let resolveFirstPicker!: (value: unknown) => void;
  const webView = createWebViewMock();
  let callIndex = 0;
  webView.executeScript = vi.fn(async () => {
    callIndex += 1;
    if (callIndex === 1) {
      return new Promise((resolve) => {
        resolveFirstPicker = resolve;
      });
    }
    return new Promise(() => undefined);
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
    resolveFirstPicker({
      x: 5,
      y: 5,
      width: 50,
      height: 20,
      tagName: "DIV",
      outerHTML: "<div>Box</div>",
    });
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(webView.capture).toHaveBeenCalledOnce();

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
  let resolvePicker!: (value: unknown) => void;
  const webView = createWebViewMock();
  webView.executeScript = vi.fn(
    () =>
      new Promise((resolve) => {
        resolvePicker = resolve;
      }),
  );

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

  await act(async () => {
    resolvePicker({
      x: 1,
      y: 2,
      width: 30,
      height: 15,
      tagName: "SPAN",
      outerHTML: "<span>Item</span>",
    });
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
