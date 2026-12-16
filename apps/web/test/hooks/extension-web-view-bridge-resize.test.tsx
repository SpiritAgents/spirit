/** @vitest-environment jsdom */

import "../components/setup";

import { act, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ExtensionTabHost } from "@/components/extension-tab-host";
import { SPIRIT_EXTENSION_WEB_VIEW_REQUEST } from "@/lib/extension-tab-frame";

const tab = {
  id: "instance-async-1",
  kind: "extension" as const,
  extensionId: "local/demo",
  contributionId: "browser",
  instanceId: "instance-async-1",
  channelId: "channel-async-1",
  scope: { kind: "window-shared" as const },
};

const contribution = {
  id: "browser",
  name: "Browser",
  path: "browser.html",
  icon: { type: "spirit" as const, name: "globe" },
  defaultScope: "window-shared" as const,
};

const nativeState = {
  viewId: "view-async-1",
  url: "about:blank",
  title: "",
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
};

afterEach(() => {
  vi.restoreAllMocks();
});

test("attaches ResizeObserver when ExtensionTabHost mounts its iframe asynchronously after UI grant resolves", async () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;

  const observedTargets: Element[] = [];
  const callbacks: ResizeObserverCallback[] = [];
  const disconnected = vi.fn();

  globalThis.ResizeObserver = class MockResizeObserver {
    private callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      callbacks.push(callback);
    }
    observe(target: Element) {
      observedTargets.push(target);
    }
    unobserve() {}
    disconnect() {
      disconnected();
    }
  };
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = vi.fn();

  try {
    let resolveGrant!: (value: { url: string; expiresAt: number }) => void;
    const onRequestUiGrant = vi.fn(
      () =>
        new Promise<{ url: string; expiresAt: number }>((resolve) => {
          resolveGrant = resolve;
        }),
    );
    const onWebView = vi.fn(async () => nativeState);

    const rendered = render(
      <ExtensionTabHost
        tab={tab}
        contribution={contribution}
        active
        onWebView={onWebView}
        onRequestUiGrant={onRequestUiGrant}
      />,
    );

    // Before grant resolves, no iframe is mounted and nothing is observed.
    expect(rendered.container.querySelector("iframe")).toBeNull();
    expect(observedTargets).toHaveLength(0);

    // Resolve the UI grant so the iframe mounts asynchronously.
    await act(async () => {
      resolveGrant({
        url: "/api/extension-ui/s/token-1/index.html",
        expiresAt: Date.now() + 60_000,
      });
      await Promise.resolve();
    });

    const iframe = rendered.container.querySelector("iframe")!;
    expect(iframe).toBeTruthy();
    expect(observedTargets).toContain(iframe);

    let frameWidth = 400;
    let frameHeight = 300;
    Object.defineProperties(iframe, {
      clientWidth: { configurable: true, get: () => frameWidth },
      clientHeight: { configurable: true, get: () => frameHeight },
      offsetLeft: { configurable: true, value: 0 },
      offsetTop: { configurable: true, value: 0 },
    });

    // Create a native webview larger than the initial iframe so clipping reflects container size.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            ...tab,
            type: SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
            requestId: "req-create",
            operation: "create",
            localRect: { x: 0, y: 0, width: 600, height: 500 },
            visible: true,
          },
          source: iframe.contentWindow,
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const webview = rendered.container.querySelector("webview") as SpiritWebviewTag;
    expect(webview).toBeTruthy();
    expect(webview.style.width).toBe("400px");
    expect(webview.style.height).toBe("300px");

    // Simulate container resize via ResizeObserver -> webview layout must update.
    frameWidth = 520;
    frameHeight = 410;
    act(() => {
      for (const cb of callbacks) {
        cb([], {} as ResizeObserver);
      }
    });

    expect(webview.style.width).toBe("520px");
    expect(webview.style.height).toBe("410px");

    rendered.unmount();
    expect(disconnected).toHaveBeenCalled();
  } finally {
    globalThis.ResizeObserver = originalResizeObserver;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
  }
});

test("fresh tab snapshot references with identical identity do not re-subscribe webview events", () => {
  const unsubscribe = vi.fn();
  const subscribeWebViewEvents = vi.fn(() => unsubscribe);

  const { rerender } = render(
    <ExtensionTabHost
      tab={tab}
      contribution={contribution}
      active
      subscribeWebViewEvents={subscribeWebViewEvents}
    />,
  );

  rerender(
    <ExtensionTabHost
      tab={{ ...tab, tabTitle: "Renamed" }}
      contribution={contribution}
      active
      subscribeWebViewEvents={subscribeWebViewEvents}
    />,
  );

  expect(subscribeWebViewEvents).toHaveBeenCalledTimes(1);
  expect(unsubscribe).not.toHaveBeenCalled();
});
