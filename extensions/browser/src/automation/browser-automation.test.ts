import assert from "node:assert/strict";

import type {
  SpiritDesktopActionHost,
  SpiritDesktopWebViewChange,
  SpiritDesktopWebViewListing,
} from "@spiritagent/extension-sdk";
import { test, vi } from "vitest";

import { accessSubjectForOpen, BrowserAutomation, browserAddress } from "./browser-automation.js";

const view: SpiritDesktopWebViewListing = {
  viewId: "view-1",
  contributionId: "browser",
  instanceId: "tab-1",
  windowId: "main",
  state: {
    viewId: "view-1",
    url: "https://example.com/",
    title: "Example",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
  },
};

test("a view that attaches while the view list is in flight is still found", async () => {
  const listeners = new Set<(change: SpiritDesktopWebViewChange) => void>();
  const attached: string[] = [];
  const host = {
    tabs: {
      list: async () => [
        {
          id: "tab-1",
          kind: "extension",
          extensionId: "built-in/browser",
          contributionId: "browser",
          instanceId: "tab-1",
          channelId: "channel-1",
          scope: { kind: "window-shared" },
          windowId: "main",
          active: false,
        },
      ],
    },
    webViews: {
      // The view attaches after the list snapshot was taken but before the list resolves.
      list: async () => {
        for (const listener of listeners) listener({ kind: "attached", view });
        return [];
      },
      onChange: (listener: (change: SpiritDesktopWebViewChange) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      attachDebugger: async (viewId: string) => {
        attached.push(viewId);
        return {
          send: async () => ({}),
          onEvent: () => () => {},
          onDetach: () => () => {},
          downloads: () => [],
          detach: async () => {},
        };
      },
    },
  } as unknown as SpiritDesktopActionHost;

  const automation = new BrowserAutomation(host);
  await automation.controller("tab-1").catch(() => undefined);
  assert.deepEqual(attached, ["view-1"]);
  automation.dispose();
});

test("browser addresses are checked as they load, credentials included", () => {
  assert.equal(browserAddress("example.com/path"), "https://example.com/path");
  assert.equal(browserAddress(" http://127.0.0.1:3000 "), "http://127.0.0.1:3000/");
  for (const raw of [
    "https://user:pass@example.com/",
    "  https://user:pass@example.com/",
    "user:pass@example.com",
    "user@example.com",
  ]) {
    assert.throws(() => browserAddress(raw), /embedded credentials/, raw);
  }
  assert.throws(() => browserAddress("file:///etc/hosts"), /only http and https/);
  assert.throws(() => accessSubjectForOpen("user:pass@example.com"), /embedded credentials/);
  assert.equal(accessSubjectForOpen("example.com/a?b=1"), "https://example.com");
});

test("a tab closed while its page is awaited reports as unknown", async () => {
  vi.useFakeTimers();
  try {
    let open = true;
    const host = {
      tabs: {
        list: async () =>
          open
            ? [
                {
                  id: "tab-1",
                  kind: "extension",
                  extensionId: "built-in/browser",
                  contributionId: "browser",
                  instanceId: "tab-1",
                  channelId: "channel-1",
                  scope: { kind: "window-shared" },
                  windowId: "main",
                  active: false,
                },
              ]
            : [],
      },
      webViews: { list: async () => [], onChange: () => () => {} },
    } as unknown as SpiritDesktopActionHost;
    const automation = new BrowserAutomation(host);
    const pending = automation.controller("tab-1");
    const outcome = pending.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(0);
    open = false;
    await vi.advanceTimersByTimeAsync(15_000);
    assert.match(await outcome, /Unknown browser tab "tab-1"/);
    automation.dispose();
  } finally {
    vi.useRealTimers();
  }
});

test("attached controller(tabId) hits memory with 0 RPCs and invalidates on destroy, detach, or closeTab", async () => {
  const listeners = new Set<(change: SpiritDesktopWebViewChange) => void>();
  let detachCb: (() => void) | undefined;
  let tabsListCalls = 0;
  let webViewsListCalls = 0;
  let onChangeCalls = 0;
  let attachCalls = 0;
  let tabOpen = true;
  let currentView: SpiritDesktopWebViewListing = view;

  const host = {
    tabs: {
      list: async () => {
        tabsListCalls += 1;
        return tabOpen
          ? [
              {
                id: "tab-1",
                kind: "extension",
                extensionId: "built-in/browser",
                contributionId: "browser",
                instanceId: "tab-1",
                channelId: "channel-1",
                scope: { kind: "window-shared" },
                windowId: "main",
                active: true,
              },
            ]
          : [];
      },
      close: async () => {
        tabOpen = false;
      },
    },
    webViews: {
      list: async () => {
        webViewsListCalls += 1;
        return tabOpen ? [currentView] : [];
      },
      onChange: (listener: (change: SpiritDesktopWebViewChange) => void) => {
        onChangeCalls += 1;
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      attachDebugger: async () => {
        attachCalls += 1;
        return {
          send: async (method: string) =>
            method === "Page.getFrameTree"
              ? { frameTree: { frame: { id: "main-frame", url: "https://example.com/" } } }
              : {},
          onEvent: () => () => {},
          onDetach: (cb: () => void) => {
            detachCb = cb;
            return () => {};
          },
          downloads: () => [],
          detach: async () => {},
        };
      },
      navigate: async () => currentView.state,
      goBack: async () => currentView.state,
      goForward: async () => currentView.state,
      reload: async () => currentView.state,
      getState: async () => currentView.state,
      capture: async () => "",
    },
  } as unknown as SpiritDesktopActionHost;

  const automation = new BrowserAutomation(host);
  assert.equal(onChangeCalls, 1);

  // Cold lookup attaches once without creating extra onChange subscriptions.
  const first = await automation.controller("tab-1");
  assert.equal(attachCalls, 1);
  assert.equal(onChangeCalls, 1);
  assert.equal(tabsListCalls, 1);
  assert.equal(webViewsListCalls, 1);

  // Warm calls hit memory in 0 RPCs.
  const second = await automation.controller("tab-1");
  assert.equal(second, first);
  assert.equal(tabsListCalls, 1);
  assert.equal(webViewsListCalls, 1);
  assert.equal(onChangeCalls, 1);

  // Debugger detach clears the cached mapping so the next call re-attaches.
  detachCb?.();
  const reattached = await automation.controller("tab-1");
  assert.notEqual(reattached, first);
  assert.equal(attachCalls, 2);

  // Destroy event clears the cached mapping and allows a replacement viewId to attach.
  for (const listener of listeners) listener({ kind: "destroyed", view: currentView });
  currentView = { ...view, viewId: "view-2", state: { ...view.state, viewId: "view-2" } };
  const replaced = await automation.controller("tab-1");
  assert.notEqual(replaced, reattached);
  assert.equal(attachCalls, 3);

  // closeTab invalidates immediately even before a destroyed event arrives.
  await automation.closeTab("tab-1");
  await assert.rejects(() => automation.controller("tab-1"), /Unknown browser tab "tab-1"/);
  automation.dispose();
});

test("tabInfo queries tabs.list and webViews.list concurrently", async () => {
  let tabsPending = false;
  let overlapObserved = false;
  const host = {
    tabs: {
      list: async () => {
        tabsPending = true;
        await new Promise((resolve) => setTimeout(resolve, 10));
        tabsPending = false;
        return [
          {
            id: "tab-1",
            kind: "extension",
            extensionId: "built-in/browser",
            contributionId: "browser",
            instanceId: "tab-1",
            channelId: "channel-1",
            scope: { kind: "window-shared" },
            windowId: "main",
            active: true,
          },
        ];
      },
    },
    webViews: {
      list: async () => {
        if (tabsPending) overlapObserved = true;
        return [view];
      },
      onChange: () => () => {},
    },
  } as unknown as SpiritDesktopActionHost;

  const automation = new BrowserAutomation(host);
  const info = await automation.tabInfo("tab-1");
  assert.equal(overlapObserved, true);
  assert.equal(info.url, "https://example.com/");
  assert.equal(info.title, "Example");
  automation.dispose();
});

test("dispose() rejects pending view waiters and clears their timers immediately", async () => {
  vi.useFakeTimers();
  try {
    let tabsListCalls = 0;
    const host = {
      tabs: {
        list: async () => {
          tabsListCalls += 1;
          return [
            {
              id: "tab-1",
              kind: "extension",
              extensionId: "built-in/browser",
              contributionId: "browser",
              instanceId: "tab-1",
              channelId: "channel-1",
              scope: { kind: "window-shared" },
              windowId: "main",
              active: true,
            },
          ];
        },
      },
      webViews: { list: async () => [], onChange: () => () => {} },
    } as unknown as SpiritDesktopActionHost;

    const automation = new BrowserAutomation(host);
    const pending = automation.controller("tab-1");
    const outcome = pending.then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(vi.getTimerCount(), 1);
    automation.dispose();
    assert.equal(vi.getTimerCount(), 0);
    assert.match(await outcome, /disposed/);
    await vi.advanceTimersByTimeAsync(20_000);
    assert.equal(tabsListCalls, 1);
  } finally {
    vi.useRealTimers();
  }
});
