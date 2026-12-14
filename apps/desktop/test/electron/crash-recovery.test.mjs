import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "vitest";

import {
  attachCrashPageNavigationListener,
  isWindowShowingCrashPage,
  markCrashPageShown,
  registerWindowCrashRecovery,
  reloadOrRecoverWindow,
} from "../../electron/crash-recovery.ts";
import { CRASH_PAGE_RELOAD_URL } from "../../electron/crash-report.ts";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const mainWindowJsUrl = pathToFileURL(
  path.join(desktopRoot, "dist-electron/electron/main-window.js"),
).href;

class FakeCrashWindow {
  constructor() {
    this.destroyed = false;
    this.reloadCalls = 0;
    this.forceReloadCalls = 0;
    const wc = new EventEmitter();
    wc.isDestroyed = () => this.destroyed;
    wc.reload = () => {
      this.reloadCalls += 1;
    };
    wc.reloadIgnoringCache = () => {
      this.forceReloadCalls += 1;
    };
    this.webContents = wc;
  }

  isDestroyed() {
    return this.destroyed;
  }
}

function runMainWindowCrashRecoveryProbe() {
  const script = `
    import { EventEmitter } from "node:events";
    import { registerHooks } from "node:module";

    const log = [];
    const createdWindows = [];
    globalThis.__probe = { log, createdWindows };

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
              import { EventEmitter } from "node:events";
              const { log, createdWindows } = globalThis.__probe;
              const noop = () => {};

              export const app = {
                getPath: () => "/virtual-user-data",
                getVersion: () => "0.0.0-test",
                focus: noop,
                isPackaged: true,
                dock: { setBadge: noop, bounce: () => 0 },
              };

              export class BrowserWindow extends EventEmitter {
                static getAllWindows() { return createdWindows; }
                static getFocusedWindow() { return createdWindows[0] ?? null; }
                static fromWebContents(wc) {
                  return createdWindows.find((w) => w.webContents === wc) ?? null;
                }
                constructor() {
                  super();
                  this.id = createdWindows.length + 1;
                  this._destroyed = false;
                  const wc = new EventEmitter();
                  wc.id = this.id;
                  wc.isDestroyed = () => this._destroyed;
                  wc.setZoomFactor = noop;
                  wc.setWindowOpenHandler = noop;
                  wc.send = noop;
                  wc.reload = () => { log.push("wc.reload"); };
                  wc.reloadIgnoringCache = () => { log.push("wc.reloadIgnoringCache"); };
                  wc.executeJavaScript = async () => null;
                  wc.loadURL = async (targetUrl) => {
                    log.push("wc.loadURL:" + (targetUrl.startsWith("data:text/html") ? "crash-page" : targetUrl));
                  };
                  this.webContents = wc;
                  createdWindows.push(this);
                }
                isDestroyed() { return this._destroyed; }
                isVisible() { return true; }
                isMinimized() { return false; }
                isFullScreen() { return false; }
                isFocused() { return true; }
                isMaximized() { return false; }
                getBounds() { return { x: 100, y: 100, width: 1200, height: 800 }; }
                setVibrancy() {}
                setBackgroundMaterial() {}
                setBackgroundColor() {}
                setTitleBarOverlay() {}
                show() {}
                focus() {}
                restore() {}
                async loadURL(targetUrl) {
                  log.push("window.loadURL:" + targetUrl);
                }
                async loadFile(filePath) {
                  log.push("window.loadFile:" + filePath);
                }
              }

              export const clipboard = { availableFormats: () => [], readText: () => "", readImage: () => ({ isEmpty: () => true }) };
              export const Menu = { buildFromTemplate: () => ({ getMenuItemById: () => null, popup: noop }), setApplicationMenu: noop, getApplicationMenu: () => null };
              export const screen = {
                getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1280, height: 800 }, workAreaSize: { width: 1280, height: 800 } }],
                getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 }, workAreaSize: { width: 1280, height: 800 } }),
              };
              export const webContents = { fromId: () => null, getAllWebContents: () => [], getFocusedWebContents: () => null };
              export const nativeTheme = { shouldUseDarkColors: true, themeSource: "system", on: noop };
              export const shell = { openExternal: async (url) => { log.push("shell.openExternal:" + url); } };
              export const Notification = class { static isSupported() { return false; } };
              export const powerMonitor = { on: noop };
              export default { app, BrowserWindow, clipboard, Menu, screen, webContents, nativeTheme, shell, Notification, powerMonitor };
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    const { createMainWindow, reloadMainWindow, showRendererCrashPage } = await import(${JSON.stringify(mainWindowJsUrl)});
    const configFlags = {
      readFlags: () => ({ translucency: "off", onboardingCompleted: true }),
      readTranslucency: () => "off",
      readOnboardingCompleted: () => true,
      invalidateCache: () => {},
    };
    const win = await createMainWindow({
      electronDir: "/virtual-electron",
      devServerUrl: undefined,
      rendererDistDir: () => "/virtual-dist",
      configFlags,
      runtimeState: { lastLivePushByWebContents: new WeakMap() },
      workspacePtyManager: { disposeAllForWebContents: () => {} },
      extensionWebViewManager: { disposeAllForWebContents: () => {} },
    });

    const baselineListeners = win.webContents.listenerCount("will-navigate");

    // 1. First renderer crash shows crash page with one crash-page will-navigate listener.
    win.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
    const listenersAfterFirstCrash = win.webContents.listenerCount("will-navigate");

    // 2. Repeated direct showRendererCrashPage calls must not stack will-navigate listeners.
    showRendererCrashPage(win, { trigger: "renderer-error", reason: "react-render-error" }, configFlags);
    const listenersAfterRepeatedCrash = win.webContents.listenerCount("will-navigate");

    // 3. Clicking the crash page Reload link navigates via will-navigate, reloads real entry, and resets state.
    let reloadPrevented = false;
    win.webContents.emit(
      "will-navigate",
      { preventDefault() { reloadPrevented = true; } },
      ${JSON.stringify(CRASH_PAGE_RELOAD_URL)},
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const listenersAfterReload = win.webContents.listenerCount("will-navigate");

    // 4. A second crash after recovery must still trigger the crash page (not latched forever).
    win.webContents.emit("render-process-gone", {}, { reason: "oom", exitCode: 137 });
    const listenersAfterSecondCrash = win.webContents.listenerCount("will-navigate");

    // 5. Menu reloadMainWindow while on crash page recovers via loadFile instead of wc.reload().
    reloadMainWindow(win);
    await new Promise((resolve) => setTimeout(resolve, 20));

    process.stdout.write(JSON.stringify({
      log,
      reloadPrevented,
      baselineListeners,
      listenersAfterFirstCrash,
      listenersAfterRepeatedCrash,
      listenersAfterReload,
      listenersAfterSecondCrash,
    }));
    process.exit(0);
  `;

  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
  );
  return JSON.parse(result.stdout);
}

describe("crash-recovery navigation and reload state", () => {
  test("replaces prior will-navigate listener instead of stacking on repeated crash displays", () => {
    const win = new FakeCrashWindow();
    const opened = [];
    let reloadCount = 0;

    attachCrashPageNavigationListener(win, {
      feedbackUrl: "https://github.com/SpiritAgents/spirit/issues/new?n=1",
      reloadUrl: CRASH_PAGE_RELOAD_URL,
      onOpenFeedback: (url) => opened.push(url),
      onReload: () => {
        reloadCount += 1;
      },
    });
    assert.equal(win.webContents.listenerCount("will-navigate"), 1);

    attachCrashPageNavigationListener(win, {
      feedbackUrl: "https://github.com/SpiritAgents/spirit/issues/new?n=2",
      reloadUrl: CRASH_PAGE_RELOAD_URL,
      onOpenFeedback: (url) => opened.push(url),
      onReload: () => {
        reloadCount += 1;
      },
    });
    assert.equal(win.webContents.listenerCount("will-navigate"), 1);

    let prevented = false;
    win.webContents.emit(
      "will-navigate",
      {
        preventDefault() {
          prevented = true;
        },
      },
      "https://github.com/SpiritAgents/spirit/issues/new?n=2",
    );
    assert.equal(prevented, true);
    assert.deepEqual(opened, ["https://github.com/SpiritAgents/spirit/issues/new?n=2"]);

    prevented = false;
    win.webContents.emit(
      "will-navigate",
      {
        preventDefault() {
          prevented = true;
        },
      },
      CRASH_PAGE_RELOAD_URL,
    );
    assert.equal(prevented, true);
    assert.equal(reloadCount, 1);
  });

  test("reloadOrRecoverWindow loads app entry when crashed and delegates to normal reload otherwise", () => {
    const win = new FakeCrashWindow();
    let entryReloads = 0;
    registerWindowCrashRecovery(win, async () => {
      entryReloads += 1;
    });

    assert.equal(reloadOrRecoverWindow(win), false);
    assert.equal(win.reloadCalls, 1);
    assert.equal(reloadOrRecoverWindow(win, { ignoreCache: true }), false);
    assert.equal(win.forceReloadCalls, 1);

    markCrashPageShown(win, true);
    assert.equal(isWindowShowingCrashPage(win), true);
    assert.equal(reloadOrRecoverWindow(win), true);
    assert.equal(isWindowShowingCrashPage(win), false);
    assert.equal(entryReloads, 1);
    assert.equal(win.reloadCalls, 1);
  });
});

describe("main-window crash page reload and listener cleanup", () => {
  test("reloads real app entry, resets crashPageShown for future crashes, and avoids listener leaks", () => {
    const result = runMainWindowCrashRecoveryProbe();
    assert.equal(result.reloadPrevented, true);
    assert.equal(result.listenersAfterFirstCrash, result.baselineListeners + 1);
    assert.equal(result.listenersAfterRepeatedCrash, result.baselineListeners + 1);
    assert.equal(result.listenersAfterReload, result.baselineListeners);
    assert.equal(result.listenersAfterSecondCrash, result.baselineListeners + 1);

    const crashLoads = result.log.filter((entry) => entry === "wc.loadURL:crash-page");
    assert.equal(crashLoads.length, 3, `expected 3 crash page loads: ${result.log.join(", ")}`);

    const appEntryLoads = result.log.filter((entry) => entry.startsWith("window.loadFile:"));
    assert.equal(
      appEntryLoads.length,
      3,
      `expected initial load + reload button + menu reload: ${result.log.join(", ")}`,
    );
    assert.ok(
      !result.log.includes("wc.reload"),
      `menu reload during crash page must not call wc.reload(): ${result.log.join(", ")}`,
    );
  });
});
