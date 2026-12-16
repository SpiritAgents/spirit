/** @vitest-environment jsdom */

import { StrictMode, type PointerEvent, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SpiritDesktopWebViewPageApi } from "@spiritagent/extension-sdk";
import {
  clampDevtoolsWidthPx,
  DEVTOOLS_MIN_WIDTH_PX,
  useDevtoolsPanel,
} from "./use-devtools-panel.js";

let resizeObserverInstances = 0;

class MockResizeObserver {
  constructor() {
    resizeObserverInstances += 1;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  resizeObserverInstances = 0;
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createWebViewMock(): SpiritDesktopWebViewPageApi {
  return {
    viewId: "wv-1",
    navigate: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    getState: vi.fn(),
    capture: vi.fn(),
    executeScript: vi.fn(),
    insertCss: vi.fn(),
    removeCss: vi.fn(),
    openDevTools: vi.fn(async () => undefined),
    closeDevTools: vi.fn(async () => undefined),
    setInteractive: vi.fn(),
    destroy: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
    onNewWindow: vi.fn(() => () => undefined),
    onDevToolsToggle: vi.fn(() => () => undefined),
  };
}

test("clampDevtoolsWidthPx keeps DevTools within container bounds", () => {
  expect(clampDevtoolsWidthPx(1000, 100)).toBe(DEVTOOLS_MIN_WIDTH_PX);
  expect(clampDevtoolsWidthPx(1000, 900)).toBe(796);
  expect(clampDevtoolsWidthPx(1000, 420.6)).toBe(421);
});

test("useDevtoolsPanel logs open/close DevTools failures and resets open state on failure", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const webView = createWebViewMock();
  webView.openDevTools = vi.fn(async () => {
    throw new Error("DevTools unavailable");
  });
  webView.closeDevTools = vi.fn(async () => {
    throw new Error("Close DevTools failed");
  });

  const page = { request: vi.fn(async () => undefined) };
  const webViewRef = { current: webView };
  const pageSlotRef = { current: document.createElement("div") };
  const devtoolsRegionRef = { current: document.createElement("div") };

  const { result } = renderHook(() =>
    useDevtoolsPanel({
      showNewTab: false,
      visible: true,
      webViewReady: true,
      page,
      webViewRef,
      pageSlotRef,
      devtoolsRegionRef,
    }),
  );

  await act(async () => {
    result.current.toggleDevtools();
    await Promise.resolve();
  });

  expect(warnSpy).toHaveBeenCalledWith("[browser] open DevTools failed:", expect.any(Error));
  expect(result.current.devtoolsOpen).toBe(false);
  expect(warnSpy).toHaveBeenCalledWith("[browser] close DevTools failed:", expect.any(Error));
});

test("useDevtoolsPanel handles F12 toggle, closes on New Tab, and logs layout save failure", async () => {
  vi.useFakeTimers();
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const webView = createWebViewMock();
  const page = {
    request: vi.fn(async () => {
      throw new Error("Layout write failed");
    }),
  };
  const slot = document.createElement("div");
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue({
    width: 500,
    height: 400,
    top: 0,
    left: 0,
    right: 500,
    bottom: 400,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const webViewRef = { current: webView };
  const pageSlotRef = { current: slot };
  const devtoolsRegionRef = { current: document.createElement("div") };

  const { result, rerender } = renderHook(
    ({ showNewTab }) =>
      useDevtoolsPanel({
        initialDevtoolsWidth: 450,
        showNewTab,
        visible: true,
        webViewReady: true,
        page,
        webViewRef,
        pageSlotRef,
        devtoolsRegionRef,
      }),
    { initialProps: { showNewTab: false } },
  );

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F12" }));
    await Promise.resolve();
  });
  expect(result.current.devtoolsOpen).toBe(true);
  // Clamped from 450 to 500 - 200 - 4 = 296, triggering debounced setLayout persistence.
  expect(result.current.devtoolsWidthPx).toBe(296);

  await act(async () => {
    vi.advanceTimersByTime(200);
    await Promise.resolve();
  });
  expect(page.request).toHaveBeenCalledWith("setLayout", { "devtools-width": 296 });
  expect(warnSpy).toHaveBeenCalledWith(
    "[browser] persist DevTools width failed:",
    expect.any(Error),
  );

  rerender({ showNewTab: true });
  expect(result.current.devtoolsOpen).toBe(false);
});

test("useDevtoolsPanel reverses horizontal drag delta and resize grow direction in RTL", async () => {
  const webView = createWebViewMock();
  const page = { request: vi.fn(async () => undefined) };
  const slot = document.createElement("div");
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue({
    width: 1000,
    height: 600,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const webViewRef = { current: webView };
  const pageSlotRef = { current: slot };
  const devtoolsRegionRef = { current: document.createElement("div") };

  const ltr = renderHook(() =>
    useDevtoolsPanel({
      initialDevtoolsWidth: 320,
      dir: "ltr",
      showNewTab: false,
      visible: true,
      webViewReady: true,
      page,
      webViewRef,
      pageSlotRef,
      devtoolsRegionRef,
    }),
  );
  expect(ltr.result.current.resizeGrowDirection).toBe("left");

  const handle = document.createElement("div");
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  handle.hasPointerCapture = vi.fn(() => true);

  act(() => {
    ltr.result.current.onResizePointerDown({
      clientX: 680,
      pointerId: 1,
      preventDefault: vi.fn(),
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  act(() => {
    // Dragging left (-40px) expands DevTools in LTR.
    ltr.result.current.onResizePointerMove({
      clientX: 640,
      pointerId: 1,
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  expect(ltr.result.current.devtoolsWidthPx).toBe(360);

  const rtl = renderHook(() =>
    useDevtoolsPanel({
      initialDevtoolsWidth: 320,
      dir: "rtl",
      showNewTab: false,
      visible: true,
      webViewReady: true,
      page,
      webViewRef,
      pageSlotRef,
      devtoolsRegionRef,
    }),
  );
  expect(rtl.result.current.resizeGrowDirection).toBe("right");

  act(() => {
    rtl.result.current.onResizePointerDown({
      clientX: 320,
      pointerId: 2,
      preventDefault: vi.fn(),
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  act(() => {
    // Dragging right (+40px) expands DevTools in RTL (panel sits on inline-end / left edge).
    rtl.result.current.onResizePointerMove({
      clientX: 360,
      pointerId: 2,
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  expect(rtl.result.current.devtoolsWidthPx).toBe(360);
});

test("useDevtoolsPanel does not close newly opened DevTools when a stale openDevTools resolves", async () => {
  const resolvers: Array<() => void> = [];
  const webView = createWebViewMock();
  webView.openDevTools = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve);
      }),
  );

  const page = { request: vi.fn(async () => undefined) };
  const webViewRef = { current: webView };
  const pageSlotRef = { current: document.createElement("div") };
  const devtoolsRegionRef = { current: document.createElement("div") };

  const strictWrapper = ({ children }: { children: ReactNode }) => (
    <StrictMode>{children}</StrictMode>
  );
  const { result } = renderHook(
    () =>
      useDevtoolsPanel({
        showNewTab: false,
        visible: true,
        webViewReady: true,
        page,
        webViewRef,
        pageSlotRef,
        devtoolsRegionRef,
      }),
    { wrapper: strictWrapper },
  );

  // Rapidly toggle ON -> OFF -> ON while the first openDevTools promise is still in flight.
  await act(async () => {
    result.current.toggleDevtools();
    await Promise.resolve();
  });
  expect(webView.openDevTools).toHaveBeenCalledTimes(1);

  await act(async () => {
    result.current.toggleDevtools();
    await Promise.resolve();
  });
  expect(webView.closeDevTools).toHaveBeenCalledTimes(1);

  await act(async () => {
    result.current.toggleDevtools();
    await Promise.resolve();
  });
  expect(webView.openDevTools).toHaveBeenCalledTimes(2);
  expect(result.current.devtoolsOpen).toBe(true);

  // Resolving the stale first open must NOT close the newly opened second DevTools session.
  await act(async () => {
    resolvers[0]?.();
    await Promise.resolve();
  });
  expect(webView.closeDevTools).toHaveBeenCalledTimes(1);
  expect(result.current.devtoolsOpen).toBe(true);

  // Toggling OFF while the second open is still pending still closes once it resolves late.
  await act(async () => {
    result.current.toggleDevtools();
    await Promise.resolve();
  });
  expect(webView.closeDevTools).toHaveBeenCalledTimes(2);

  await act(async () => {
    resolvers[1]?.();
    await Promise.resolve();
  });
  expect(webView.closeDevTools).toHaveBeenCalledTimes(3);
  expect(result.current.devtoolsOpen).toBe(false);
});

test("useDevtoolsPanel keeps ResizeObserver stable during drag and only resets interactivity when dragging", async () => {
  const webView = createWebViewMock();
  const page = { request: vi.fn(async () => undefined) };
  const slot = document.createElement("div");
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue({
    width: 1000,
    height: 600,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const webViewRef = { current: webView };
  const pageSlotRef = { current: slot };
  const devtoolsRegionRef = { current: document.createElement("div") };

  const { result, unmount } = renderHook(() =>
    useDevtoolsPanel({
      initialDevtoolsWidth: 320,
      showNewTab: false,
      visible: true,
      webViewReady: true,
      page,
      webViewRef,
      pageSlotRef,
      devtoolsRegionRef,
    }),
  );

  // Initial mount with devtools closed should not spuriously reset interactivity.
  expect(webView.setInteractive).not.toHaveBeenCalled();

  await act(async () => {
    result.current.toggleDevtools();
    await Promise.resolve();
  });
  expect(resizeObserverInstances).toBe(1);

  const handle = document.createElement("div");
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  handle.hasPointerCapture = vi.fn(() => true);

  act(() => {
    result.current.onResizePointerDown({
      clientX: 680,
      pointerId: 1,
      preventDefault: vi.fn(),
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  expect(webView.setInteractive).toHaveBeenCalledWith(false);

  act(() => {
    result.current.onResizePointerMove({
      clientX: 640,
      pointerId: 1,
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  act(() => {
    result.current.onResizePointerMove({
      clientX: 600,
      pointerId: 1,
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });

  // Dragging width must not tear down and recreate ResizeObserver.
  expect(resizeObserverInstances).toBe(1);
  expect(result.current.devtoolsWidthPx).toBe(400);

  // Unmounting mid-drag restores WebView interactivity.
  unmount();
  expect(webView.setInteractive).toHaveBeenLastCalledWith(true);
});

test("useDevtoolsPanel cleans up global resize cursor style when DevTools closes mid-drag before webViewReady", async () => {
  const webView = createWebViewMock();
  const page = { request: vi.fn(async () => undefined) };
  const slot = document.createElement("div");
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue({
    width: 1000,
    height: 600,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const webViewRef = { current: webView };
  const pageSlotRef = { current: slot };
  const devtoolsRegionRef = { current: document.createElement("div") };

  const countCursorStyles = () =>
    Array.from(document.head.querySelectorAll("style")).filter((el) =>
      el.textContent?.includes("cursor:"),
    ).length;

  const { result } = renderHook(() =>
    useDevtoolsPanel({
      initialDevtoolsWidth: 320,
      showNewTab: false,
      visible: true,
      webViewReady: false,
      page,
      webViewRef,
      pageSlotRef,
      devtoolsRegionRef,
    }),
  );

  // Open DevTools while webViewReady is still false.
  act(() => {
    result.current.toggleDevtools();
  });
  expect(result.current.devtoolsOpen).toBe(true);
  expect(webView.openDevTools).not.toHaveBeenCalled();

  const handle = document.createElement("div");
  handle.setPointerCapture = vi.fn();
  handle.releasePointerCapture = vi.fn();
  handle.hasPointerCapture = vi.fn(() => true);

  // Begin resize drag; global cursor <style> is appended to document.head.
  expect(countCursorStyles()).toBe(0);
  act(() => {
    result.current.onResizePointerDown({
      clientX: 680,
      pointerId: 1,
      preventDefault: vi.fn(),
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  expect(countCursorStyles()).toBe(1);
  expect(webView.setInteractive).toHaveBeenCalledWith(false);

  // Close DevTools mid-drag while webViewReady is still false.
  act(() => {
    result.current.toggleDevtools();
  });
  expect(result.current.devtoolsOpen).toBe(false);
  expect(countCursorStyles()).toBe(0);
  expect(webView.setInteractive).toHaveBeenLastCalledWith(true);

  // Subsequent pointer moves must be ignored since drag state was cleared.
  act(() => {
    result.current.onResizePointerMove({
      clientX: 600,
      pointerId: 1,
      currentTarget: handle,
    } as unknown as PointerEvent<HTMLDivElement>);
  });
  expect(result.current.devtoolsWidthPx).toBe(320);
});
