import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { BrowserWindow } from "./fixtures/electron.mjs";

vi.mock("electron", () => import("./fixtures/electron.mjs"));

import { registerHostEventSubscriptions } from "../../electron/register-ipc-handlers.ts";
import { safeSendToWindow } from "../../electron/safe-window-send.ts";

afterEach(() => {
  BrowserWindow.windows.length = 0;
});

test("safe sends skip unavailable renderers and report broken pipes", () => {
  const win = new BrowserWindow();
  const send = vi.fn();
  win.webContents.send = send;
  win.webContents.isCrashed = () => true;
  assert.equal(safeSendToWindow(win, "update"), false);
  win.webContents.isCrashed = () => false;
  win.webContents.isDestroyed = () => true;
  assert.equal(safeSendToWindow(win, "update"), false);
  win.webContents.isDestroyed = () => false;
  win.destroy();
  assert.equal(safeSendToWindow(win, "update"), false);
  assert.equal(send.mock.calls.length, 0);

  const live = new BrowserWindow();
  live.webContents.send = send.mockImplementationOnce(() => {
    throw new Error("EPIPE");
  });
  assert.equal(safeSendToWindow(live, "update"), false);
  assert.equal(safeSendToWindow(live, "update", { count: 1 }), true);
  assert.deepEqual(send.mock.calls.at(-1), ["update", { count: 1 }]);
});

test("host broadcasts reach healthy windows beyond a crashed renderer or broken pipe and respect window targets", () => {
  const main = new BrowserWindow();
  const crashed = new BrowserWindow();
  crashed.webContents.isCrashed = () => true;
  const broken = new BrowserWindow();
  broken.webContents.send = () => {
    throw new Error("EPIPE");
  };
  const secondary = new BrowserWindow();
  const callbacks = {};
  const subscribe = (name) => (callback) => {
    callbacks[name] = callback;
    return () => {};
  };

  registerHostEventSubscriptions({
    desktopHostService: {
      subscribeDesktopDreamUpdates: subscribe("dream"),
      subscribeDesktopTasksUpdates: subscribe("tasks"),
      subscribeDesktopSessionListUpdates: subscribe("sessions"),
      subscribeDesktopWorkspaceToolTabsUpdates: subscribe("tabs"),
      subscribeDesktopExtensionPageEvents: subscribe("extTab"),
      subscribeDesktopExtensionWebViewEvents: subscribe("extWebView"),
    },
    runtimeState: { registerSubscription() {}, lastLivePushByWebContents: new WeakMap() },
    onSessionListUpdated() {},
  });

  callbacks.dream({});
  callbacks.tasks([{ id: "t1" }]);
  callbacks.extTab({ kind: "page", extensionId: "demo/notes", event: "changed" });
  for (const windowId of ["main", "window-2", "window-3"]) {
    callbacks.tabs(windowId, { tabs: [] });
    callbacks.extTab({ kind: "tab", windowId, event: "tab" });
    callbacks.extWebView({ windowId, event: "webview" });
  }

  const broadcasts = [
    "desktop:dream-updated",
    "desktop:tasks-updated",
    "desktop:extension-page-event",
  ];
  assert.deepEqual(main.channels, [
    ...broadcasts,
    "desktop:workspace-tool-tabs-updated",
    "desktop:extension-page-event",
    "desktop:extension-web-view-event",
  ]);
  assert.deepEqual(crashed.channels, []);
  assert.deepEqual(secondary.channels, broadcasts);
});
