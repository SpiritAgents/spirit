import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "vitest";

import { safeSendToWindow } from "../../electron/safe-window-send.ts";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const registerIpcJsUrl = pathToFileURL(
  path.join(desktopRoot, "dist-electron/electron/register-ipc-handlers.js"),
).href;

function runHostEventBroadcastProbe() {
  const script = `
    import { registerHooks } from "node:module";

    const delivered = [];
    const windows = [];

    globalThis.__probe = { delivered, windows };

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "electron") {
          return { url: "probe-mock:electron", shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === "probe-mock:electron") {
          return {
            format: "module",
            shortCircuit: true,
            source: \`
              const { windows } = globalThis.__probe;
              const noop = () => {};
              export class BrowserWindow {
                static getAllWindows() { return windows; }
                static getFocusedWindow() { return null; }
                static fromWebContents(wc) { return windows.find((w) => w.webContents === wc) ?? null; }
              }
              export const app = { getPath: () => "/virtual", getVersion: () => "0.0.0-test", isPackaged: true };
              export const clipboard = { readImage: () => ({ isEmpty: () => true }) };
              export const dialog = { showMessageBox: noop, showOpenDialog: noop, showSaveDialog: noop };
              export const ipcMain = { on: noop, handle: noop };
              export const Menu = { buildFromTemplate: () => ({ getMenuItemById: () => null, popup: noop }), setApplicationMenu: noop, getApplicationMenu: () => null };
              export const nativeImage = { createFromPath: () => ({ isEmpty: () => true }), createEmpty: () => ({}) };
              export const nativeTheme = { shouldUseDarkColors: false, themeSource: "system", on: noop };
              export const shell = { openExternal: noop, openPath: noop, showItemInFolder: noop };
              export const Notification = class { static isSupported() { return false; } };
              export const screen = {
                getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1280, height: 800 }, workAreaSize: { width: 1280, height: 800 } }],
                getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 }, workAreaSize: { width: 1280, height: 800 } }),
              };
              export const webContents = { fromId: () => null, getAllWebContents: () => [], getFocusedWebContents: () => null };
              export const powerMonitor = { on: noop };
              export default { BrowserWindow, app, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Notification, screen, webContents, powerMonitor };
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    const { registerHostEventSubscriptions } = await import(${JSON.stringify(registerIpcJsUrl)});

    const makeWin = ({ id, destroyed = false, wcDestroyed = false, crashed = false, throwOnSend = false }) => ({
      id,
      isDestroyed: () => destroyed,
      webContents: {
        id,
        isDestroyed: () => wcDestroyed,
        isCrashed: () => crashed,
        send(channel, payload) {
          if (throwOnSend) {
            throw new Error("EPIPE: broken pipe");
          }
          delivered.push({ id, channel, payload });
        },
      },
    });

    // Window 1 is healthy ("main"); window 2 is crashed; window 3 throws EPIPE mid-send; window 4 is destroyed.
    windows.push(
      makeWin({ id: 1 }),
      makeWin({ id: 2, crashed: true }),
      makeWin({ id: 3, throwOnSend: true }),
      makeWin({ id: 4, destroyed: true }),
    );

    const callbacks = {};
    const desktopHostService = {
      subscribeDesktopDreamUpdates: (cb) => { callbacks.dream = cb; return () => {}; },
      subscribeDesktopAutomationsUpdates: (cb) => { callbacks.automations = cb; return () => {}; },
      subscribeDesktopTasksUpdates: (cb) => { callbacks.tasks = cb; return () => {}; },
      subscribeDesktopSessionListUpdates: (cb) => { callbacks.sessions = cb; return () => {}; },
      subscribeDesktopWorkspaceToolTabsUpdates: (cb) => { callbacks.tabs = cb; return () => {}; },
      subscribeDesktopExtensionTabEvents: (cb) => { callbacks.extTab = cb; return () => {}; },
      subscribeDesktopExtensionWebViewEvents: (cb) => { callbacks.extWebView = cb; return () => {}; },
    };

    registerHostEventSubscriptions({
      desktopHostService,
      runtimeState: {
        registerSubscription: () => {},
        lastLivePushByWebContents: new WeakMap(),
      },
      onSessionListUpdated: () => {},
    });

    // Emit across all 6 broadcast channels, targeting both healthy ("main"), crashed ("window-2"), and throwing ("window-3") windows.
    callbacks.dream({ ok: "dream" });
    callbacks.automations({ ok: "automations" });
    callbacks.tasks([{ id: "t1" }]);
    for (const target of ["main", "window-2", "window-3"]) {
      callbacks.tabs(target, { tabs: [] });
      callbacks.extTab({ windowId: target, event: "tab" });
      callbacks.extWebView({ windowId: target, event: "webview" });
    }

    process.stdout.write(JSON.stringify({ delivered }));
    process.exit(0);
  `;

  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Broadcast probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
  );
  return JSON.parse(result.stdout);
}

describe("safeSendToWindow", () => {
  test("skips destroyed, webContents-destroyed, crashed, and throwing windows without throwing", () => {
    const sent = [];
    const healthy = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        isCrashed: () => false,
        send: (channel, payload) => sent.push({ channel, payload }),
      },
    };
    const crashed = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        isCrashed: () => true,
        send: () => {
          throw new Error("should not be called");
        },
      },
    };
    const throwing = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        isCrashed: () => false,
        send: () => {
          throw new Error("EPIPE");
        },
      },
    };
    const destroyed = {
      isDestroyed: () => true,
      webContents: {
        isDestroyed: () => true,
        isCrashed: () => false,
        send: () => {
          throw new Error("should not be called");
        },
      },
    };

    assert.equal(safeSendToWindow(healthy, "test:chan", { n: 1 }), true);
    assert.equal(safeSendToWindow(crashed, "test:chan", { n: 2 }), false);
    assert.equal(safeSendToWindow(throwing, "test:chan", { n: 3 }), false);
    assert.equal(safeSendToWindow(destroyed, "test:chan", { n: 4 }), false);
    assert.deepEqual(sent, [{ channel: "test:chan", payload: { n: 1 } }]);
  });

  test("registerHostEventSubscriptions safely broadcasts all 6 channels without throwing on crashed/EPIPE windows", () => {
    const { delivered } = runHostEventBroadcastProbe();
    const channels = delivered.map((entry) => `${entry.id}:${entry.channel}`);
    assert.deepEqual(channels, [
      "1:desktop:dream-updated",
      "1:desktop:automations-updated",
      "1:desktop:tasks-updated",
      "1:desktop:workspace-tool-tabs-updated",
      "1:desktop:extension-tab-event",
      "1:desktop:extension-web-view-event",
    ]);
  });
});
