import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "vitest";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const preloadCjsPath = path.join(desktopRoot, "dist-electron/electron/preload.cjs");
const mainJsUrl = pathToFileURL(path.join(desktopRoot, "dist-electron/electron/main.js")).href;

function runPreloadBufferingProbe() {
  const script = `
    const { EventEmitter } = require("node:events");
    const Module = require("node:module");

    const ipcBus = new EventEmitter();
    let exposedApi;

    globalThis.window = {
      addEventListener: () => {},
    };

    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") {
        return {
          clipboard: {
            readText: () => "",
            writeText: () => {},
            availableFormats: () => [],
          },
          contextBridge: {
            exposeInMainWorld(_name, api) {
              exposedApi = api;
            },
          },
          ipcRenderer: {
            on: (channel, listener) => ipcBus.on(channel, listener),
            removeListener: (channel, listener) => ipcBus.removeListener(channel, listener),
            send: () => {},
            sendSync: () => undefined,
            invoke: async () => undefined,
          },
          webUtils: {
            getPathForFile: () => "",
          },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    require(${JSON.stringify(preloadCjsPath)});

    // Emit cold-start events BEFORE any renderer component subscribes (including invalid payloads).
    ipcBus.emit("desktop:automation-notification", {}, { automationId: 123 });
    ipcBus.emit("desktop:automation-notification", {}, { automationId: "auto-42" });
    ipcBus.emit("desktop:open-url", {}, { url: "   " });
    ipcBus.emit("desktop:open-url", {}, { url: "  https://example.com/docs  " });
    ipcBus.emit("desktop:notify-refresh", {});

    const receivedAutomations = [];
    const receivedUrls = [];
    let refreshCount = 0;

    const unsubAuto = exposedApi.subscribeAutomationNotification((payload) => {
      receivedAutomations.push(payload);
    });
    const unsubUrl = exposedApi.subscribeOpenUrl((url) => {
      receivedUrls.push(url);
    });
    const unsubRefresh = exposedApi.subscribeNotifyRefresh(() => {
      refreshCount += 1;
    });

    // Emit live events after subscription.
    ipcBus.emit("desktop:automation-notification", {}, { automationId: "auto-99" });
    ipcBus.emit("desktop:open-url", {}, { url: "https://example.com/live" });
    ipcBus.emit("desktop:notify-refresh", {});

    unsubAuto();
    unsubUrl();
    unsubRefresh();

    // Events emitted after unsubscribe are buffered for the next subscriber rather than dropped.
    ipcBus.emit("desktop:notify-refresh", {});
    let secondRefreshCount = 0;
    const unsubSecond = exposedApi.subscribeNotifyRefresh(() => {
      secondRefreshCount += 1;
    });
    unsubSecond();

    process.stdout.write(JSON.stringify({
      receivedAutomations,
      receivedUrls,
      refreshCount,
      secondRefreshCount,
    }));
  `;

  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `Preload probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
  );
  return JSON.parse(result.stdout);
}

function runSecondInstanceZeroWindowProbe() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "spirit-zero-window-probe-"));
  const appDataDir = path.join(tempRoot, "appdata");
  const sessionId = "00000000-0000-4000-8000-000000000001";

  const script = `
    import { registerHooks } from "node:module";

    const handlers = new Map();
    const createdWindows = [];
    const sentChannels = [];
    const hostCommands = [];
    let resolveReady;
    const whenReadyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    globalThis.__probe = {
      handlers,
      createdWindows,
      sentChannels,
      hostCommands,
      whenReadyPromise,
    };

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "electron") {
          return { url: "probe-mock:electron", shortCircuit: true };
        }
        if (
          specifier === "@spiritagent/workbench/host/service" ||
          specifier.endsWith("workbench/dist/host/service.js")
        ) {
          return { url: "probe-mock:workbench-service", shortCircuit: true };
        }
        if (specifier === "@spiritagent/sessions/host/storage") {
          return { url: "probe-mock:sessions-storage", shortCircuit: true };
        }
        if (specifier === "@spiritagent/sessions/host/remote-control-client") {
          return { url: "probe-mock:remote-control-client", shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === "probe-mock:electron") {
          return {
            format: "module",
            shortCircuit: true,
            source: \`
              const { handlers, createdWindows, sentChannels, whenReadyPromise } = globalThis.__probe;
              const noop = () => {};

              export const app = {
                setName: noop,
                getPath: () => ${JSON.stringify(appDataDir)},
                setPath: noop,
                getVersion: () => "0.0.0-test",
                getLocale: () => "en-US",
                getPreferredSystemLanguages: () => ["en-US"],
                requestSingleInstanceLock: () => true,
                quit: noop,
                on(event, handler) {
                  if (!handlers.has(event)) handlers.set(event, []);
                  handlers.get(event).push(handler);
                },
                once: noop,
                whenReady: () => whenReadyPromise,
                focus: noop,
                setAsDefaultProtocolClient: noop,
                setJumpList: () => "ok",
                isPackaged: true,
                dock: { setMenu: noop, setBadge: noop, bounce: () => 0 },
              };

              export class BrowserWindow {
                static getAllWindows() { return createdWindows.filter((w) => !w._destroyed); }
                static getFocusedWindow() { return createdWindows.find((w) => !w._destroyed) ?? null; }
                static fromWebContents(wc) {
                  return createdWindows.find((w) => w.webContents === wc) ?? null;
                }
                constructor() {
                  this.id = createdWindows.length + 1;
                  this._destroyed = false;
                  this.webContents = {
                    id: this.id,
                    isDestroyed: () => this._destroyed,
                    isCrashed: () => false,
                    isLoading: () => false,
                    on: noop,
                    once: noop,
                    send: (channel) => sentChannels.push({ windowId: this.id, channel }),
                    setZoomFactor: noop,
                    setWindowOpenHandler: noop,
                    executeJavaScript: async () => null,
                  };
                  createdWindows.push(this);
                }
                isDestroyed() { return this._destroyed; }
                isVisible() { return true; }
                isMinimized() { return false; }
                isFullScreen() { return false; }
                isFocused() { return true; }
                on() {}
                once() {}
                loadURL() { return Promise.resolve(); }
                loadFile() { return Promise.resolve(); }
                setWindowButtonPosition() {}
                setVibrancy() {}
                setBackgroundMaterial() {}
                setBackgroundColor() {}
                setTitleBarOverlay() {}
                show() {}
                focus() {}
                restore() {}
              }

              export const ipcMain = { on: noop, handle: noop };
              export const nativeTheme = { shouldUseDarkColors: false, themeSource: "system", on: noop };
              export const protocol = { registerSchemesAsPrivileged: noop, handle: noop };
              export const shell = { trashItem: noop, openPath: noop, showItemInFolder: noop, openExternal: noop };
              export const dialog = { showMessageBox: noop, showOpenDialog: noop, showSaveDialog: noop };
              export const clipboard = { readImage: () => ({ isEmpty: () => true }) };
              export const Menu = { buildFromTemplate: () => ({ getMenuItemById: () => null, popup: noop }), setApplicationMenu: noop, getApplicationMenu: () => null };
              export const Tray = class { setToolTip() {} setContextMenu() {} on() {} destroy() {} };
              export const nativeImage = { createFromPath: () => ({ isEmpty: () => true, setTemplateImage: noop }), createFromDataURL: () => ({}), createEmpty: () => ({}) };
              export const Notification = class { static isSupported() { return false; } };
              export const powerMonitor = { on: noop };
              export const screen = {
                getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1280, height: 800 }, workAreaSize: { width: 1280, height: 800 } }],
                getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 }, workAreaSize: { width: 1280, height: 800 } }),
              };
              export const net = { fetch: async () => new Response() };
              export const session = { defaultSession: { webRequest: { onHeadersReceived: noop } } };
              export const webContents = { fromId: () => null, getAllWebContents: () => [], getFocusedWebContents: () => null };
              export default { app, BrowserWindow, ipcMain, nativeTheme, protocol, shell, dialog, clipboard, Menu, Tray, nativeImage, Notification, powerMonitor, screen, net, session, webContents };
            \`,
          };
        }
        if (url === "probe-mock:sessions-storage") {
          return {
            format: "module",
            shortCircuit: true,
            source: \`
              export function resolveConfiguredSpiritDataDir() { return "/virtual-spirit-data"; }
              export function setSpiritDataDirOverride() {}
              export function spiritDataDir() { return "/virtual-spirit-data"; }
              export function configFilePath() { return "/virtual-spirit-data/config.json"; }
              export async function loadConfig() {
                return { webHost: { enabled: false, host: "127.0.0.1", port: 18800 } };
              }
            \`,
          };
        }
        if (url === "probe-mock:remote-control-client") {
          return {
            format: "module",
            shortCircuit: true,
            source: \`
              export async function callDesktopRemoteControl() { return {}; }
              export async function subscribeDesktopRemoteControl() { return () => {}; }
            \`,
          };
        }
        if (url === "probe-mock:workbench-service") {
          return {
            format: "module",
            shortCircuit: true,
            source: \`
              const { hostCommands } = globalThis.__probe;
              const noopUnsub = () => () => {};
              export const invokeDesktopHostCommand = async (command, payload) => {
                hostCommands.push({ command, payload });
                if (command === "openSession") {
                  return { remoteControl: {}, config: {}, conversation: {} };
                }
                return [];
              };
              export const resolveDesktopExtensionViewFile = async () => null;
              export const resolveDesktopExtensionTabFile = async () => null;
              export const resolveDesktopExtensionWebViewOwner = async () => null;
              export const publishDesktopExtensionWebViewEvent = () => {};
              export const subscribeDesktopExtensionWebViewEvents = noopUnsub;
              export const resolveDesktopExtensionIconFile = async () => null;
              export const openDesktopHostExtensionUiSession = () => ({});
              export const updateDesktopAutomationTriggerContribution = async () => {};
              export const openDesktopExtensionTab = async () => ({});
              export const listDesktopExtensionTabs = async () => [];
              export const focusDesktopExtensionTab = async () => {};
              export const closeDesktopExtensionTab = async () => {};
              export const updateDesktopExtensionTab = async () => {};
              export const emitDesktopExtensionTabEvent = () => {};
              export const subscribeDesktopExtensionTabEvents = noopUnsub;
              export const setDesktopNotificationAdapter = () => {};
              export const setDesktopExtensionHostAdapter = () => {};
              export const shutdownDesktopHostService = async () => {};
              export const refreshDesktopRemoteControlConfig = async () => {};
              export const setDesktopMcpAppSandboxUrlProvider = () => {};
              export const subscribeDesktopAutomationsUpdates = noopUnsub;
              export const subscribeDesktopDreamUpdates = noopUnsub;
              export const subscribeDesktopSessionListUpdates = noopUnsub;
              export const subscribeDesktopTasksUpdates = noopUnsub;
              export const subscribeDesktopWorkspaceToolTabsUpdates = noopUnsub;
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });

    await import(${JSON.stringify(mainJsUrl)});
    resolveReady();
    await new Promise((resolve) => setTimeout(resolve, 150));

    const secondInstanceHandlers = handlers.get("second-instance") ?? [];
    const emitSecondInstance = async (argv) => {
      for (const h of secondInstanceHandlers) {
        h({}, argv);
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
    };

    // 1. Close window 1, trigger bare second-instance -> recreates window 2.
    createdWindows[0]._destroyed = true;
    await emitSecondInstance(["Spirit.exe"]);
    const afterBareCount = createdWindows.length;

    // 2. Close window 2, trigger --new-session -> recreates window 3 and sends desktop:new-session.
    createdWindows[1]._destroyed = true;
    await emitSecondInstance(["Spirit.exe", "--new-session"]);
    const afterNewSessionCount = createdWindows.length;

    // 3. Close window 3, trigger --session <uuid> -> recreates window 4, invokes openSession, sends desktop:notify-refresh.
    createdWindows[2]._destroyed = true;
    await emitSecondInstance(["Spirit.exe", "--session", ${JSON.stringify(sessionId)}]);
    const afterOpenSessionCount = createdWindows.length;

    process.stdout.write(JSON.stringify({
      afterBareCount,
      afterNewSessionCount,
      afterOpenSessionCount,
      sentChannels,
      hostCommands,
    }));
    process.exit(0);
  `;

  try {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: desktopRoot,
      encoding: "utf8",
    });
    assert.equal(
      result.status,
      0,
      `Main probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
    );
    return JSON.parse(result.stdout);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

describe("cold-start buffered IPC channels and 0-window recreation", () => {
  test("preload buffers desktop:automation-notification, desktop:open-url, and desktop:notify-refresh", () => {
    const result = runPreloadBufferingProbe();
    assert.deepEqual(result.receivedAutomations, [
      { automationId: "auto-42" },
      { automationId: "auto-99" },
    ]);
    assert.deepEqual(result.receivedUrls, ["https://example.com/docs", "https://example.com/live"]);
    assert.equal(result.refreshCount, 2);
    assert.equal(result.secondRefreshCount, 1);
  });

  test("second-instance and protocol actions recreate closed windows from 0-window state", () => {
    const result = runSecondInstanceZeroWindowProbe();
    assert.equal(result.afterBareCount, 2);
    assert.equal(result.afterNewSessionCount, 3);
    assert.equal(result.afterOpenSessionCount, 4);
    assert.ok(
      result.sentChannels.some((m) => m.windowId === 3 && m.channel === "desktop:new-session"),
      `expected desktop:new-session on window 3: ${JSON.stringify(result.sentChannels)}`,
    );
    assert.ok(
      result.sentChannels.some((m) => m.windowId === 4 && m.channel === "desktop:notify-refresh"),
      `expected desktop:notify-refresh on window 4: ${JSON.stringify(result.sentChannels)}`,
    );
    assert.ok(
      result.hostCommands.some(
        (c) =>
          c.command === "openSession" &&
          c.payload?.sessionId === "00000000-0000-4000-8000-000000000001",
      ),
    );
  });
});
