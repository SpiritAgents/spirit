/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type {
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
  SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-sdk";
import { useWebViewLifecycle } from "./use-webview-lifecycle.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function createWebViewHarness() {
  let onNewWindow: ((url: string) => void) | undefined;
  const state: SpiritDesktopWebViewState = {
    viewId: "wv-1",
    url: "http://127.0.0.1:3000/",
    title: "Home",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
  };
  const webView: SpiritDesktopWebViewPageApi = {
    viewId: "wv-1",
    navigate: vi.fn(async (url: string) => ({ ...state, url })),
    goBack: vi.fn(async () => state),
    goForward: vi.fn(async () => state),
    reload: vi.fn(async () => state),
    getState: vi.fn(async () => state),
    capture: vi.fn(async () => ""),
    executeScript: vi.fn(async () => undefined),
    insertCss: vi.fn(async () => "css-1"),
    removeCss: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    closeDevTools: vi.fn(async () => undefined),
    setInteractive: vi.fn(),
    destroy: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
    onNewWindow: vi.fn((listener) => {
      onNewWindow = listener;
      return () => {
        onNewWindow = undefined;
      };
    }),
    onDevToolsToggle: vi.fn(() => () => undefined),
  };

  return {
    webView,
    triggerNewWindow: (url: string) => onNewWindow?.(url),
  };
}

test("useWebViewLifecycle reports navigation and new-window errors and releases the WebView on unmount", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { webView, triggerNewWindow } = createWebViewHarness();
  webView.navigate = vi.fn(async () => {
    throw new Error("Navigation timeout");
  });
  webView.destroy = vi.fn(async () => {
    throw new Error("Destroy failed");
  });

  const webViews: SpiritDesktopWebViewsPageApi = {
    create: vi.fn(async () => webView),
  };
  const page = {
    request: vi.fn(async () => {
      throw new Error("Tab open failed");
    }),
  };
  const onState = vi.fn();
  const onError = vi.fn();
  const pageRegionRef = { current: document.createElement("div") };
  const webViewRef = { current: null as SpiritDesktopWebViewPageApi | null };

  const { result, rerender, unmount } = renderHook(
    ({ browserUrl }) =>
      useWebViewLifecycle({
        instanceId: "inst-1",
        hasPage: Boolean(browserUrl),
        browserUrl,
        pageRegionRef,
        webViewRef,
        page,
        webViews,
        onState,
        onError,
      }),
    { initialProps: { browserUrl: "http://127.0.0.1:3000/" as string | undefined } },
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.webViewReady).toBe(true);
  expect(onState).toHaveBeenCalledOnce();

  await act(async () => {
    triggerNewWindow("https://other.example/");
    await Promise.resolve();
  });
  expect(onError).toHaveBeenCalledWith("openUrlInNewTab", expect.any(Error));

  await act(async () => {
    rerender({ browserUrl: "http://127.0.0.1:4000/" });
    await Promise.resolve();
  });
  expect(onError).toHaveBeenCalledWith("navigate", expect.any(Error));

  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  expect(webView.destroy).toHaveBeenCalledOnce();
});

test("useWebViewLifecycle destroys a late-created WebView after disposal", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { webView } = createWebViewHarness();
  webView.destroy = vi.fn(async () => {
    throw new Error("Disposed destroy failed");
  });

  let resolveCreate!: (value: SpiritDesktopWebViewPageApi) => void;
  const webViews: SpiritDesktopWebViewsPageApi = {
    create: vi.fn(
      () =>
        new Promise<SpiritDesktopWebViewPageApi>((resolve) => {
          resolveCreate = resolve;
        }),
    ),
  };
  const page = { request: vi.fn(async () => undefined) };
  const onState = vi.fn();
  const onError = vi.fn();
  const pageRegionRef = { current: document.createElement("div") };
  const webViewRef = { current: null as SpiritDesktopWebViewPageApi | null };

  const { unmount } = renderHook(() =>
    useWebViewLifecycle({
      instanceId: "inst-1",
      hasPage: true,
      browserUrl: "http://127.0.0.1:3000/",
      pageRegionRef,
      webViewRef,
      page,
      webViews,
      onState,
      onError,
    }),
  );

  unmount();

  await act(async () => {
    resolveCreate(webView);
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(webView.destroy).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
});

test("useWebViewLifecycle remains ready when reading the initial state fails", async () => {
  const { webView } = createWebViewHarness();
  webView.getState = vi.fn(async () => {
    throw new Error("getState timed out");
  });

  const webViews: SpiritDesktopWebViewsPageApi = {
    create: vi.fn(async () => webView),
  };
  const page = { request: vi.fn(async () => undefined) };
  const onState = vi.fn();
  const onError = vi.fn();
  const pageRegionRef = { current: document.createElement("div") };
  const webViewRef = { current: null as SpiritDesktopWebViewPageApi | null };

  const { result } = renderHook(() =>
    useWebViewLifecycle({
      instanceId: "inst-1",
      hasPage: true,
      browserUrl: "http://127.0.0.1:3000/",
      pageRegionRef,
      webViewRef,
      page,
      webViews,
      onState,
      onError,
    }),
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(result.current.webViewReady).toBe(true);
  expect(onError).toHaveBeenCalledWith("getState", expect.any(Error));
  expect(onError).toHaveBeenCalledOnce();
});

test("useWebViewLifecycle keeps WebView across callback changes, ignores stale navigate rejections, and navigates on navigationToken changes", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { webView } = createWebViewHarness();
  const navigateRejectors: Array<(error: Error) => void> = [];
  webView.navigate = vi.fn(
    () =>
      new Promise<SpiritDesktopWebViewState>((_resolve, reject) => {
        navigateRejectors.push(reject);
      }),
  );

  const webViews: SpiritDesktopWebViewsPageApi = {
    create: vi.fn(async () => webView),
  };
  const page = { request: vi.fn(async () => undefined) };
  const onStateA = vi.fn();
  const onStateB = vi.fn();
  const onErrorA = vi.fn();
  const onErrorB = vi.fn();
  const pageRegionRef = { current: document.createElement("div") };
  const webViewRef = { current: null as SpiritDesktopWebViewPageApi | null };

  const { rerender } = renderHook(
    ({ browserUrl, navigationToken, onState, onError }) =>
      useWebViewLifecycle({
        instanceId: "inst-1",
        hasPage: true,
        browserUrl,
        navigationToken,
        pageRegionRef,
        webViewRef,
        page,
        webViews,
        onState,
        onError,
      }),
    {
      initialProps: {
        browserUrl: "http://127.0.0.1:3000/",
        navigationToken: 0,
        onState: onStateA,
        onError: onErrorA,
      },
    },
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(webViews.create).toHaveBeenCalledTimes(1);

  rerender({
    browserUrl: "http://127.0.0.1:3000/",
    navigationToken: 0,
    onState: onStateB,
    onError: onErrorB,
  });
  expect(webViews.create).toHaveBeenCalledTimes(1);
  expect(webView.destroy).not.toHaveBeenCalled();

  rerender({
    browserUrl: "http://127.0.0.1:3000/",
    navigationToken: 1,
    onState: onStateB,
    onError: onErrorB,
  });
  expect(webView.navigate).toHaveBeenCalledTimes(1);

  rerender({
    browserUrl: "http://127.0.0.1:4000/",
    navigationToken: 2,
    onState: onStateB,
    onError: onErrorB,
  });
  expect(webView.navigate).toHaveBeenCalledTimes(2);

  await act(async () => {
    navigateRejectors[0]?.(new Error("Stale navigation aborted"));
    await Promise.resolve();
  });
  expect(onErrorA).not.toHaveBeenCalled();
  expect(onErrorB).not.toHaveBeenCalled();
});
