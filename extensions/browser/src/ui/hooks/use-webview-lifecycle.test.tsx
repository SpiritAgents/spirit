/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type {
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
  SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-toolkit/desktop-ui";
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

test("useWebViewLifecycle reports creation, navigation, new-window, and destroy errors", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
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
  const latestBrowserUrlRef = { current: "http://127.0.0.1:3000/" as string | undefined };

  const { result, rerender, unmount } = renderHook(
    ({ browserUrl }) => {
      latestBrowserUrlRef.current = browserUrl;
      return useWebViewLifecycle({
        instanceId: "inst-1",
        hasPage: Boolean(browserUrl),
        browserUrl,
        latestBrowserUrlRef,
        pageRegionRef,
        webViewRef,
        page,
        webViews,
        onState,
        onError,
      });
    },
    { initialProps: { browserUrl: "http://127.0.0.1:3000/" as string | undefined } },
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.webViewReady).toBe(true);
  expect(onState).toHaveBeenCalledOnce();

  // New-window request rejection surfaces via onError.
  await act(async () => {
    triggerNewWindow("https://other.example/");
    await Promise.resolve();
  });
  expect(onError).toHaveBeenCalledWith("openUrlInNewTab", expect.any(Error));

  // In-place navigation rejection surfaces via onError.
  await act(async () => {
    rerender({ browserUrl: "http://127.0.0.1:4000/" });
    await Promise.resolve();
  });
  expect(onError).toHaveBeenCalledWith("navigate", expect.any(Error));

  // Cleanup destroy failure logs warning instead of silently swallowing.
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  expect(warnSpy).toHaveBeenCalledWith("[browser] destroy WebView failed:", expect.any(Error));
});

test("useWebViewLifecycle destroys late-created WebView after disposal and logs failure", async () => {
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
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
  const latestBrowserUrlRef = { current: "http://127.0.0.1:3000/" as string | undefined };

  const { unmount } = renderHook(() =>
    useWebViewLifecycle({
      instanceId: "inst-1",
      hasPage: true,
      browserUrl: "http://127.0.0.1:3000/",
      latestBrowserUrlRef,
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
  expect(warnSpy).toHaveBeenCalledWith(
    "[browser] destroy disposed WebView failed:",
    expect.any(Error),
  );
  expect(onError).not.toHaveBeenCalled();
});

test("useWebViewLifecycle reports post-create getState failure under getState instead of create", async () => {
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
  const latestBrowserUrlRef = { current: "http://127.0.0.1:3000/" as string | undefined };

  const { result } = renderHook(() =>
    useWebViewLifecycle({
      instanceId: "inst-1",
      hasPage: true,
      browserUrl: "http://127.0.0.1:3000/",
      latestBrowserUrlRef,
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
  expect(onError).not.toHaveBeenCalledWith("create native WebView", expect.anything());
});
