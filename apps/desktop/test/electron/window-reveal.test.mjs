import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, test, vi } from "vitest";

import {
  LAUNCH_SPLASH_REVEAL_FAILSAFE_MS,
  loadInitialRendererEntry,
  revealWindowSafely,
  scheduleLaunchSplashRevealFailsafe,
} from "../../electron/window-reveal.ts";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const mainWindowJsUrl = pathToFileURL(
  path.join(desktopRoot, "dist-electron/electron/main-window.js"),
).href;

class FakeRevealWindow extends EventEmitter {
  constructor({ visible = false, destroyed = false } = {}) {
    super();
    this.visible = visible;
    this.destroyed = destroyed;
    this.showCalls = 0;
    this.focusCalls = 0;
  }

  isDestroyed() {
    return this.destroyed;
  }

  isVisible() {
    return this.visible;
  }

  show() {
    this.showCalls += 1;
    this.visible = true;
    this.emit("show");
  }

  focus() {
    this.focusCalls += 1;
  }
}

function runMainWindowProbe({ failInitialLoad = false, crashDuringInitialLoad = false }) {
  const script = `
    import { EventEmitter } from "node:events";
    import { registerHooks } from "node:module";

    const log = [];
    const createdWindows = [];

    globalThis.__probe = {
      log,
      createdWindows,
      failInitialLoad: ${JSON.stringify(failInitialLoad)},
      crashDuringInitialLoad: ${JSON.stringify(crashDuringInitialLoad)},
    };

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
              const { log, createdWindows, failInitialLoad, crashDuringInitialLoad } = globalThis.__probe;
              const noop = () => {};

              export const app = {
                getPath: () => "/virtual-user-data",
                getVersion: () => "0.0.0-test",
                focus: () => { log.push("app.focus"); },
                isPackaged: true,
                dock: { setBadge: noop, bounce: () => 0 },
              };

              export class BrowserWindow extends EventEmitter {
                static getAllWindows() { return createdWindows; }
                static getFocusedWindow() { return null; }
                static fromWebContents(wc) {
                  return createdWindows.find((w) => w.webContents === wc) ?? null;
                }
                constructor() {
                  super();
                  this.id = createdWindows.length + 1;
                  this._visible = false;
                  this._destroyed = false;
                  const wc = new EventEmitter();
                  wc.id = this.id;
                  wc.isDestroyed = () => this._destroyed;
                  wc.setZoomFactor = noop;
                  wc.setWindowOpenHandler = noop;
                  wc.send = noop;
                  wc.executeJavaScript = async () => null;
                  wc.loadURL = async (targetUrl) => {
                    log.push("wc.loadURL:" + (targetUrl.startsWith("data:text/html") ? "crash-page" : targetUrl));
                  };
                  this.webContents = wc;
                  createdWindows.push(this);
                }
                isMaximized() { return false; }
                maximize() {}
                getBounds() { return { x: 0, y: 0, width: 1200, height: 800 }; }
                isDestroyed() { return this._destroyed; }
                isVisible() { return this._visible; }
                isMinimized() { return false; }
                isFullScreen() { return false; }
                isFocused() { return false; }
                setVibrancy() {}
                setBackgroundMaterial() {}
                setBackgroundColor() {}
                setTitleBarOverlay() {}
                show() {
                  this._visible = true;
                  log.push("window.show");
                  this.emit("show");
                }
                focus() { log.push("window.focus"); }
                restore() {}
                async loadURL(targetUrl) {
                  log.push("window.loadURL:" + targetUrl);
                  if (crashDuringInitialLoad) {
                    this.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
                    throw new Error("ERR_ABORTED (-3)");
                  }
                  if (failInitialLoad) {
                    throw new Error("ERR_CONNECTION_REFUSED");
                  }
                }
                async loadFile(filePath) {
                  log.push("window.loadFile:" + filePath);
                  if (crashDuringInitialLoad) {
                    this.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
                    throw new Error("ERR_ABORTED (-3)");
                  }
                  if (failInitialLoad) {
                    throw new Error("ERR_FILE_NOT_FOUND");
                  }
                }
              }

              export const Menu = { buildFromTemplate: () => ({ popup: noop }) };
              export const clipboard = { writeText: noop, readText: () => "", availableFormats: () => [] };
              export const screen = {
                getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
                getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
              };
              export const nativeTheme = { shouldUseDarkColors: true, themeSource: "system", on: noop };
              export const shell = { openExternal: async () => {} };
              export const Notification = class { static isSupported() { return false; } };
              export const powerMonitor = { on: noop };
              export default { app, BrowserWindow, Menu, clipboard, screen, nativeTheme, shell, Notification, powerMonitor };
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    const { createMainWindow } = await import(${JSON.stringify(mainWindowJsUrl)});
    const win = await createMainWindow({
      electronDir: "/virtual-electron",
      devServerUrl: undefined,
      rendererDistDir: () => "/virtual-dist",
      configFlags: {
        readFlags: () => ({ translucency: "off", onboardingCompleted: true }),
        readTranslucency: () => "off",
        readOnboardingCompleted: () => true,
        invalidateCache: () => {},
      },
      runtimeState: { lastLivePushByWebContents: new WeakMap() },
      workspacePtyManager: { disposeAllForWebContents: () => {} },
      extensionWebViewManager: { disposeAllForWebContents: () => {} },
    });

    win.emit("closed");
    process.stdout.write(JSON.stringify({ visible: win.isVisible(), log }));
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

afterEach(() => {
  vi.useRealTimers();
});

describe("window launch-splash reveal failsafe", () => {
  test("reveals a hidden window when failsafe timer elapses before launch-splash-ready", () => {
    vi.useFakeTimers();
    const win = new FakeRevealWindow({ visible: false });
    let timeoutNotified = 0;
    let appFocusCalls = 0;

    scheduleLaunchSplashRevealFailsafe(win, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
      platform: "darwin",
      focusApp: () => {
        appFocusCalls += 1;
      },
      onFailsafeTimeout: () => {
        timeoutNotified += 1;
      },
    });

    vi.advanceTimersByTime(LAUNCH_SPLASH_REVEAL_FAILSAFE_MS - 1);
    assert.equal(win.isVisible(), false);
    assert.equal(timeoutNotified, 0);

    vi.advanceTimersByTime(1);
    assert.equal(win.isVisible(), true);
    assert.equal(win.showCalls, 1);
    assert.equal(win.focusCalls, 1);
    assert.equal(appFocusCalls, 1);
    assert.equal(timeoutNotified, 1);
  });

  test("cancels failsafe timer when desktop:launch-splash-ready reveals the window first", () => {
    vi.useFakeTimers();
    const win = new FakeRevealWindow({ visible: false });
    let timeoutNotified = 0;

    scheduleLaunchSplashRevealFailsafe(win, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
      onFailsafeTimeout: () => {
        timeoutNotified += 1;
      },
    });

    assert.equal(revealWindowSafely(win, { platform: "linux" }), true);
    assert.equal(win.showCalls, 1);

    vi.advanceTimersByTime(LAUNCH_SPLASH_REVEAL_FAILSAFE_MS + 1000);
    assert.equal(timeoutNotified, 0);
    assert.equal(win.showCalls, 1);
  });

  test("cancels failsafe timer when window closes while still hidden", () => {
    vi.useFakeTimers();
    const win = new FakeRevealWindow({ visible: false });
    let timeoutNotified = 0;

    scheduleLaunchSplashRevealFailsafe(win, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
      onFailsafeTimeout: () => {
        timeoutNotified += 1;
      },
    });

    win.destroyed = true;
    win.emit("closed");
    vi.advanceTimersByTime(LAUNCH_SPLASH_REVEAL_FAILSAFE_MS + 1000);
    assert.equal(timeoutNotified, 0);
    assert.equal(win.showCalls, 0);
  });
});

describe("loadInitialRendererEntry", () => {
  test("invokes crash fallback on load error only when window is alive and crash page is not shown", async () => {
    const errors = [];
    const ok = await loadInitialRendererEntry({
      load: async () => {
        throw new Error("ERR_FILE_NOT_FOUND");
      },
      isWindowDestroyed: () => false,
      isCrashPageShown: () => false,
      onLoadFailed: (err) => errors.push(err),
    });
    assert.equal(ok, false);
    assert.equal(errors.length, 1);

    // Early render-process-gone already showed the crash page -> do not overwrite it.
    const skipped = await loadInitialRendererEntry({
      load: async () => {
        throw new Error("ERR_ABORTED");
      },
      isWindowDestroyed: () => false,
      isCrashPageShown: () => true,
      onLoadFailed: (err) => errors.push(err),
    });
    assert.equal(skipped, false);
    assert.equal(errors.length, 1);
  });
});

describe("createMainWindow crash and load failure reveal", () => {
  test("catches initial loadFile failure, loads crash page, and reveals hidden window", () => {
    const { visible, log } = runMainWindowProbe({ failInitialLoad: true });
    assert.equal(visible, true);
    assert.ok(log.includes("wc.loadURL:crash-page"), `expected crash page load: ${log.join(", ")}`);
    assert.ok(log.includes("window.show"), `expected window.show: ${log.join(", ")}`);
  });

  test("handles early render-process-gone during initial load once and reveals window", () => {
    const { visible, log } = runMainWindowProbe({ crashDuringInitialLoad: true });
    assert.equal(visible, true);
    const crashLoads = log.filter((entry) => entry === "wc.loadURL:crash-page");
    assert.equal(crashLoads.length, 1, `expected single crash page load: ${log.join(", ")}`);
    assert.ok(log.includes("window.show"), `expected window.show: ${log.join(", ")}`);
  });
});
