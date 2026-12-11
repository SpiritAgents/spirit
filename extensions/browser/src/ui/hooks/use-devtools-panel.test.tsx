/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SpiritDesktopWebViewPageApi } from "@spiritagent/extension-toolkit/desktop-ui";
import {
  clampDevtoolsWidthPx,
  DEVTOOLS_MIN_WIDTH_PX,
  useDevtoolsPanel,
} from "./use-devtools-panel.js";

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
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
