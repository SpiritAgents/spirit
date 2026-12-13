import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "vitest";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const mainJsUrl = pathToFileURL(path.join(desktopRoot, "dist-electron/electron/main.js")).href;

function runMainBootProbe({ lockResult, triggerWhenReady, emitBeforeQuit, uiLocale }) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "spirit-main-boot-order-"));
  const appDataDir = path.join(tempRoot, "appdata");
  const script = `
    import { registerHooks } from "node:module";

    const timeline = [];
    let beforeQuitHandler;
    let resolveReady;
    const whenReadyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    globalThis.__probe = {
      timeline,
      setBeforeQuit(handler) {
        beforeQuitHandler = handler;
      },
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
              const { timeline, setBeforeQuit, whenReadyPromise } = globalThis.__probe;
              const noop = () => {};
              export const app = {
                setName: noop,
                getPath: () => ${JSON.stringify(appDataDir)},
                setPath: noop,
                getVersion: () => "0.0.0-test",
                getLocale: () => "en-US",
                getPreferredSystemLanguages: () => ["en-US"],
                requestSingleInstanceLock() {
                  timeline.push("electron:requestSingleInstanceLock");
                  return ${JSON.stringify(lockResult)};
                },
                quit() {
                  timeline.push("electron:app.quit");
                },
                on(event, handler) {
                  if (event === "before-quit") {
                    setBeforeQuit(handler);
                  }
                },
                once: noop,
                whenReady: () => whenReadyPromise,
                focus: noop,
                setAsDefaultProtocolClient: noop,
                setJumpList: () => "ok",
                isPackaged: false,
                dock: { setMenu: noop, setBadge: noop, bounce: () => 0 },
              };
              export class BrowserWindow {
                static getAllWindows() { return []; }
                static getFocusedWindow() { return null; }
                static fromWebContents() { return null; }
                constructor() {
                  this.id = 1;
                  this.webContents = {
                    id: 1,
                    isDestroyed: () => false,
                    isCrashed: () => false,
                    on: noop,
                    once: noop,
                    send: noop,
                    setZoomFactor: noop,
                    setWindowOpenHandler: noop,
                    executeJavaScript: async () => null,
                  };
                }
                isDestroyed() { return false; }
                isVisible() { return false; }
                isMinimized() { return false; }
                isMaximized() { return false; }
                isFullScreen() { return false; }
                isFocused() { return true; }
                getBounds() { return { x: 0, y: 0, width: 1280, height: 800 }; }
                getNormalBounds() { return { x: 0, y: 0, width: 1280, height: 800 }; }
                maximize() {}
                on() {}
                once() {}
                loadURL() {
                  timeline.push("electron:window.loadURL");
                  return Promise.resolve();
                }
                loadFile() {
                  timeline.push("electron:window.loadFile");
                  return Promise.resolve();
                }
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
              export const nativeTheme = { shouldUseDarkColors: false, shouldUseDarkColorsForSystemIntegratedUI: false, themeSource: "system", on: noop, off: noop };
              export const protocol = { registerSchemesAsPrivileged: noop, handle: noop };
              export const shell = { trashItem: noop, openPath: noop, showItemInFolder: noop, openExternal: noop };
              export const dialog = { showMessageBox: noop, showOpenDialog: noop, showSaveDialog: noop };
              export const clipboard = { readImage: () => ({ isEmpty: () => true }), availableFormats: () => [], readText: () => "" };
              export const Menu = {
                buildFromTemplate: (template) => ({
                  template,
                  getMenuItemById: () => null,
                  popup: noop,
                }),
                setApplicationMenu: (menu) => {
                  const labels = Array.isArray(menu?.template)
                    ? menu.template.map((item) => item?.label).filter(Boolean)
                    : [];
                  timeline.push("electron:setApplicationMenu:" + JSON.stringify(labels));
                },
                getApplicationMenu: () => null,
              };
              export const Tray = class { setToolTip() {} setContextMenu() {} setImage() {} on() {} destroy() {} };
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
              const { timeline } = globalThis.__probe;
              let overrideDir;
              export function resolveConfiguredSpiritDataDir() {
                timeline.push("storage:resolveConfiguredSpiritDataDir");
                return "/override/spirit-data-dir";
              }
              export function setSpiritDataDirOverride(dir) {
                overrideDir = dir;
                timeline.push("storage:setSpiritDataDirOverride:" + dir);
              }
              export function spiritDataDir() {
                return overrideDir ?? "/unoverridden/default-spirit-dir";
              }
              export function configFilePath() { return spiritDataDir() + "/config.json"; }
              export async function loadConfig() {
                timeline.push("storage:loadConfig");
                return {
                  ...( ${JSON.stringify(uiLocale ?? null)} ? { uiLocale: ${JSON.stringify(uiLocale ?? null)} } : {} ),
                  webHost: { enabled: false, host: "127.0.0.1", port: 18800 },
                };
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
              import { spiritDataDir } from "@spiritagent/sessions/host/storage";
              const { timeline } = globalThis.__probe;
              timeline.push("service:evaluated:" + spiritDataDir());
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
              export const setDesktopExtensionHostAdapter = () => {
                timeline.push("service:setDesktopExtensionHostAdapter");
              };
              export const shutdownDesktopHostService = async () => {
                timeline.push("service:shutdownDesktopHostService");
              };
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

    if (${JSON.stringify(triggerWhenReady)}) {
      resolveReady();
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    let beforeQuitPrevented = false;
    if (${JSON.stringify(emitBeforeQuit)} && beforeQuitHandler) {
      beforeQuitHandler({
        preventDefault() {
          beforeQuitPrevented = true;
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    process.stdout.write(JSON.stringify({ timeline, beforeQuitPrevented }));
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
      `Probe process failed (status=${result.status}):\nstderr=${result.stderr}\nstdout=${result.stdout}`,
    );
    return JSON.parse(result.stdout);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

describe("Electron main boot order", () => {
  test("second instance exits without loading workbench host service or blocking before-quit", () => {
    const { timeline, beforeQuitPrevented } = runMainBootProbe({
      lockResult: false,
      triggerWhenReady: false,
      emitBeforeQuit: true,
    });

    assert.deepEqual(timeline, ["electron:requestSingleInstanceLock", "electron:app.quit"]);
    assert.equal(beforeQuitPrevented, false);
  });

  test("primary instance applies data dir override before dynamically importing workbench host service", () => {
    const { timeline, beforeQuitPrevented } = runMainBootProbe({
      lockResult: true,
      triggerWhenReady: true,
      emitBeforeQuit: true,
    });

    const lockIndex = timeline.indexOf("electron:requestSingleInstanceLock");
    const overrideIndex = timeline.indexOf(
      "storage:setSpiritDataDirOverride:/override/spirit-data-dir",
    );
    const serviceIndex = timeline.indexOf("service:evaluated:/override/spirit-data-dir");
    const adapterIndex = timeline.indexOf("service:setDesktopExtensionHostAdapter");
    const shutdownIndex = timeline.indexOf("service:shutdownDesktopHostService");

    assert.ok(lockIndex >= 0, `expected single-instance lock in timeline: ${timeline.join(", ")}`);
    assert.ok(
      overrideIndex > lockIndex,
      `expected data dir override after single-instance lock: ${timeline.join(", ")}`,
    );
    assert.ok(
      serviceIndex > overrideIndex,
      `expected workbench host service to evaluate after data dir override: ${timeline.join(", ")}`,
    );
    assert.ok(
      adapterIndex > serviceIndex,
      `expected extension host adapter registration after service import: ${timeline.join(", ")}`,
    );
    assert.equal(beforeQuitPrevented, true);
    assert.ok(
      shutdownIndex > adapterIndex,
      `expected before-quit to shut down loaded host service: ${timeline.join(", ")}`,
    );
  });

  test("primary instance initializes uiLocale before building application menu and loading main window", () => {
    const { timeline } = runMainBootProbe({
      lockResult: true,
      triggerWhenReady: true,
      emitBeforeQuit: false,
      uiLocale: "zh-Hans-CN",
    });

    const loadConfigIndex = timeline.indexOf("storage:loadConfig");
    const menuIndex = timeline.findIndex((entry) =>
      entry.startsWith("electron:setApplicationMenu:"),
    );
    const loadWindowIndex = timeline.findIndex(
      (entry) => entry === "electron:window.loadFile" || entry === "electron:window.loadURL",
    );

    assert.ok(loadConfigIndex >= 0, `expected loadConfig in timeline: ${timeline.join(", ")}`);
    assert.ok(
      menuIndex > loadConfigIndex,
      `expected setApplicationMenu after loadConfig: ${timeline.join(", ")}`,
    );
    assert.ok(
      loadWindowIndex > loadConfigIndex,
      `expected main window load after loadConfig: ${timeline.join(", ")}`,
    );
    if (process.platform !== "win32") {
      const menuLabels = JSON.parse(
        timeline[menuIndex].slice("electron:setApplicationMenu:".length),
      );
      assert.ok(
        menuLabels.includes("文件") && menuLabels.includes("编辑"),
        `expected Chinese application menu labels at cold boot, got: ${JSON.stringify(menuLabels)}`,
      );
    }
  });
});
