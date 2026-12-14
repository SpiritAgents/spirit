import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "vitest";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const mainJsUrl = pathToFileURL(path.join(desktopRoot, "dist-electron/electron/main.js")).href;

function runActivateProbe() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "spirit-macos-activate-"));
  const appDataDir = path.join(tempRoot, "appdata");

  const script = `
    import { registerHooks } from "node:module";

    const actions = [];
    const handlers = new Map();
    const createdWindows = [];
    let resolveReady;
    const whenReadyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    globalThis.__probe = {
      actions,
      handlers,
      createdWindows,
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
              const { actions, handlers, createdWindows, whenReadyPromise } = globalThis.__probe;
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
                  this._visible = true;
                  this._minimized = false;
                  this.webContents = {
                    id: this.id,
                    isDestroyed: () => this._destroyed,
                    isCrashed: () => false,
                    isLoading: () => false,
                    on: noop,
                    once: noop,
                    send: noop,
                    setZoomFactor: noop,
                    setWindowOpenHandler: noop,
                    executeJavaScript: async () => null,
                  };
                  createdWindows.push(this);
                  actions.push("create-window:" + this.id);
                }
                isDestroyed() { return this._destroyed; }
                isVisible() { return this._visible; }
                isMinimized() { return this._minimized; }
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
                restore() {
                  this._minimized = false;
                  actions.push("restore:" + this.id);
                }
                show() {
                  this._visible = true;
                  actions.push("show:" + this.id);
                }
                focus() {
                  actions.push("focus:" + this.id);
                }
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
              const noopUnsub = () => () => {};
              export const invokeDesktopHostCommand = async () => [];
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

    const activateHandlers = handlers.get("activate") ?? [];
    const emitActivate = async (hasVisibleWindows) => {
      for (const h of activateHandlers) {
        await h({}, hasVisibleWindows);
      }
    };

    const win1 = createdWindows[0];

    // 1. Visible, non-minimized window with hasVisibleWindows=true -> no-op.
    actions.length = 0;
    await emitActivate(true);
    const visibleNoopActions = [...actions];

    // 2. Minimized window -> restore, show, focus (no duplicate window).
    actions.length = 0;
    win1._minimized = true;
    await emitActivate(false);
    const minimizedActions = [...actions];

    // 3. Hidden window -> show and focus.
    actions.length = 0;
    win1._visible = false;
    await emitActivate(false);
    const hiddenActions = [...actions];

    // 4. All windows closed -> create a new window.
    actions.length = 0;
    win1._destroyed = true;
    await emitActivate(false);
    const closedActions = [...actions];

    process.stdout.write(JSON.stringify({
      visibleNoopActions,
      minimizedActions,
      hiddenActions,
      closedActions,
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
      `Probe failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
    );
    return JSON.parse(result.stdout);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

describe("macOS Dock activate behavior", () => {
  test("restores minimized and hidden windows and creates a window when none exist", () => {
    const result = runActivateProbe();
    assert.deepEqual(result.visibleNoopActions, []);
    assert.deepEqual(result.minimizedActions, ["restore:1", "show:1", "focus:1"]);
    assert.deepEqual(result.hiddenActions, ["show:1", "focus:1"]);
    assert.deepEqual(result.closedActions, ["create-window:2"]);
  });
});
