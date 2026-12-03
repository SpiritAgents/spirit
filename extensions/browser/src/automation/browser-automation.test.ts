import assert from "node:assert/strict";

import type {
  SpiritDesktopActionHost,
  SpiritDesktopWebViewChange,
  SpiritDesktopWebViewListing,
} from "@spiritagent/extension-toolkit/desktop-ui";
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
