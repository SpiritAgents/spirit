/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SpiritDesktopWebViewPageApi } from "@spiritagent/extension-toolkit/desktop-ui";
import { readInitialUrl, useBrowserNavigation } from "./use-browser-navigation.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function createWebViewMock(): SpiritDesktopWebViewPageApi {
  return {
    viewId: "wv-1",
    navigate: vi.fn(),
    goBack: vi.fn(async () => ({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/prev",
      title: "Prev",
      isLoading: false,
      canGoBack: false,
      canGoForward: true,
    })),
    goForward: vi.fn(async () => ({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/next",
      title: "Next",
      isLoading: false,
      canGoBack: true,
      canGoForward: false,
    })),
    reload: vi.fn(async () => ({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/",
      title: "Home",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
    })),
    getState: vi.fn(),
    capture: vi.fn(),
    executeScript: vi.fn(),
    insertCss: vi.fn(),
    removeCss: vi.fn(),
    openDevTools: vi.fn(),
    closeDevTools: vi.fn(),
    setInteractive: vi.fn(),
    destroy: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
    onNewWindow: vi.fn(() => () => undefined),
    onDevToolsToggle: vi.fn(() => () => undefined),
  };
}

test("readInitialUrl normalizes valid URLs and rejects invalid values", () => {
  expect(readInitialUrl(null)).toBeUndefined();
  expect(readInitialUrl({ url: "javascript:alert(1)" })).toBeUndefined();
  expect(readInitialUrl({ url: "3000" })).toBe("http://127.0.0.1:3000");
});

test("useBrowserNavigation syncs navigationRevision updates and address submission", () => {
  const page = { setChrome: vi.fn() };
  const webViewRef = { current: createWebViewMock() };

  const { result, rerender } = renderHook(
    ({ initialParams, navigationRevision }) =>
      useBrowserNavigation({
        context: { initialParams, navigationRevision },
        page,
        webViewRef,
      }),
    {
      initialProps: {
        initialParams: null as unknown,
        navigationRevision: 0,
      },
    },
  );

  expect(result.current.showNewTab).toBe(true);

  act(() => {
    result.current.setAddressDraft("4000");
  });
  act(() => {
    result.current.submitAddress();
  });
  expect(result.current.browserUrl).toBe("http://127.0.0.1:4000");
  expect(page.setChrome).toHaveBeenCalledWith({ params: { url: "http://127.0.0.1:4000" } });

  rerender({
    initialParams: { url: "https://example.com/updated" },
    navigationRevision: 1,
  });
  expect(result.current.browserUrl).toBe("https://example.com/updated");
  expect(result.current.addressDraft).toBe("https://example.com/updated");
});

test("useBrowserNavigation logs and surfaces goBack, goForward, and reload errors", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const page = { setChrome: vi.fn() };
  const webView = createWebViewMock();
  webView.goBack = vi.fn(async () => {
    throw new Error("goBack failed");
  });
  webView.goForward = vi.fn(async () => {
    throw new Error("goForward failed");
  });
  webView.reload = vi.fn(async () => {
    throw new Error("reload failed");
  });
  const webViewRef = { current: webView };

  const { result } = renderHook(() =>
    useBrowserNavigation({
      context: { initialParams: { url: "http://127.0.0.1:3000/" }, navigationRevision: 0 },
      page,
      webViewRef,
    }),
  );

  act(() => {
    result.current.applyWebViewState({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/page",
      title: "Page",
      isLoading: false,
      canGoBack: true,
      canGoForward: true,
    });
  });

  await act(async () => {
    result.current.handleGoBack();
    await Promise.resolve();
  });
  expect(warnSpy).toHaveBeenCalledWith("[browser] goBack failed:", expect.any(Error));
  expect(result.current.navigationError).toBe("goBack failed");

  await act(async () => {
    result.current.handleGoForward();
    await Promise.resolve();
  });
  expect(warnSpy).toHaveBeenCalledWith("[browser] goForward failed:", expect.any(Error));
  expect(result.current.navigationError).toBe("goForward failed");

  await act(async () => {
    result.current.handleReload();
    await Promise.resolve();
  });
  expect(warnSpy).toHaveBeenCalledWith("[browser] reload failed:", expect.any(Error));
  expect(result.current.navigationError).toBe("reload failed");

  act(() => {
    result.current.dismissNavigationError();
  });
  expect(result.current.navigationError).toBeNull();
});

test("useBrowserNavigation navigates back to New Tab and forward to lastVisitedUrl", () => {
  const page = { setChrome: vi.fn() };
  const webViewRef = { current: createWebViewMock() };

  const { result } = renderHook(() =>
    useBrowserNavigation({
      context: { initialParams: { url: "http://127.0.0.1:3000/" }, navigationRevision: 0 },
      page,
      webViewRef,
    }),
  );

  act(() => {
    result.current.handleGoBack();
  });
  expect(result.current.showNewTab).toBe(true);
  expect(page.setChrome).toHaveBeenLastCalledWith({ title: "", params: null });

  act(() => {
    result.current.handleGoForward();
  });
  expect(result.current.showNewTab).toBe(false);
  expect(result.current.browserUrl).toBe("http://127.0.0.1:3000/");
});

test("useBrowserNavigation keeps action errors across state events and does not re-open dismissed WebView errors", () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const page = { setChrome: vi.fn() };
  const webViewRef = { current: createWebViewMock() };

  const { result } = renderHook(() =>
    useBrowserNavigation({
      context: { initialParams: { url: "http://127.0.0.1:3000/" }, navigationRevision: 0 },
      page,
      webViewRef,
    }),
  );

  // Action error survives a subsequent WebView state event with no error.
  act(() => {
    result.current.reportNavigationError("openUrlInNewTab", new Error("Popup blocked"));
  });
  expect(result.current.navigationError).toBe("Popup blocked");

  act(() => {
    result.current.applyWebViewState({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/",
      title: "Home",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
    });
  });
  expect(result.current.navigationError).toBe("Popup blocked");

  act(() => {
    result.current.dismissNavigationError();
  });
  expect(result.current.navigationError).toBeNull();

  // Dismissed WebView error stays dismissed if a subsequent state event repeats the same error.
  act(() => {
    result.current.applyWebViewState({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/",
      title: "Home",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: "ERR_CONNECTION_REFUSED",
    });
  });
  expect(result.current.navigationError).toBe("ERR_CONNECTION_REFUSED");

  act(() => {
    result.current.dismissNavigationError();
  });
  expect(result.current.navigationError).toBeNull();

  act(() => {
    result.current.applyWebViewState({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/",
      title: "Home",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: "ERR_CONNECTION_REFUSED",
    });
  });
  expect(result.current.navigationError).toBeNull();

  // A new distinct WebView error surfaces again.
  act(() => {
    result.current.applyWebViewState({
      viewId: "wv-1",
      url: "http://127.0.0.1:3000/",
      title: "Home",
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: "ERR_TIMED_OUT",
    });
  });
  expect(result.current.navigationError).toBe("ERR_TIMED_OUT");
});
