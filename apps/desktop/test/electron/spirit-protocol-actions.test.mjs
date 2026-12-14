import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { product } from "@spiritagent/product";
import { describe, test } from "vitest";

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));
const mainJsUrl = pathToFileURL(path.join(desktopRoot, "dist-electron/electron/main.js")).href;
const sessionId = "00000000-0000-4000-8000-000000000001";
const secondSessionId = "00000000-0000-4000-8000-000000000002";

function runMainDeepLinkProbe() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "spirit-deep-link-probe-"));
  const appDataDir = path.join(tempRoot, "appdata");
  const scheme = product.urlProtocol;

  const script = `
    import { registerHooks } from "node:module";

    const events = [];
    const handlers = new Map();
    const sentMessages = [];
    const hostCommands = [];
    const protocolRegistrations = [];
    const createdWindows = [];
    let resolveReady;
    const whenReadyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    globalThis.__probe = {
      events,
      handlers,
      sentMessages,
      hostCommands,
      protocolRegistrations,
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
              const {
                events,
                handlers,
                sentMessages,
                protocolRegistrations,
                createdWindows,
                whenReadyPromise,
              } = globalThis.__probe;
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
                  events.push("app.on:" + event);
                  if (!handlers.has(event)) handlers.set(event, []);
                  handlers.get(event).push(handler);
                },
                once: noop,
                whenReady: () => whenReadyPromise,
                focus: noop,
                setAsDefaultProtocolClient(protocol, execPath, args) {
                  protocolRegistrations.push({ protocol, execPath, args });
                  return true;
                },
                setJumpList: () => "ok",
                isPackaged: true,
                dock: { setMenu: noop, setBadge: noop, bounce: () => 0 },
              };

              export class BrowserWindow {
                static getAllWindows() { return createdWindows; }
                static getFocusedWindow() { return createdWindows[0] ?? null; }
                static fromWebContents(wc) {
                  return createdWindows.find((w) => w.webContents === wc) ?? null;
                }
                constructor() {
                  this.id = createdWindows.length + 1;
                  this.webContents = {
                    id: this.id,
                    isDestroyed: () => false,
                    isCrashed: () => false,
                    isLoading: () => false,
                    on: noop,
                    once: noop,
                    send: (channel, payload) => {
                      sentMessages.push({ channel, payload });
                    },
                    setZoomFactor: noop,
                    setWindowOpenHandler: noop,
                    executeJavaScript: async () => null,
                  };
                  createdWindows.push(this);
                }
                isDestroyed() { return false; }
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
                show() { events.push("window.show"); }
                focus() { events.push("window.focus"); }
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

    // 1. Emit open-url BEFORE app.whenReady() resolves (macOS cold launch).
    const openUrlHandlers = handlers.get("open-url") ?? [];
    let preReadyPrevented = false;
    for (const h of openUrlHandlers) {
      h({ preventDefault() { preReadyPrevented = true; } }, ${JSON.stringify(`${scheme}://session/${sessionId}`)});
    }
    const commandsBeforeReady = hostCommands.length;

    // 2. Resolve app.whenReady() and let bootstrapPrimaryInstance + createMainWindow flush.
    resolveReady();
    await new Promise((resolve) => setTimeout(resolve, 150));

    // 3. Emit second-instance with a spirit://new-session URL.
    const secondInstanceHandlers = handlers.get("second-instance") ?? [];
    for (const h of secondInstanceHandlers) {
      h({}, ["Spirit.exe", ${JSON.stringify(`${scheme}://new-session`)}]);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));

    // 4. Emit warm open-url with another session URL and settings URL.
    for (const h of openUrlHandlers) {
      h({ preventDefault() {} }, ${JSON.stringify(`${scheme}://session/${secondSessionId}`)});
      h({ preventDefault() {} }, ${JSON.stringify(`${scheme}://settings`)});
    }
    await new Promise((resolve) => setTimeout(resolve, 50));

    process.stdout.write(JSON.stringify({
      events,
      preReadyPrevented,
      commandsBeforeReady,
      hostCommands,
      sentMessages,
      protocolRegistrations,
      windowCount: createdWindows.length,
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

describe("spirit:// deep-link routing in Electron main", () => {
  test("buffers pre-ready open-url, registers protocol client, and routes open-url and second-instance deep links", () => {
    const result = runMainDeepLinkProbe();

    assert.ok(result.events.includes("app.on:open-url"), "expected app.on('open-url') listener");
    assert.equal(result.preReadyPrevented, true);
    assert.equal(result.commandsBeforeReady, 0);
    assert.equal(result.windowCount, 1);

    assert.ok(
      result.protocolRegistrations.some((entry) => entry.protocol === product.urlProtocol),
      `expected setAsDefaultProtocolClient(${product.urlProtocol}): ${JSON.stringify(result.protocolRegistrations)}`,
    );

    const openSessionCommands = result.hostCommands.filter((c) => c.command === "openSession");
    assert.deepEqual(
      openSessionCommands.map((c) => c.payload?.sessionId),
      [sessionId, secondSessionId],
    );

    const channels = result.sentMessages.map((m) => m.channel);
    assert.ok(
      channels.includes("desktop:new-session"),
      `expected desktop:new-session: ${channels}`,
    );
    assert.ok(
      channels.includes("desktop:open-settings"),
      `expected desktop:open-settings: ${channels}`,
    );
  });
});
