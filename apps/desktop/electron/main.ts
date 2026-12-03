import { existsSync, readFileSync, statSync } from "node:fs";
import { copyFile, lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

import {
  BrowserWindow,
  IpcMainInvokeEvent,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
} from "electron";

import { detectPreviewableImageFile } from "@spiritagent/workspace/image-file-support";
import { configureElectronProductStorage } from "./product-storage.js";
import { product } from "@spiritagent/product";
import { setWorkspaceSystemOperations } from "@spiritagent/workspace/platform";

setWorkspaceSystemOperations({
  trashItem: (path) => shell.trashItem(path),
  openPath: (path) => shell.openPath(path),
  showItemInFolder: (path) => shell.showItemInFolder(path),
});

import {
  registerDesktopNotifications,
  registerWindowsToastActivationHandler,
  setApprovalNotificationHandler,
  setNotificationOpenHandler,
  setNotificationReplyHandler,
  showDesktopNotification,
  type DesktopNotificationReplyPayload,
} from "./desktop-notifications.js";
import type { DesktopNotificationContext } from "../src/lib/desktop-notification-types.js";
import {
  registerDesktopAttention,
  setDesktopAttentionPending,
  refreshDesktopAttention,
} from "./desktop-attention.js";
import {
  installMcpAppSandboxProtocolHandler,
  installSpiritGeneratedAssetProtocolHandler,
  registerSpiritGeneratedAssetPrivilegedScheme,
} from "./generated-asset-protocol.js";
import { MCP_APP_DESKTOP_SANDBOX_URL } from "@spiritagent/mcp";
import { syncWindowsJumpList } from "./sync-windows-jump-list.js";
import {
  bindMacOSDockMenuDeps,
  disposeMacOSDockMenu,
  syncMacOSDockMenu,
} from "./sync-macos-dock-menu.js";
import { bindStatusTrayDeps, disposeStatusTray, syncStatusTray } from "./status-tray.js";
import {
  bindSpiritProtocolActionHandlers,
  flushPendingSpiritProtocolActions,
  handleSpiritNewSessionRequest,
  handleSpiritOpenSessionRequest,
} from "./spirit-protocol-actions.js";
import {
  getAppAwayFromUser,
  registerScreenLockPresence,
  registerWindowPresence,
} from "./window-presence.js";
import { openSystemTerminalInDirectory } from "./open-system-terminal.js";
import { WorkspacePtyManager } from "./workspace-pty.js";
import { shouldBlockExtensionTabNavigation } from "./extension-ui-protocol.js";
import { emailComposerUrl } from "./email-composer.js";
import { ExtensionWebViewManager } from "./extension-web-view.js";
import { applyWebviewAttachPolicy } from "./webview-attach-policy.js";
import { toggleBrowserWindowFullScreen } from "./window-fullscreen.js";

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
import {
  buildCrashLogText,
  buildIssueFeedbackUrl,
  crashPageDataUrl,
  installMainStderrCapture,
  recordCrashLog,
  recordRendererError,
  type CrashSceneDetails,
  type RendererErrorReport,
} from "./crash-report.js";

import type { DesktopLiveUpdate, DesktopSnapshot } from "../src/types.js";
import {
  DEFAULT_TRANSLUCENCY,
  isNativeTranslucencyEnabled,
  parseTranslucencyPreference,
  type TranslucencyPreference,
} from "../src/lib/translucency.js";

registerSpiritGeneratedAssetPrivilegedScheme();
configureElectronProductStorage(app);

const gotSpiritSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSpiritSingleInstanceLock) {
  app.quit();
} else {
  const spiritDataDir = resolveConfiguredSpiritDataDir();
  setSpiritDataDirOverride(spiritDataDir);

  app.on("second-instance", (_event, argv) => {
    if (!handleWindowsLaunchArgv(argv)) {
      focusSpiritDesktopWindows();
    }
  });
}

function focusSpiritDesktopWindows(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue;
    }
    if (window.isMinimized()) {
      window.restore();
    }
    window.show();
    window.focus();
  }
}

/** First launch: reveal only after the renderer's LaunchSplash is ready, avoiding the pure-black empty frame before React mounts. */
function revealMainWindowWhenLaunchSplashReady(window: BrowserWindow): void {
  if (window.isDestroyed()) {
    return;
  }
  if (window.isVisible()) {
    return;
  }
  window.show();
  if (process.platform === "darwin") {
    app.focus({ steal: true });
  }
  window.focus();
}

async function focusOrCreateSpiritDesktopWindows(): Promise<void> {
  const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
  if (windows.length === 0) {
    await createMainWindow();
    return;
  }
  focusSpiritDesktopWindows();
}

type DesktopHostServiceModule = typeof import("@spiritagent/workbench/host/service");
let desktopHostServiceModule: DesktopHostServiceModule | undefined;
let desktopHostServiceModulePromise: Promise<DesktopHostServiceModule> | undefined;

async function loadDesktopHostService(): Promise<DesktopHostServiceModule> {
  if (desktopHostServiceModule) {
    return desktopHostServiceModule;
  }
  desktopHostServiceModulePromise ??= import("@spiritagent/workbench/host/service").then(
    (loaded) => {
      desktopHostServiceModule = loaded;
      return loaded;
    },
  );
  return desktopHostServiceModulePromise;
}

function requireDesktopHostService(): DesktopHostServiceModule {
  if (!desktopHostServiceModule) {
    throw new Error("DesktopHostService has not been loaded yet.");
  }
  return desktopHostServiceModule;
}
import { webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import {
  configFilePath,
  loadConfig,
  resolveConfiguredSpiritDataDir,
  setSpiritDataDirOverride,
  spiritDataDir,
  type DesktopWebHostConfigFile,
} from "@spiritagent/sessions/host/storage";
import { parseWindowsLaunchArgv } from "../src/lib/windows-launch-argv.js";
import { setDesktopWebHostRuntimeStatus } from "@spiritagent/sessions/host/web-host-state";
import {
  callDesktopRemoteControl,
  subscribeDesktopRemoteControl,
} from "@spiritagent/sessions/host/remote-control-client";
import { diffLiveSnapshots } from "../src/lib/live-update.js";
import {
  type ApplicationMenuSection,
  popupApplicationMenuSection,
  rememberEditCommandState,
  setDesktopApplicationMenu,
} from "./application-menu.js";
import { resolveDesktopWebHostFromEnv } from "@spiritagent/http/http-host";
import { stopWorkbenchChild, type WorkbenchChildState } from "./workbench-child.js";

import { resolveRendererDistPath } from "./renderer-dist.js";

import { assertExtensionExternalUrl } from "./extension-external-url.js";
import { createTrustedIpcRegistrar } from "./ipc-sender-guard.js";
import { listSystemFonts } from "./system-fonts.js";
import { syncWindowsImmersiveDarkMode } from "./win-dwm.js";
import { PRODUCT_DISPLAY_NAME } from "./product-display-name.js";
import i18nHost from "../src/lib/i18n-host.js";
import { resolveUiLocalePreference } from "../src/lib/ui-locale.js";

/** Must match `titleBarOverlay.height` and the custom title bar CSS height (px) */
const TITLE_BAR_OVERLAY_HEIGHT = 32;
const LOCAL_IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const MANAGED_ASSET_PROTOCOL = `${product.urlProtocol}:`;
const MANAGED_ASSET_HOST = "generated";
const MANAGED_GENERATED_IMAGES_DIR = "generated-images";
const MANAGED_GENERATED_VIDEOS_DIR = "generated-videos";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

installMainStderrCapture();

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

let desktopWebHostConfig: DesktopWebHostConfigFile | undefined;
const desktopWorkbenchProcess: WorkbenchChildState = {};
let unsubscribeDesktopRemoteControl: (() => void) | undefined;
let quittingAfterDesktopWebHostStop = false;
let unsubscribeDesktopDreamUpdates: (() => void) | undefined;
let unsubscribeDesktopAutomationsUpdates: (() => void) | undefined;
let unsubscribeDesktopSessionListUpdates: (() => void) | undefined;
let unsubscribeDesktopTasksUpdates: (() => void) | undefined;
let unsubscribeDesktopWorkspaceToolTabsUpdates: (() => void) | undefined;
let unsubscribeDesktopExtensionTabEvents: (() => void) | undefined;
let unsubscribeDesktopExtensionWebViewEvents: (() => void) | undefined;
/** Last snapshot pushed to each webContents; basis for incremental (delta) live updates. Reset on renderer reload. */
const lastLivePushByWebContents = new WeakMap<Electron.WebContents, DesktopSnapshot>();
let desktopHostShutdownComplete = false;
let desktopHostShutdownPromise: Promise<void> | undefined;

const workspacePtyManager = new WorkspacePtyManager();
const extensionWebViewManager = new ExtensionWebViewManager({
  resolveOwner: (request) =>
    requireDesktopHostService().resolveDesktopExtensionWebViewOwner(request),
  publish: (event) => requireDesktopHostService().publishDesktopExtensionWebViewEvent(event),
  downloadsDir: (viewId) => path.join(webViewDownloadsRoot(spiritDataDir()), viewId),
});

const desktopExtensionHostAdapter: NonNullable<
  Parameters<DesktopHostServiceModule["setDesktopExtensionHostAdapter"]>[0]
> = {
  async showMessageBox(request) {
    const targetWindow = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
    const options = {
      title: request.title,
      message: request.message,
      ...(request.detail ? { detail: request.detail } : {}),
      ...(request.buttons?.length ? { buttons: request.buttons } : {}),
      ...(request.cancelId !== undefined ? { cancelId: request.cancelId } : {}),
      ...(request.defaultId !== undefined ? { defaultId: request.defaultId } : {}),
      ...(request.noLink ? { noLink: request.noLink } : {}),
      ...(request.type ? { type: request.type } : {}),
    };
    if (targetWindow) {
      await dialog.showMessageBox(targetWindow, options);
      return;
    }
    await dialog.showMessageBox(options);
  },
  async openExternal(url) {
    await shell.openExternal(assertExtensionExternalUrl(url).toString());
  },
  ui: {
    async open() {
      throw new Error("Extension identity is not bound to the view API.");
    },
  },
  automationTriggers: {
    async update() {
      throw new Error("Extension identity is not bound to the Automation trigger API.");
    },
  },
  tabs: {
    async list() {
      throw new Error("Extension identity is not bound to the tab API.");
    },
    async open() {
      throw new Error("Extension identity is not bound to the tab API.");
    },
    async focus() {
      throw new Error("Extension identity is not bound to the tab API.");
    },
    async close() {
      throw new Error("Extension identity is not bound to the tab API.");
    },
    async update() {
      throw new Error("Extension identity is not bound to the tab API.");
    },
    emit() {
      throw new Error("Extension identity is not bound to the tab API.");
    },
  },
  webViews: {
    async list() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    onChange() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async attachDebugger() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async navigate() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async goBack() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async goForward() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async reload() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async getState() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async capture() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async executeScript() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async insertCss() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
    async removeCss() {
      throw new Error("Extension identity is not bound to the WebView API.");
    },
  },
  forExtension(extensionId, windowId) {
    const resolveWindowId = (requested?: string) => {
      if (requested) return requested;
      if (windowId) return windowId;
      const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!target) throw new Error("No Desktop window is available for the extension tab.");
      return workspaceWindowIdForWebContents(target.webContents);
    };
    const liveWindowIds = () =>
      BrowserWindow.getAllWindows()
        .filter((window) => !window.isDestroyed())
        .map((window) => workspaceWindowIdForWebContents(window.webContents));
    let emitChain = Promise.resolve();
    /** An unbound host lists tabs across windows, so a tab is acted on in the window holding it. */
    const windowOfTab = async (instanceId: string) => {
      if (windowId) return windowId;
      const tabs = await requireDesktopHostService().listDesktopExtensionTabs(
        extensionId,
        liveWindowIds(),
      );
      return tabs.find((tab) => tab.instanceId === instanceId)?.windowId ?? resolveWindowId();
    };
    return {
      boundExtensionId: extensionId,
      showMessageBox: (request) => desktopExtensionHostAdapter.showMessageBox(request),
      openExternal: (url) => desktopExtensionHostAdapter.openExternal(url),
      ui: {
        async open(viewId, params) {
          const view = await requireDesktopHostService().resolveDesktopExtensionViewFile(
            extensionId,
            viewId,
          );
          if (!view) {
            throw new Error(`Unknown extension view: ${extensionId}/${viewId}`);
          }
          return requireDesktopHostService().openDesktopHostExtensionUiSession({
            extensionId,
            viewId,
            params,
          });
        },
      },
      automationTriggers: {
        update: (contributionId, patch) =>
          requireDesktopHostService().updateDesktopAutomationTriggerContribution({
            extensionId,
            contributionId,
            patch,
          }),
      },
      tabs: {
        list: () =>
          requireDesktopHostService().listDesktopExtensionTabs(extensionId, liveWindowIds()),
        open: (request) =>
          requireDesktopHostService().openDesktopExtensionTab({
            ...request,
            extensionId,
            windowId: resolveWindowId(request.windowId),
          }),
        focus: async (instanceId) =>
          requireDesktopHostService().focusDesktopExtensionTab({
            extensionId,
            windowId: await windowOfTab(instanceId),
            instanceId,
          }),
        close: async (instanceId) =>
          requireDesktopHostService().closeDesktopExtensionTab({
            extensionId,
            windowId: await windowOfTab(instanceId),
            instanceId,
          }),
        update: async (instanceId, patch) =>
          requireDesktopHostService().updateDesktopExtensionTab({
            extensionId,
            windowId: await windowOfTab(instanceId),
            instanceId,
            patch,
          }),
        emit: (instanceId, event, params) => {
          const send = (target: string) =>
            requireDesktopHostService().emitDesktopExtensionTabEvent({
              extensionId,
              windowId: target,
              instanceId,
              event,
              ...(params === undefined ? {} : { params }),
            });
          if (windowId) {
            send(windowId);
            return;
          }
          // The unbound lookup is async; chaining keeps events in emit order.
          emitChain = emitChain
            .then(() => windowOfTab(instanceId))
            .then(send)
            .catch((error: unknown) => {
              console.error("[extensions] failed to emit a tab event", error);
            });
        },
      },
      webViews: {
        list: () => extensionWebViewManager.listBackend(extensionId),
        onChange: (listener) => extensionWebViewManager.subscribeBackend(extensionId, listener),
        attachDebugger: (viewId) =>
          extensionWebViewManager.attachDebuggerBackend(extensionId, viewId),
        navigate: (viewId, url) =>
          extensionWebViewManager.navigateBackend(extensionId, viewId, url),
        goBack: (viewId) => extensionWebViewManager.goBackBackend(extensionId, viewId),
        goForward: (viewId) => extensionWebViewManager.goForwardBackend(extensionId, viewId),
        reload: (viewId) => extensionWebViewManager.reloadBackend(extensionId, viewId),
        getState: (viewId) => extensionWebViewManager.getStateBackend(extensionId, viewId),
        capture: (viewId, rect) =>
          extensionWebViewManager.captureBackend(extensionId, viewId, rect),
        executeScript: (viewId, code) =>
          extensionWebViewManager.executeScriptBackend(extensionId, viewId, code),
        insertCss: (viewId, css) =>
          extensionWebViewManager.insertCssBackend(extensionId, viewId, css),
        removeCss: (viewId, cssKey) =>
          extensionWebViewManager.removeCssBackend(extensionId, viewId, cssKey),
      },
      forExtension: (_nextExtensionId, nextWindowId) =>
        desktopExtensionHostAdapter.forExtension(extensionId, nextWindowId ?? windowId),
    };
  },
};

function shouldStartDesktopWebHostFromEnv(): boolean {
  return process.env.SPIRIT_DESKTOP_WEB_HOST === "1";
}

function rendererDistPath(): string {
  return resolveRendererDistPath(__dirname);
}

async function startDesktopWebHostFromEnv(): Promise<void> {
  if (!shouldStartDesktopWebHostFromEnv()) {
    return;
  }
  const { host, port } = resolveDesktopWebHostFromEnv();
  const config = await loadConfig();
  await syncDesktopWebHostWithConfig({
    ...config.webHost,
    enabled: true,
    host,
    port,
  });
}

async function syncInitialDesktopWebHost(): Promise<void> {
  if (shouldStartDesktopWebHostFromEnv()) {
    await startDesktopWebHostFromEnv();
    return;
  }
  const config = await loadConfig();
  await syncDesktopWebHostWithConfig(config.webHost);
}

async function startDesktopRemoteControlSync(): Promise<void> {
  await syncInitialDesktopWebHost();
  unsubscribeDesktopRemoteControl = await subscribeDesktopRemoteControl(spiritDataDir(), {
    onUpdated: () => {
      void (async () => {
        const config = await loadConfig();
        await syncDesktopWebHostWithConfig(config.webHost);
        await requireDesktopHostService().refreshDesktopRemoteControlConfig();
      })();
    },
    onConfirmationRequested: () => {
      void (async () => {
        const config = await loadConfig();
        await syncDesktopWebHostWithConfig(config.webHost);
        await requireDesktopHostService().refreshDesktopRemoteControlConfig();
      })();
    },
  });
}

function handleWindowsLaunchArgv(argv: readonly string[]): boolean {
  const parsed = parseWindowsLaunchArgv(argv);
  if (!parsed) {
    return false;
  }
  if (parsed.kind === "new-session") {
    handleSpiritNewSessionRequest();
    return true;
  }
  void handleSpiritOpenSessionRequest(parsed.sessionId);
  return true;
}

async function handleSpiritOpenSessionFromProtocol(sessionId: string): Promise<void> {
  try {
    const next = await invokeMainDesktopHostCommand("openSession", { sessionId });
    if (isDesktopSnapshot(next)) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send("desktop:notify-refresh");
        }
      }
    }
  } catch (error) {
    console.error("[spirit-desktop] open-session protocol failed:", error);
  }
}

async function replyFromNotification(
  command: "replyPendingApproval" | "replyPendingQuestions",
  request: Record<string, unknown>,
  context: DesktopNotificationContext,
): Promise<void> {
  try {
    const next = await invokeMainDesktopHostCommand(command, {
      request: {
        ...request,
        ...(context.requestId ? { requestId: context.requestId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      },
    });
    if (isDesktopSnapshot(next)) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send("desktop:notify-refresh");
        }
      }
    }
  } catch (error) {
    console.error(`[spirit-desktop] ${command} from notification failed:`, error);
  }
}

async function handleApprovalNotificationAction(
  decision: "allow" | "deny",
  context: DesktopNotificationContext,
): Promise<void> {
  await replyFromNotification("replyPendingApproval", { decision: { kind: decision } }, context);
}

async function handleNotificationReply(payload: DesktopNotificationReplyPayload): Promise<void> {
  const text = payload.text.trim();
  const context = payload.context ?? {};
  if (!text) {
    return;
  }
  if (payload.kind === "approval") {
    await replyFromNotification(
      "replyPendingApproval",
      { decision: { kind: "guidance", userMessage: text } },
      context,
    );
    return;
  }
  // Inline replies are only offered for a single question, so the reply answers that question.
  if (!context.questionId) {
    return;
  }
  await replyFromNotification(
    "replyPendingQuestions",
    {
      result: {
        status: "answered",
        answers: [{ questionId: context.questionId, selectedOptionIds: [], customText: text }],
      },
    },
    context,
  );
}

function workspaceWindowIdForWebContents(webContents: Electron.WebContents): string {
  const owner = BrowserWindow.fromWebContents(webContents);
  const primary = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
  return owner && primary === owner ? "main" : `window-${owner?.id ?? webContents.id}`;
}

async function invokeMainDesktopHostCommand(
  command: Parameters<DesktopHostServiceModule["invokeDesktopHostCommand"]>[0],
  payload?: unknown,
) {
  const result = await requireDesktopHostService().invokeDesktopHostCommand(command, payload);
  const shouldSyncWebHost =
    (command === "bootstrap" || command === "updateConfig") && isDesktopSnapshot(result);
  if (shouldSyncWebHost) {
    const config = await loadConfig();
    await syncDesktopWebHostWithConfig(config.webHost);
    if (command === "bootstrap" || command === "updateConfig") {
      // Toggling the tray must take effect immediately; it does not go through the session-list trailing-edge coalescing.
      void syncStatusTray();
    }
  }
  return result;
}

async function syncDesktopWebHostWithConfig(config: DesktopWebHostConfigFile): Promise<void> {
  const wasEnabled = desktopWebHostConfig?.enabled === true;
  desktopWebHostConfig = config;

  if (!config.enabled) {
    setDesktopWebHostRuntimeStatus({
      state: "disabled",
      host: config.host,
      port: config.port,
    });
    return;
  }

  setDesktopWebHostRuntimeStatus({
    state: "starting",
    host: config.host,
    port: config.port,
  });

  try {
    await ensureDesktopWorkbenchProcess(config);
    setDesktopWebHostRuntimeStatus({
      state: "running",
      host: config.host,
      port: config.port,
      url: `http://${config.host}:${config.port}`,
    });
  } catch (error) {
    if (!wasEnabled) {
      await callDesktopRemoteControl(spiritDataDir(), "remote.disable").catch(() => undefined);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("[spirit-desktop] start desktop web host failed", error);
    setDesktopWebHostRuntimeStatus({
      state: "error",
      host: config.host,
      port: config.port,
      error: message,
    });
  }
}

async function ensureDesktopWorkbenchProcess(config: DesktopWebHostConfigFile): Promise<void> {
  const available = await callDesktopRemoteControl<{ hostAvailable?: boolean }>(
    spiritDataDir(),
    "remote.getState",
  );
  if (available.hostAvailable) return;

  if (!desktopWorkbenchProcess.child) {
    const require = createRequire(import.meta.url);
    const entry = require.resolve("@spiritagent/workbench/entry");
    const child = spawn(process.execPath, [entry, "serve"], {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        SPIRIT_DATA_DIR: spiritDataDir(),
        SPIRIT_SERVER_DATA_DIR: spiritDataDir(),
        SPIRIT_WEB_HOST: config.host,
        SPIRIT_WEB_PORT: String(config.port),
      },
    });
    desktopWorkbenchProcess.child = child;
    child.once("exit", () => {
      if (desktopWorkbenchProcess.child === child) desktopWorkbenchProcess.child = undefined;
    });
    child.unref();
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const current = await callDesktopRemoteControl<{ hostAvailable?: boolean }>(
      spiritDataDir(),
      "remote.getState",
    );
    if (current.hostAvailable) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stopWorkbenchChild(desktopWorkbenchProcess);
  throw new Error("Workbench Host startup timed out.");
}

function isDesktopSnapshot(value: unknown): value is DesktopSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    "remoteControl" in value &&
    "config" in value &&
    "conversation" in value
  );
}

/** Windows taskbar / window icon: build/icon.png (generated from the brand SVG at build time, see scripts/gen-brand-assets.mjs). */
function resolveWindowIconPath(): string | undefined {
  const fromBuild = path.join(__dirname, "..", "..", "build", "icon.png");
  if (existsSync(fromBuild)) {
    return fromBuild;
  }
  const fromCwd = path.join(process.cwd(), "build", "icon.png");
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return undefined;
}

const WINDOWS_JUMP_LIST_REFRESH_COALESCE_MS = 1_000;
let windowsJumpListRefreshTimer: ReturnType<typeof setTimeout> | undefined;
const STATUS_TRAY_REFRESH_COALESCE_MS = 1_000;
let statusTrayRefreshTimer: ReturnType<typeof setTimeout> | undefined;
const MACOS_DOCK_MENU_REFRESH_COALESCE_MS = 1_000;
let macOSDockMenuRefreshTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Session list updates may fire at high frequency (each one does listSessions + app.setJumpList);
 * the jump list only needs eventual consistency, so refresh is coalesced here on the trailing
 * edge. This is the only throttle point for the jump list.
 */
function refreshWindowsJumpList(): void {
  if (process.platform !== "win32") {
    return;
  }
  if (windowsJumpListRefreshTimer !== undefined) {
    return;
  }
  windowsJumpListRefreshTimer = setTimeout(() => {
    windowsJumpListRefreshTimer = undefined;
    void syncWindowsJumpList(
      () => requireDesktopHostService().invokeDesktopHostCommand("listSessions"),
      resolveWindowIconPath(),
    );
  }, WINDOWS_JUMP_LIST_REFRESH_COALESCE_MS);
}

/** Tray menu refresh on session / config / language changes; trailing-edge coalescing avoids high-frequency listSessions. */
function refreshStatusTray(): void {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return;
  }
  if (statusTrayRefreshTimer !== undefined) {
    clearTimeout(statusTrayRefreshTimer);
  }
  statusTrayRefreshTimer = setTimeout(() => {
    statusTrayRefreshTimer = undefined;
    void syncStatusTray();
  }, STATUS_TRAY_REFRESH_COALESCE_MS);
}

/** macOS Dock context session list; not tied to trayIcon, trailing-edge coalescing avoids high-frequency listSessions. */
function refreshMacOSDockMenu(): void {
  if (process.platform !== "darwin") {
    return;
  }
  if (macOSDockMenuRefreshTimer !== undefined) {
    clearTimeout(macOSDockMenuRefreshTimer);
  }
  macOSDockMenuRefreshTimer = setTimeout(() => {
    macOSDockMenuRefreshTimer = undefined;
    void syncMacOSDockMenu();
  }, MACOS_DOCK_MENU_REFRESH_COALESCE_MS);
}

/** Matches the Void dark `--background` (#000000) in `src/styles.css`; used as the window background when translucency is off, so the WebView does not show through as Chromium #121212 */
const WIN32_APP_BACKGROUND_DARK = "#000000";
const WIN32_APP_BACKGROUND_LIGHT = "#fafafa";

/** Matches Tauri `frame_chrome`: use a transparent background with window-level translucent materials, leaving compositing to the system compositor. */
function electronRootBackgroundForBackdrop(
  translucencyEnabled: boolean,
  darkContent: boolean,
): string {
  if (translucencyEnabled && (process.platform === "win32" || process.platform === "darwin")) {
    return "#00000000";
  }
  return darkContent ? WIN32_APP_BACKGROUND_DARK : WIN32_APP_BACKGROUND_LIGHT;
}

/** Config keys read synchronously for first-frame renderer IPC (Win Mica / macOS Vibrancy, OOBE). */
let cachedDesktopConfigFlags:
  | {
      mtimeMs: number;
      size: number;
      translucency: TranslucencyPreference;
      onboardingCompleted: boolean;
    }
  | undefined;

/**
 * This value is exposed to the renderer via sync IPC (`desktop:read-translucency` /
 * `desktop:read-onboarding-completed`): the first React frame must get it before the host
 * snapshot is ready, and cannot be made async. To avoid reading and parsing the entire
 * config file on every sync IPC, it is cached by mtime/size and only re-read when the
 * config file changes.
 */
function readDesktopConfigFlagsFromDisk(): {
  translucency: TranslucencyPreference;
  onboardingCompleted: boolean;
} {
  const filePath = configFilePath();
  let mtimeMs: number;
  let size: number;
  try {
    const stats = statSync(filePath);
    mtimeMs = stats.mtimeMs;
    size = stats.size;
  } catch {
    return { translucency: DEFAULT_TRANSLUCENCY, onboardingCompleted: false };
  }
  if (
    cachedDesktopConfigFlags &&
    cachedDesktopConfigFlags.mtimeMs === mtimeMs &&
    cachedDesktopConfigFlags.size === size
  ) {
    return {
      translucency: cachedDesktopConfigFlags.translucency,
      onboardingCompleted: cachedDesktopConfigFlags.onboardingCompleted,
    };
  }

  let translucency: TranslucencyPreference = DEFAULT_TRANSLUCENCY;
  let onboardingCompleted = false;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
      translucency?: unknown;
      onboardingCompleted?: boolean;
    };
    translucency = parseTranslucencyPreference(parsed.translucency);
    onboardingCompleted = parsed.onboardingCompleted === true;
  } catch {
    translucency = DEFAULT_TRANSLUCENCY;
    onboardingCompleted = false;
  }
  cachedDesktopConfigFlags = { mtimeMs, size, translucency, onboardingCompleted };
  return { translucency, onboardingCompleted };
}

function readTranslucencyFromDisk(): TranslucencyPreference {
  return readDesktopConfigFlagsFromDisk().translucency;
}

function readOnboardingCompletedFromDisk(): boolean {
  return readDesktopConfigFlagsFromDisk().onboardingCompleted;
}

const MACOS_WINDOW_VIBRANCY = "under-window" as const;

/**
 * macOS traffic light position cache: the UI scale lives in renderer localStorage, which the
 * main process cannot read at window construction time; if we waited for the renderer to
 * report it after startup (about 1s measured), the traffic lights would sit at the default
 * position and then jump.
 * So the renderer persists the position on every sync, and the next launch uses it directly
 * as a BrowserWindow constructor parameter.
 */
function trafficLightPositionCachePath(): string {
  return path.join(app.getPath("userData"), "traffic-light-position.json");
}

/**
 * UI layout zoom cache: the zoom value lives in renderer localStorage, which the main process
 * cannot read at window construction time. The renderer persists it on every change via
 * `desktop:persist-ui-layout-scale`, and the next launch applies it to the webContents right after
 * load, while the window is still hidden behind the launch splash.
 * Keep the bounds in sync with UI_LAYOUT_SCALE_MIN/MAX in src/lib/ui-layout-scale.ts.
 */
function uiLayoutScaleCachePath(): string {
  return path.join(app.getPath("userData"), "ui-layout-scale.json");
}

function clampUiLayoutScaleValue(scale: number): number {
  return Math.min(1.25, Math.max(0.8, scale));
}

function readUiLayoutScaleFromDisk(): number {
  try {
    const parsed = JSON.parse(readFileSync(uiLayoutScaleCachePath(), "utf8")) as {
      scale?: unknown;
    };
    if (typeof parsed.scale === "number" && Number.isFinite(parsed.scale)) {
      return clampUiLayoutScaleValue(parsed.scale);
    }
  } catch {
    // First launch or missing cache: default zoom 1
  }
  return 1;
}

function readTrafficLightPositionFromDisk(): { x: number; y: number } | undefined {
  try {
    const parsed = JSON.parse(readFileSync(trafficLightPositionCachePath(), "utf8")) as {
      x?: unknown;
      y?: unknown;
    };
    if (
      typeof parsed.x === "number" &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === "number" &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // First launch or missing cache: use the scale=1 inset (see computeDarwinTrafficLightPosition)
  }
  return undefined;
}

function nativeTranslucencyActive(translucencyEnabled: boolean): boolean {
  return translucencyEnabled && (process.platform === "win32" || process.platform === "darwin");
}

/** Keep in sync with `THEME_STORAGE_KEY` in `src/lib/theme.ts` */
const RENDERER_THEME_STORAGE_KEY = "spirit-desktop-theme";

type RendererThemePrefs = {
  dark: boolean;
  nativeTheme: "system" | "light" | "dark";
  pref: string;
};

const READ_RENDERER_THEME_PREFS_JS = `(() => {
  const raw = localStorage.getItem(${JSON.stringify(RENDERER_THEME_STORAGE_KEY)});
  const pref =
    raw === 'dark' || raw === 'light' || raw === 'system' ? raw : 'system';
  const resolveDark = (p) => {
    if (p === 'dark') return true;
    if (p === 'light') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  };
  const nativeFor = (p) =>
    p === 'system' ? 'system' : p === 'dark' ? 'dark' : 'light';
  return { dark: resolveDark(pref), nativeTheme: nativeFor(pref), pref };
})()`;

async function readRendererThemePrefs(window: BrowserWindow): Promise<RendererThemePrefs | null> {
  try {
    return (await window.webContents.executeJavaScript(
      READ_RENDERER_THEME_PREFS_JS,
    )) as RendererThemePrefs;
  } catch (err) {
    console.error("[spirit-desktop] readRendererThemePrefs failed", err);
    return null;
  }
}

function applyRendererThemePrefs(window: BrowserWindow, prefs: RendererThemePrefs): void {
  nativeTheme.themeSource = prefs.nativeTheme;
  applyNativeWindowBackdrop(window, prefs.dark);
}

/**
 * Does not depend on preload IPC: reads the theme from localStorage and syncs the native window material.
 */
async function syncBrowserWindowFrameFromRendererStorage(
  window: BrowserWindow,
): Promise<RendererThemePrefs | null> {
  const prefs = await readRendererThemePrefs(window);
  if (!prefs) {
    return null;
  }
  applyRendererThemePrefs(window, prefs);
  return prefs;
}

function applyNativeWindowBackdrop(
  window: BrowserWindow,
  darkContent: boolean,
  translucencyOverride?: boolean,
): void {
  const translucencyEnabled =
    translucencyOverride ?? isNativeTranslucencyEnabled(readTranslucencyFromDisk());

  if (process.platform === "win32") {
    try {
      // Use the system Mica material enum value when translucency is enabled
      window.setBackgroundMaterial(translucencyEnabled ? "mica" : "none");
    } catch (err) {
      console.error("[spirit-desktop] setBackgroundMaterial failed", err);
    }
  } else if (process.platform === "darwin") {
    try {
      window.setVibrancy(translucencyEnabled ? MACOS_WINDOW_VIBRANCY : null);
    } catch (err) {
      console.error("[spirit-desktop] setVibrancy failed", err);
    }
  }

  window.setBackgroundColor(
    electronRootBackgroundForBackdrop(nativeTranslucencyActive(translucencyEnabled), darkContent),
  );

  if (process.platform === "win32") {
    syncWindowsImmersiveDarkMode(window, darkContent);
  }

  if (process.platform !== "win32") {
    return;
  }

  try {
    // With translucency off, an opaque overlay would cover the bottom row of the WebView title
    // bar (including its `border-b`), leaving a missing line segment next to the caption buttons.
    // Transparent overlay: the background and bottom border are painted by the page showing
    // through, and the system only draws the three button glyphs (same as when enabled).
    window.setTitleBarOverlay({
      height: TITLE_BAR_OVERLAY_HEIGHT,
      color: "#00000000",
      symbolColor: darkContent ? "#f5f5f5" : "#1f1f1f",
    });
  } catch {
    // Ignore when the overlay is not enabled or the platform does not support it
  }
}

/** Grace period for an unresponsive renderer to recover before it is replaced by the crash page. */
const RENDERER_UNRESPONSIVE_GRACE_MS = 10_000;

function showRendererCrashPage(window: BrowserWindow, details: CrashSceneDetails): void {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return;
  }
  const logText = buildCrashLogText(details);
  console.error(
    `[spirit-desktop] renderer ${details.trigger} (reason=${details.reason}); showing crash page`,
  );
  const feedbackUrl = buildIssueFeedbackUrl({
    trigger: details.trigger,
    reason: details.reason,
    exitCode: details.exitCode,
    logText,
    env: {
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      packaged: app.isPackaged,
    },
  });
  const url = crashPageDataUrl(
    {
      title: i18nHost.t("crashPage.title"),
      description: i18nHost.t(
        details.trigger === "renderer-error"
          ? "crashPage.rendererErrorDescription"
          : "crashPage.description",
      ),
      reportLabel: i18nHost.t("crashPage.reportOnGitHub"),
      lang: i18nHost.language,
    },
    logText,
    {
      translucency: nativeTranslucencyActive(
        isNativeTranslucencyEnabled(readTranslucencyFromDisk()),
      ),
    },
    { url: feedbackUrl },
  );
  // The crash page has no scripts, so the feedback link navigates in-window; intercept it
  // and hand the issue URL to the external browser instead. All other navigations (e.g.
  // reloading back into the app) pass through untouched.
  const interceptFeedbackNavigation = (event: Electron.Event, navUrl: string): void => {
    if (navUrl !== feedbackUrl) {
      return;
    }
    event.preventDefault();
    void shell.openExternal(feedbackUrl).catch((err) => {
      console.error("[spirit-desktop] failed to open crash feedback URL", err);
    });
  };
  window.webContents.on("will-navigate", interceptFeedbackNavigation);
  window.webContents.once("destroyed", () => {
    window.webContents.removeListener("will-navigate", interceptFeedbackNavigation);
  });
  window.webContents.loadURL(url).catch((err) => {
    window.webContents.removeListener("will-navigate", interceptFeedbackNavigation);
    console.error("[spirit-desktop] failed to load crash page", err);
  });
}

/** Replaces the blank post-crash window with the crash page; returns cleanup for the listeners. */
function registerRendererCrashPage(window: BrowserWindow): void {
  let crashPageShown = false;
  let forceCrashedForUnresponsive = false;
  let unresponsiveTimer: NodeJS.Timeout | undefined;

  window.webContents.on("render-process-gone", (_event, details) => {
    recordCrashLog(
      "main",
      `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`,
    );
    const unexpected =
      details.reason !== "clean-exit" &&
      // "killed" is intentional teardown, except when we force-killed a hung renderer below
      (details.reason !== "killed" || forceCrashedForUnresponsive);
    if (!unexpected || crashPageShown) {
      return;
    }
    crashPageShown = true;
    showRendererCrashPage(window, {
      trigger: forceCrashedForUnresponsive ? "unresponsive" : "render-process-gone",
      reason: forceCrashedForUnresponsive ? "unresponsive" : details.reason,
      exitCode: details.exitCode,
    });
  });

  window.webContents.on("unresponsive", () => {
    recordCrashLog("main", "renderer became unresponsive");
    if (crashPageShown || unresponsiveTimer) {
      return;
    }
    unresponsiveTimer = setTimeout(() => {
      unresponsiveTimer = undefined;
      if (window.isDestroyed() || window.webContents.isDestroyed() || crashPageShown) {
        return;
      }
      // A hung renderer cannot navigate by itself; force-kill it so the
      // render-process-gone handler above loads the crash page.
      forceCrashedForUnresponsive = true;
      try {
        window.webContents.forcefullyCrashRenderer();
      } catch (err) {
        console.error("[spirit-desktop] forcefullyCrashRenderer failed", err);
      }
    }, RENDERER_UNRESPONSIVE_GRACE_MS);
  });

  window.webContents.on("responsive", () => {
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = undefined;
    }
  });

  window.webContents.on("console-message", (event) => {
    if (event.level !== "warning" && event.level !== "error") {
      return;
    }
    const location = event.sourceId ? ` (${event.sourceId}:${event.lineNumber})` : "";
    recordCrashLog("renderer", `${event.message}${location}`);
  });

  window.once("closed", () => {
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = undefined;
    }
  });
}

async function createMainWindow(): Promise<BrowserWindow> {
  const translucencyOnDisk = isNativeTranslucencyEnabled(readTranslucencyFromDisk());
  const initialDark = nativeTheme.shouldUseDarkColors;
  const initialBg = electronRootBackgroundForBackdrop(
    nativeTranslucencyActive(translucencyOnDisk),
    initialDark,
  );
  const preloadPath = path.join(__dirname, "preload.cjs");
  if (!existsSync(preloadPath)) {
    console.error(
      "[spirit-desktop] preload missing (run build:electron to generate preload.cjs):",
      preloadPath,
    );
  }

  const windowIcon = resolveWindowIconPath();
  const storedTrafficLightPosition =
    process.platform === "darwin" ? readTrafficLightPositionFromDisk() : undefined;

  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    // Phone-class minimum (the standard 360x640 handset viewport), so
    // small-screen and phone-like layouts stay testable by resizing.
    minWidth: 360,
    minHeight: 640,
    show: false,
    ...(windowIcon ? { icon: windowIcon } : {}),
    backgroundColor: initialBg,
    // macOS: always attach the vibrancy layer at construction so runtime setVibrancy and
    // transparent-background switching go through the same compositing path;
    // when Blur is off, call setVibrancy(null) before load so the first frame is not blurred.
    ...(process.platform === "darwin"
      ? {
          vibrancy: MACOS_WINDOW_VIBRANCY,
          visualEffectState: "followWindow",
        }
      : {}),
    ...(process.platform === "darwin"
      ? {
          trafficLightPosition: storedTrafficLightPosition ?? { x: 16, y: 16 },
        }
      : {}),
    titleBarStyle:
      process.platform === "darwin"
        ? "hiddenInset"
        : process.platform === "win32"
          ? "hidden"
          : undefined,
    titleBarOverlay:
      process.platform === "win32"
        ? {
            height: TITLE_BAR_OVERLAY_HEIGHT,
            color: "#00000000",
            symbolColor: initialDark ? "#f5f5f5" : "#1f1f1f",
          }
        : undefined,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      scrollBounce: true,
      spellcheck: false,
      webviewTag: true,
    },
  });

  if (process.platform === "darwin" && !translucencyOnDisk) {
    try {
      window.setVibrancy(null);
    } catch (err) {
      console.error("[spirit-desktop] setVibrancy(null) during create failed", err);
    }
  }

  if (DEV_SERVER_URL) {
    await window.loadURL(DEV_SERVER_URL);
  } else {
    await window.loadFile(path.join(rendererDistPath(), "index.html"));
  }

  // Native Chromium page zoom re-rasterizes canvas content (terminal WebGL, Monaco) at the
  // zoomed resolution; applied before the window is revealed so no unzoomed frame shows.
  const storedUiLayoutScale = readUiLayoutScaleFromDisk();
  if (storedUiLayoutScale !== 1) {
    window.webContents.setZoomFactor(storedUiLayoutScale);
  }

  await syncBrowserWindowFrameFromRendererStorage(window);
  flushPendingSpiritProtocolActions();

  if (process.platform === "darwin") {
    const broadcastWindowFullscreen = () => {
      if (window.isDestroyed()) {
        return;
      }
      window.webContents.send("desktop:window-fullscreen-changed", window.isFullScreen());
    };
    window.on("enter-full-screen", broadcastWindowFullscreen);
    window.on("leave-full-screen", broadcastWindowFullscreen);
    broadcastWindowFullscreen();
  }

  const webContents = window.webContents;
  const webContentsId = webContents.id;
  window.once("closed", () => {
    workspacePtyManager.disposeAllForWebContents(webContentsId);
    extensionWebViewManager.disposeAllForWebContents(webContents);
  });
  // After a renderer crash or main-frame re-navigation (reload / loading a new page), the old
  // renderer-side PTY sessions and their 500ms polling timers are orphaned and must be
  // reclaimed here; same-document navigation (SPA routing) does not trigger this.
  window.webContents.on("render-process-gone", () => {
    workspacePtyManager.disposeAllForWebContents(webContentsId);
    extensionWebViewManager.disposeAllForWebContents(window.webContents);
  });
  registerRendererCrashPage(window);
  window.webContents.on("did-finish-load", () => {
    // A freshly loaded renderer bootstraps its own full snapshot; drop the delta baseline so
    // the next push is a full snapshot and no delta is applied against bootstrapping state.
    lastLivePushByWebContents.delete(window.webContents);
  });
  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (!applyWebviewAttachPolicy(webPreferences, params)) {
      event.preventDefault();
      console.warn("[extensions] blocked a web view outside the extension web view policy", {
        src: params.src,
        partition: params.partition,
      });
    }
  });
  window.webContents.on("will-frame-navigate", (details) => {
    if (shouldBlockExtensionTabNavigation(details.frame?.url ?? "", details.url)) {
      details.preventDefault();
      console.warn("[extensions] blocked extension tab navigation", {
        from: details.frame?.url,
        to: details.url,
      });
    }
  });

  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      workspacePtyManager.disposeAllForWebContents(webContentsId);
      extensionWebViewManager.disposeAllForWebContents(window.webContents);
    }
  });

  registerDesktopNotifications(window);
  registerDesktopAttention(window);
  registerWindowPresence(window);

  window.webContents.setWindowOpenHandler((details) => {
    const url = typeof details.url === "string" ? details.url.trim() : "";
    if (url && isHttpUrl(url) && !window.webContents.isDestroyed()) {
      window.webContents.send("desktop:open-url", { url });
    }
    return { action: "deny" };
  });

  // Windows has no system menu and the top-bar MenubarShortcut does not bind accelerators;
  // F11/F12 are bound by the main process (macOS fullscreen still goes through the system menu role).
  const isDevChrome = Boolean(DEV_SERVER_URL) || !app.isPackaged;
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") {
      return;
    }

    if (process.platform === "win32" && input.key === "F11") {
      event.preventDefault();
      toggleBrowserWindowFullScreen(window.webContents);
      return;
    }

    if (isDevChrome && input.key === "F12") {
      event.preventDefault();
      window.webContents.toggleDevTools();
    }
  });

  return window;
}

if (gotSpiritSingleInstanceLock) {
  app.whenReady().then(async () => {
    const desktopHostService = await loadDesktopHostService();
    desktopHostService.setDesktopExtensionHostAdapter(desktopExtensionHostAdapter);
    setApprovalNotificationHandler(handleApprovalNotificationAction);
    setNotificationReplyHandler(handleNotificationReply);
    registerScreenLockPresence();
    registerWindowsToastActivationHandler();
    installMcpAppSandboxProtocolHandler({ devServerUrl: DEV_SERVER_URL });
    desktopHostService.setDesktopMcpAppSandboxUrlProvider(() => MCP_APP_DESKTOP_SANDBOX_URL);
    installSpiritGeneratedAssetProtocolHandler({
      resolveManagedGeneratedAssetPath,
      videoPreviewMimeType,
      imagePreviewMimeType,
      resolveExtensionViewFile: desktopHostService.resolveDesktopExtensionViewFile,
      resolveExtensionTabFile: desktopHostService.resolveDesktopExtensionTabFile,
      resolveExtensionIconFile: desktopHostService.resolveDesktopExtensionIconFile,
      resolveExtensionPageRuntimePath: () =>
        path.join(rendererDistPath(), "extension-ui", "page-runtime.js"),
    });
    bindSpiritProtocolActionHandlers({
      focusWindows: focusSpiritDesktopWindows,
      openSession: handleSpiritOpenSessionFromProtocol,
    });
    handleWindowsLaunchArgv(process.argv);
    setDesktopApplicationMenu();

    desktopHostService.setDesktopNotificationAdapter({
      isAway: () => Promise.resolve(getAppAwayFromUser()),
      show: async (payload) => {
        const shown = await showDesktopNotification(payload);
        if (shown && payload.kind === "task-complete") {
          setDesktopAttentionPending({ needsTaskComplete: true });
          refreshDesktopAttention(getAppAwayFromUser());
        }
        return shown;
      },
      syncAttention: (flags) => {
        setDesktopAttentionPending(flags);
        refreshDesktopAttention(getAppAwayFromUser());
      },
    });
    setNotificationOpenHandler(async (context) => {
      await focusOrCreateSpiritDesktopWindows();
      if (context.sessionId) {
        await handleSpiritOpenSessionFromProtocol(context.sessionId);
        return;
      }
      if (context.automationId) {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send("desktop:automation-notification", {
              automationId: context.automationId,
            });
          }
        }
      }
    });

    unsubscribeDesktopDreamUpdates = desktopHostService.subscribeDesktopDreamUpdates((snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        // A crashed webContents cannot receive IPC (sending throws EPIPE); the crash page
        // reload re-enables delivery, so skipping here is safe.
        if (window.isDestroyed() || window.webContents.isCrashed()) {
          continue;
        }
        // Incremental push: send only the changed conversation tail when the rest of the
        // snapshot is unchanged, keeping the per-push cost O(delta) at a constant cadence
        // regardless of transcript length. A full snapshot is sent whenever the delta is
        // not applicable (first push, renderer reload, session switch, top-level change).
        const webContents = window.webContents;
        const previous = lastLivePushByWebContents.get(webContents);
        const delta = previous ? diffLiveSnapshots(previous, snapshot) : undefined;
        const payload: DesktopLiveUpdate = delta ?? { kind: "full", snapshot };
        try {
          webContents.send("desktop:dream-updated", payload);
          // Advance the diff baseline only after a successful send; a failed send keeps the
          // older baseline so the next push's delta covers the missed range.
          lastLivePushByWebContents.set(webContents, snapshot);
        } catch {
          // The renderer may die between the isCrashed() check above and the send; the next
          // emit retries against the unchanged baseline, and a reloaded renderer resets the
          // baseline via did-finish-load.
        }
      }
    });

    unsubscribeDesktopAutomationsUpdates = desktopHostService.subscribeDesktopAutomationsUpdates(
      (snapshot) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send("desktop:automations-updated", snapshot);
          }
        }
      },
    );

    unsubscribeDesktopTasksUpdates = desktopHostService.subscribeDesktopTasksUpdates((items) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send("desktop:tasks-updated", items);
        }
      }
    });

    unsubscribeDesktopSessionListUpdates = desktopHostService.subscribeDesktopSessionListUpdates(
      () => {
        refreshWindowsJumpList();
        refreshStatusTray();
        refreshMacOSDockMenu();
      },
    );

    unsubscribeDesktopWorkspaceToolTabsUpdates =
      desktopHostService.subscribeDesktopWorkspaceToolTabsUpdates((windowId, snapshot) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (
            !window.isDestroyed() &&
            workspaceWindowIdForWebContents(window.webContents) === windowId
          ) {
            window.webContents.send("desktop:workspace-tool-tabs-updated", snapshot);
          }
        }
      });

    unsubscribeDesktopExtensionTabEvents = desktopHostService.subscribeDesktopExtensionTabEvents(
      (event) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (
            !window.isDestroyed() &&
            workspaceWindowIdForWebContents(window.webContents) === event.windowId
          ) {
            window.webContents.send("desktop:extension-tab-event", event);
          }
        }
      },
    );

    unsubscribeDesktopExtensionWebViewEvents =
      desktopHostService.subscribeDesktopExtensionWebViewEvents((event) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (
            !window.isDestroyed() &&
            workspaceWindowIdForWebContents(window.webContents) === event.windowId
          ) {
            window.webContents.send("desktop:extension-web-view-event", event);
          }
        }
      });

    const trustedIpc = createTrustedIpcRegistrar(ipcMain, {
      ...(DEV_SERVER_URL ? { devServerUrl: DEV_SERVER_URL } : {}),
      rendererDistDir: rendererDistPath(),
      isMainWindowWebContents: (sender) =>
        BrowserWindow.fromWebContents(sender as Electron.WebContents) !== null,
    });

    trustedIpc.handle("desktop:extension-web-view", (event, request) =>
      extensionWebViewManager.handleRenderer(
        event.sender,
        request as Parameters<typeof extensionWebViewManager.handleRenderer>[1],
        workspaceWindowIdForWebContents(event.sender),
      ),
    );

    trustedIpc.handle(
      "desktop:invoke",
      (
        event,
        command: Parameters<DesktopHostServiceModule["invokeDesktopHostCommand"]>[0],
        payload?: unknown,
      ) => {
        if (
          command === "getWorkspaceToolTabs" ||
          command === "syncWorkspaceToolTabs" ||
          command === "invokeExtensionTabRequest" ||
          command === "invokeExtensionViewRequest" ||
          command === "openExtensionLink" ||
          command === "setExtensionTabChrome"
        ) {
          return invokeMainDesktopHostCommand(command, {
            ...(payload as Record<string, unknown> | undefined),
            windowId: workspaceWindowIdForWebContents(event.sender),
          });
        }
        return invokeMainDesktopHostCommand(command, payload);
      },
    );

    trustedIpc.handle("desktop:remote-control", (_event, method: string, params: unknown) =>
      callDesktopRemoteControl(spiritDataDir(), method, {
        ...(params as Record<string, unknown>),
        ownerClientId: `desktop-${process.pid}`,
      }),
    );

    trustedIpc.handle("desktop:export-session", async () => {
      const result = (await invokeMainDesktopHostCommand("exportSession")) as {
        snapshot: DesktopSnapshot;
        path: string;
      };
      const openError = await shell.openPath(result.path);
      if (openError) {
        throw new Error(i18nHost.t("app.exportSessionOpenFailed", { error: openError }));
      }
      return result.snapshot;
    });

    trustedIpc.handle("desktop:pick-workspace-directory", async (event) => {
      const targetWindow = BrowserWindow.fromWebContents(event.sender);
      const result = targetWindow
        ? await dialog.showOpenDialog(targetWindow, {
            properties: ["openDirectory"],
          })
        : await dialog.showOpenDialog({
            properties: ["openDirectory"],
          });
      if (result.canceled) {
        return null;
      }
      return result.filePaths[0] ?? null;
    });

    trustedIpc.handle("desktop:pick-local-file", async (event) => {
      const targetWindow = BrowserWindow.fromWebContents(event.sender);
      const options = {
        properties: ["openFile", "multiSelections"] as ("openFile" | "multiSelections")[],
        buttonLabel: i18nHost.t("composer.attach"),
      };
      const result = targetWindow
        ? await dialog.showOpenDialog(targetWindow, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled) {
        return null;
      }
      return result.filePaths;
    });

    trustedIpc.handle(
      "desktop:ingest-browser-element-screenshot",
      async (_event: IpcMainInvokeEvent, payload: { base64: string }) => {
        const base64 = typeof payload?.base64 === "string" ? payload.base64 : "";
        if (!base64) return null;
        const dir = path.join(spiritDataDir(), "clipboard-paste");
        await mkdir(dir, { recursive: true });
        const filePath = path.join(dir, `element-${Date.now()}.png`);
        await writeFile(filePath, Buffer.from(base64, "base64"));
        return filePath;
      },
    );

    trustedIpc.handle("desktop:ingest-clipboard-image", async () => {
      const image = clipboard.readImage();
      if (image.isEmpty()) {
        return null;
      }

      const dir = path.join(spiritDataDir(), "clipboard-paste");
      await mkdir(dir, { recursive: true });
      const filePath = path.join(dir, `paste-${Date.now()}.png`);
      await writeFile(filePath, image.toPNG());
      return filePath;
    });

    trustedIpc.handle("desktop:list-system-fonts", () => listSystemFonts());

    trustedIpc.handle(
      "desktop:read-local-image-preview",
      async (_event, payload: { filePath?: string }) => {
        const filePath = typeof payload?.filePath === "string" ? payload.filePath.trim() : "";
        if (!filePath) {
          return null;
        }

        return readImagePreviewDataUrlFromPath(filePath);
      },
    );

    trustedIpc.handle(
      "desktop:read-managed-image-preview",
      async (_event, payload: { reference?: string }) => {
        const reference = typeof payload?.reference === "string" ? payload.reference.trim() : "";
        if (!reference) {
          return null;
        }

        const filePath = await resolveManagedGeneratedAssetPath(reference);
        if (!filePath) {
          return null;
        }

        return readImagePreviewDataUrlFromPath(filePath);
      },
    );

    trustedIpc.handle(
      "desktop:read-managed-video-preview",
      async (_event, payload: { reference?: string }) => {
        const reference = typeof payload?.reference === "string" ? payload.reference.trim() : "";
        if (!reference) {
          return null;
        }

        const filePath = await resolveManagedGeneratedAssetPath(reference);
        if (!filePath) {
          return null;
        }

        return managedGeneratedVideoRefFromPath(filePath);
      },
    );

    trustedIpc.handle(
      "desktop:read-local-video-preview",
      async (_event, payload: { filePath?: string }) => {
        const filePath = typeof payload?.filePath === "string" ? payload.filePath.trim() : "";
        if (!filePath) {
          return null;
        }

        return readLocalVideoPreviewUrlFromPath(filePath);
      },
    );

    trustedIpc.handle(
      "desktop:save-local-image-as",
      async (event, payload: { filePath?: string }) => {
        const sourcePath = typeof payload?.filePath === "string" ? payload.filePath.trim() : "";
        if (!sourcePath) {
          return false;
        }

        const extension = path.extname(sourcePath).toLowerCase();
        const mimeType = imagePreviewMimeType(extension);
        if (!mimeType) {
          throw new Error(i18nHost.t("app.saveImageAsUnsupportedFormat"));
        }

        const sourceStat = await stat(sourcePath);
        if (!sourceStat.isFile()) {
          throw new Error(i18nHost.t("app.saveImageAsFileMissing"));
        }

        const targetWindow = BrowserWindow.fromWebContents(event.sender);
        const saveResult = targetWindow
          ? await dialog.showSaveDialog(
              targetWindow,
              buildSaveImageDialogOptions(sourcePath, extension),
            )
          : await dialog.showSaveDialog(buildSaveImageDialogOptions(sourcePath, extension));

        if (saveResult.canceled || !saveResult.filePath) {
          return false;
        }

        if (path.resolve(saveResult.filePath) === path.resolve(sourcePath)) {
          return true;
        }

        await copyFile(sourcePath, saveResult.filePath);
        return true;
      },
    );

    trustedIpc.handle(
      "desktop:application-menu-popup",
      (event, payload: { section: ApplicationMenuSection; clientX: number; clientY: number }) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) {
          return;
        }

        popupApplicationMenuSection(win, payload.section, payload.clientX, payload.clientY);
      },
    );

    trustedIpc.handle("desktop:execute-window-action", (event, action: string) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      switch (action) {
        case "quit":
          app.quit();
          break;
        case "minimize":
          (win ?? BrowserWindow.getFocusedWindow())?.minimize();
          break;
        case "maximize": {
          const w = win ?? BrowserWindow.getFocusedWindow();
          if (w) {
            if (w.isMaximized()) {
              w.unmaximize();
            } else {
              w.maximize();
            }
          }
          break;
        }
        case "close":
          (win ?? BrowserWindow.getFocusedWindow())?.close();
          break;
        case "toggleFullscreen": {
          const w = win ?? BrowserWindow.getFocusedWindow();
          if (w && !w.isDestroyed()) {
            toggleBrowserWindowFullScreen(w.webContents);
          }
          break;
        }
        case "toggleDevTools":
          event.sender.toggleDevTools();
          break;
        case "reload":
          event.sender.reload();
          break;
        case "forceReload":
          event.sender.reloadIgnoringCache();
          break;
        case "showAbout":
          void dialog.showMessageBox(win ?? BrowserWindow.getFocusedWindow()!, {
            type: "info",
            title: PRODUCT_DISPLAY_NAME,
            message: PRODUCT_DISPLAY_NAME,
            detail: i18nHost.t("titleBar.versionDetail", { version: app.getVersion() }),
          });
          break;
        default:
          break;
      }
    });

    trustedIpc.on("desktop:launch-splash-ready", (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) {
        return;
      }
      revealMainWindowWhenLaunchSplashReady(window);
    });

    trustedIpc.on(
      "desktop:read-translucency",
      (event) => {
        event.returnValue = readTranslucencyFromDisk();
      },
      { returnValue: "off" },
    );

    trustedIpc.on(
      "desktop:read-onboarding-completed",
      (event) => {
        event.returnValue = readOnboardingCompletedFromDisk();
      },
      { returnValue: false },
    );

    // Tracked value of the OS-level dark preference. While themeSource is overridden to
    // light/dark, shouldUseDarkColors / prefers-color-scheme on both the main and renderer
    // sides follow the override instead of the OS, so the true value cannot be read; take
    // the initial value here before any override happens (themeSource still 'system'), then
    // only update it from the `updated` event while not overridden. OS changes during an
    // override are not guaranteed to fire `updated`; that case is covered by the correction
    // report sent back after desktop:sync-window-frame switches back to system (the only
    // line of defense).
    let osPrefersDark = nativeTheme.shouldUseDarkColors;
    nativeTheme.on("updated", () => {
      if (nativeTheme.themeSource === "system") {
        osPrefersDark = nativeTheme.shouldUseDarkColors;
      }
    });

    trustedIpc.on(
      "desktop:read-os-prefers-dark",
      (event) => {
        event.returnValue = osPrefersDark;
      },
      { returnValue: false },
    );

    trustedIpc.on(
      "desktop:flush-renderer-storage",
      (event) => {
        event.sender.session.flushStorageData();
        event.returnValue = true;
      },
      { returnValue: false },
    );

    trustedIpc.handle("desktop:get-window-fullscreen", (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      return window?.isFullScreen() ?? false;
    });

    trustedIpc.handle(
      "desktop:sync-window-frame",
      (
        event,
        request: {
          dark: boolean;
          nativeTheme: "system" | "light" | "dark";
          translucency?: boolean;
        },
      ) => {
        nativeTheme.themeSource = request.nativeTheme;
        // While themeSource is overridden to light/dark, the renderer's prefers-color-scheme
        // follows the override instead of the OS, so the dark value computed by the renderer
        // when switching back to system is stale. Here, after themeSource takes effect, trust
        // the main process and report it back to the renderer for correction.
        const dark =
          request.nativeTheme === "system" ? nativeTheme.shouldUseDarkColors : request.dark;
        if (request.nativeTheme === "system") {
          // osPrefersDark may lag during an override; refresh it on the same frame as the
          // switch back to system so readOsPrefersDark and the IPC report stay consistent.
          osPrefersDark = dark;
        }
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window) {
          console.warn("[spirit-desktop] desktop:sync-window-frame: no BrowserWindow for sender");
          return dark;
        }
        applyNativeWindowBackdrop(window, dark, request.translucency);
        return dark;
      },
    );

    trustedIpc.handle(
      "desktop:sync-traffic-light-position",
      (event, position: { x: number; y: number }) => {
        if (process.platform !== "darwin") {
          return;
        }
        if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) {
          return;
        }
        const window = BrowserWindow.fromWebContents(event.sender);
        const rounded = { x: Math.round(position.x), y: Math.round(position.y) };
        window?.setWindowButtonPosition(rounded);
        writeFile(trafficLightPositionCachePath(), JSON.stringify(rounded)).catch((err) => {
          console.error("[spirit-desktop] persist traffic light position failed", err);
        });
      },
    );

    // The renderer applies the zoom synchronously via webFrame; the main process only persists
    // it so the next launch can set the zoom before the window is revealed.
    trustedIpc.on("desktop:persist-ui-layout-scale", (_event, scale: unknown) => {
      if (typeof scale !== "number" || !Number.isFinite(scale)) {
        return;
      }
      const clamped = clampUiLayoutScaleValue(scale);
      writeFile(uiLayoutScaleCachePath(), JSON.stringify({ scale: clamped })).catch((err) => {
        console.error("[spirit-desktop] persist ui layout scale failed", err);
      });
    });

    // Preload forwards uncaught renderer errors/rejections (with stacks) for the crash page log.
    trustedIpc.on("desktop:renderer-error", (event, report: RendererErrorReport) => {
      if (!report || typeof report !== "object") {
        return;
      }
      recordRendererError({
        kind: report.kind === "unhandledrejection" ? "unhandledrejection" : "error",
        message: String(report.message ?? ""),
        ...(typeof report.stack === "string" ? { stack: report.stack } : {}),
      });
      if (report.fatal === true) {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (window) {
          showRendererCrashPage(window, {
            trigger: "renderer-error",
            reason: "react-render-error",
          });
        }
      }
    });

    trustedIpc.handle("desktop:sync-language", async (_event, lang: string) => {
      try {
        await i18nHost.changeLanguage(lang);
      } catch {
        // ignore i18n errors
      }
      if (process.platform !== "win32") {
        setDesktopApplicationMenu();
      }
      refreshWindowsJumpList();
      refreshStatusTray();
      refreshMacOSDockMenu();
    });

    trustedIpc.handle(
      "desktop:pty-create",
      (
        event,
        request: {
          cwd: string;
          cols: number;
          rows: number;
          file?: unknown;
          args?: unknown;
          env?: unknown;
        },
      ): { ok: true; id: string; shellDisplayName: string } | { ok: false; error: string } => {
        return workspacePtyManager.createSession(event.sender, {
          cwd: request.cwd,
          cols: request.cols,
          rows: request.rows,
          ...(typeof request.file === "string" ? { file: request.file } : {}),
          ...(Array.isArray(request.args)
            ? { args: request.args.filter((arg): arg is string => typeof arg === "string") }
            : {}),
          ...(request.env !== null && typeof request.env === "object"
            ? { env: request.env as Record<string, string> }
            : {}),
        });
      },
    );

    trustedIpc.on("desktop:pty-write", (event, payload: { id: string; data: string }) => {
      workspacePtyManager.write(event.sender, payload.id, payload.data);
    });

    trustedIpc.on(
      "desktop:pty-resize",
      (event, payload: { id: string; cols: number; rows: number }) => {
        workspacePtyManager.resize(event.sender, payload.id, payload.cols, payload.rows);
      },
    );

    trustedIpc.handle("desktop:pty-kill", (event, id: string) => {
      workspacePtyManager.kill(event.sender, id);
    });

    trustedIpc.handle("desktop:open-system-terminal", (_event, cwd: string) => {
      openSystemTerminalInDirectory(cwd);
    });

    trustedIpc.handle("desktop:open-url", async (event, payload: { url?: string }) => {
      const url = typeof payload?.url === "string" ? payload.url.trim() : "";
      if (!url || !isHttpUrl(url)) {
        throw new Error("Invalid URL");
      }
      if (event.sender.isDestroyed()) {
        return;
      }
      event.sender.send("desktop:open-url", { url });
    });

    trustedIpc.handle(
      "desktop:open-email-composer",
      async (_event, payload: { email?: string }) => {
        const email = typeof payload?.email === "string" ? payload.email : "";
        await shell.openExternal(emailComposerUrl(email));
      },
    );

    trustedIpc.on("desktop:sync-edit-command-state", (_event, payload: unknown) => {
      rememberEditCommandState(payload);
    });

    // The composer paste pipeline (image attachments, rich segments) only runs on a real
    // ClipboardEvent, so the Edit-menu paste routes back through Chromium's native paste.
    trustedIpc.on("desktop:paste-into-focused-content", (event) => {
      event.sender.paste();
    });

    await startDesktopRemoteControlSync();
    await createMainWindow();
    refreshWindowsJumpList();
    const openSessionFromQuickMenu = async (sessionId: string) => {
      await focusOrCreateSpiritDesktopWindows();
      await handleSpiritOpenSessionFromProtocol(sessionId);
    };
    const listSessionsForQuickMenu = () =>
      desktopHostService.invokeDesktopHostCommand("listSessions");
    bindStatusTrayDeps({
      listSessions: listSessionsForQuickMenu,
      focusOrCreateMainWindow: focusOrCreateSpiritDesktopWindows,
      openSession: openSessionFromQuickMenu,
      newSession: async () => {
        await focusOrCreateSpiritDesktopWindows();
        handleSpiritNewSessionRequest();
      },
      openSettings: async () => {
        await focusOrCreateSpiritDesktopWindows();
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send("desktop:open-settings");
          }
        }
      },
    });
    bindMacOSDockMenuDeps({
      listSessions: listSessionsForQuickMenu,
      openSession: openSessionFromQuickMenu,
    });
    try {
      const config = await loadConfig();
      const preference =
        typeof config.uiLocale === "string" && config.uiLocale.trim()
          ? config.uiLocale.trim()
          : undefined;
      await i18nHost.changeLanguage(
        resolveUiLocalePreference(preference, [
          ...app.getPreferredSystemLanguages(),
          app.getLocale(),
        ]),
      );
    } catch {
      // ignore locale bootstrap errors
    }
    void syncStatusTray();
    void syncMacOSDockMenu();

    app.on("activate", async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        await createMainWindow();
      }
    });
  });
}

app.on("before-quit", (event) => {
  if (!gotSpiritSingleInstanceLock) {
    return;
  }
  if (statusTrayRefreshTimer !== undefined) {
    clearTimeout(statusTrayRefreshTimer);
    statusTrayRefreshTimer = undefined;
  }
  if (macOSDockMenuRefreshTimer !== undefined) {
    clearTimeout(macOSDockMenuRefreshTimer);
    macOSDockMenuRefreshTimer = undefined;
  }
  disposeStatusTray();
  disposeMacOSDockMenu();
  unsubscribeDesktopDreamUpdates?.();
  unsubscribeDesktopDreamUpdates = undefined;
  unsubscribeDesktopAutomationsUpdates?.();
  unsubscribeDesktopAutomationsUpdates = undefined;
  unsubscribeDesktopSessionListUpdates?.();
  unsubscribeDesktopSessionListUpdates = undefined;
  unsubscribeDesktopTasksUpdates?.();
  unsubscribeDesktopTasksUpdates = undefined;
  unsubscribeDesktopWorkspaceToolTabsUpdates?.();
  unsubscribeDesktopWorkspaceToolTabsUpdates = undefined;
  unsubscribeDesktopExtensionTabEvents?.();
  unsubscribeDesktopExtensionTabEvents = undefined;
  unsubscribeDesktopExtensionWebViewEvents?.();
  unsubscribeDesktopExtensionWebViewEvents = undefined;
  unsubscribeDesktopRemoteControl?.();
  unsubscribeDesktopRemoteControl = undefined;
  if (
    !desktopHostServiceModule ||
    (quittingAfterDesktopWebHostStop && desktopHostShutdownComplete)
  ) {
    return;
  }

  event.preventDefault();
  quittingAfterDesktopWebHostStop = true;
  const hostService = desktopHostServiceModule;
  desktopHostShutdownPromise ??= hostService.shutdownDesktopHostService().finally(() => {
    desktopHostShutdownComplete = true;
  });
  void Promise.resolve(desktopHostShutdownPromise).finally(() => {
    app.quit();
  });
});

function imagePreviewMimeType(extension: string): string | undefined {
  switch (extension) {
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".ico":
      return "image/x-icon";
    default:
      return undefined;
  }
}

function videoPreviewMimeType(extension: string): string | null {
  switch (extension) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mpeg":
    case ".mpg":
      return "video/mpeg";
    default:
      return null;
  }
}

async function readLocalVideoPreviewUrlFromPath(filePath: string): Promise<string | null> {
  const extension = path.extname(filePath).toLowerCase();
  if (!videoPreviewMimeType(extension)) {
    return null;
  }

  try {
    const managedRoot = path.join(spiritDataDir(), MANAGED_GENERATED_VIDEOS_DIR);
    const [rootStats, candidateStats] = await Promise.all([lstat(managedRoot), lstat(filePath)]);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      return null;
    }
    if (!candidateStats.isFile() || candidateStats.isSymbolicLink()) {
      return null;
    }

    const [canonicalRoot, canonicalPath] = await Promise.all([
      realpath(managedRoot),
      realpath(filePath),
    ]);
    if (!pathIsWithinRoot(canonicalPath, canonicalRoot)) {
      return null;
    }

    return managedGeneratedVideoRefFromPath(canonicalPath);
  } catch {
    return null;
  }
}

function managedGeneratedVideoRefFromPath(filePath: string): string | null {
  const extension = path.extname(filePath).toLowerCase();
  if (!videoPreviewMimeType(extension)) {
    return null;
  }

  const assetId = path.basename(filePath);
  if (!assetId || assetId === "." || assetId === "..") {
    return null;
  }

  return `${MANAGED_ASSET_PROTOCOL}//${MANAGED_ASSET_HOST}/video/${encodeURIComponent(assetId)}`;
}

async function readImagePreviewDataUrlFromPath(filePath: string): Promise<string | null> {
  try {
    const metadata = await stat(filePath);
    if (!metadata.isFile() || metadata.size > LOCAL_IMAGE_PREVIEW_MAX_BYTES) {
      return null;
    }

    const bytes = await readFile(filePath);
    const detected = detectPreviewableImageFile(filePath, bytes);
    if (!detected) {
      return null;
    }
    return `data:${detected.mimeType};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

async function resolveManagedGeneratedAssetPath(reference: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(reference);
  } catch {
    return null;
  }

  if (url.protocol !== MANAGED_ASSET_PROTOCOL || url.hostname !== MANAGED_ASSET_HOST) {
    return null;
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    return null;
  }

  const segments = url.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
  if (segments.length !== 2) {
    return null;
  }

  const kind = segments[0]?.toLowerCase();
  if (kind !== "image" && kind !== "video") {
    return null;
  }

  let assetId: string;
  try {
    assetId = decodeURIComponent(segments[1] ?? "").trim();
  } catch {
    return null;
  }
  if (!assetId || assetId !== path.basename(assetId) || assetId === "." || assetId === "..") {
    return null;
  }

  const managedDir = kind === "image" ? MANAGED_GENERATED_IMAGES_DIR : MANAGED_GENERATED_VIDEOS_DIR;
  const managedRoot = path.join(spiritDataDir(), managedDir);
  const candidatePath = path.join(managedRoot, assetId);

  try {
    const [rootStats, candidateStats] = await Promise.all([
      lstat(managedRoot),
      lstat(candidatePath),
    ]);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      return null;
    }
    if (!candidateStats.isFile() || candidateStats.isSymbolicLink()) {
      return null;
    }

    const [canonicalRoot, canonicalPath] = await Promise.all([
      realpath(managedRoot),
      realpath(candidatePath),
    ]);
    if (!pathIsWithinRoot(canonicalPath, canonicalRoot)) {
      return null;
    }

    return canonicalPath;
  } catch {
    return null;
  }
}

function pathIsWithinRoot(candidatePath: string, rootPath: string): boolean {
  const relative = path.relative(rootPath, candidatePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function buildSaveImageDialogOptions(
  sourcePath: string,
  extension: string,
): Electron.SaveDialogOptions {
  const normalizedExtension = extension.startsWith(".") ? extension.slice(1) : extension;
  return {
    defaultPath: path.basename(sourcePath),
    filters: [
      {
        name: "Image",
        extensions: normalizedExtension ? [normalizedExtension] : ["png"],
      },
      {
        name: "All Files",
        extensions: ["*"],
      },
    ],
  };
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
