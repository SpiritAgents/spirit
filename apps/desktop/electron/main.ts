import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BrowserWindow, app, dialog, shell } from "electron";

import type { HostCommandName } from "@spiritagent/api/commands";
import type { DesktopNotificationTarget } from "@spiritagent/api/desktop-bridge";
import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";
import { webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import { resolveDesktopWebHostFromEnv } from "@spiritagent/http/http-host";
import i18nHost from "@spiritagent/i18n/host";
import { resolveUiLocalePreference } from "@spiritagent/i18n/ui-locale";
import { MCP_APP_DESKTOP_SANDBOX_URL } from "@spiritagent/mcp";
import { product } from "@spiritagent/product";
import {
  callDesktopRemoteControl,
  subscribeDesktopRemoteControl,
} from "@spiritagent/sessions/host/remote-control-client";
import {
  loadConfig,
  resolveConfiguredSpiritDataDir,
  setSpiritDataDirOverride,
  spiritDataDir,
  type DesktopConfigFile,
  type DesktopWebHostConfigFile,
} from "@spiritagent/sessions/host/storage";
import { setDesktopWebHostRuntimeStatus } from "@spiritagent/sessions/host/web-host-state";
import { setWorkspaceSystemOperations } from "@spiritagent/workspace/platform";

import type { DesktopNotificationContext } from "../src/lib/desktop-notification-types.js";
import { parseWindowsLaunchArgv } from "../src/lib/windows-launch-argv.js";
import { setDesktopApplicationMenu } from "./application-menu.js";
import { installMainStderrCapture } from "./crash-report.js";
import { refreshDesktopAttention, setDesktopAttentionPending } from "./desktop-attention.js";
import { createDesktopConfigFlagsReader, type DesktopConfigFlags } from "./desktop-config-flags.js";
import { createDesktopWebHostSyncController } from "./desktop-web-host-sync.js";
import {
  registerWindowsToastActivationHandler,
  setApprovalNotificationHandler,
  setNotificationOpenHandler,
  setNotificationReplyHandler,
  showDesktopNotification,
  type DesktopNotificationReplyPayload,
} from "./desktop-notifications.js";
import {
  installDesktopProtocolHandler,
  installMcpAppSandboxProtocolHandler,
  registerDesktopPrivilegedSchemes,
} from "./desktop-protocol.js";
import { assertExtensionExternalUrl } from "./extension-external-url.js";
import { ExtensionWebViewManager } from "./extension-web-view.js";
import { createMainRuntimeState, type DesktopHostServiceModule } from "./main-runtime-state.js";
import {
  createMainWindow,
  focusSpiritDesktopWindows,
  resolveWindowsJumpListIconPath,
  workspaceWindowIdForWebContents,
} from "./main-window.js";
import { pruneClipboardPasteDir } from "./media-preview-assets.js";
import { preview, publishPreviewStatus, resumePreviewThreads } from "./preview.js";
import { configureElectronProductStorage } from "./product-storage.js";
import {
  broadcastDesktopBootstrapFlagsUpdate,
  registerDesktopIpcHandlers,
  registerHostEventSubscriptions,
} from "./register-ipc-handlers.js";
import { resolveRendererDistPath } from "./renderer-dist.js";
import {
  bindSpiritProtocolActionHandlers,
  handleSpiritNewSessionRequest,
  handleSpiritProtocolAction,
  handleSpiritProtocolUrl,
  hasPendingSpiritProtocolAction,
} from "./spirit-protocol-actions.js";
import { bindStatusTrayDeps, disposeStatusTray, syncStatusTray } from "./status-tray.js";
import {
  bindMacOSDockMenuDeps,
  disposeMacOSDockMenu,
  syncMacOSDockMenu,
} from "./sync-macos-dock-menu.js";
import { syncWindowsJumpList } from "./sync-windows-jump-list.js";
import { getAppAwayFromUser, registerScreenLockPresence } from "./window-presence.js";
import { stopWorkbenchChild } from "./workbench-child.js";
import { WorkspacePtyManager } from "./workspace-pty.js";

setWorkspaceSystemOperations({
  trashItem: (targetPath) => shell.trashItem(targetPath),
  openPath: (targetPath) => shell.openPath(targetPath),
  showItemInFolder: (targetPath) => shell.showItemInFolder(targetPath),
});

registerDesktopPrivilegedSchemes();
configureElectronProductStorage(app, preview?.local ? undefined : preview);

const gotSpiritSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSpiritSingleInstanceLock) {
  app.quit();
} else {
  if (preview) {
    publishPreviewStatus();
    process.on("SIGTERM", () => app.quit());
  }
  const configuredDataDir = resolveConfiguredSpiritDataDir();
  setSpiritDataDirOverride(configuredDataDir);

  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleSpiritProtocolUrl(url);
  });

  app.on("second-instance", (_event, argv) => {
    if ((preview && !preview.local) || argv.some((arg) => arg.startsWith("--spirit-preview=")))
      return;
    if (!handleWindowsLaunchArgv(argv)) {
      if (primaryBootstrapReady) {
        void focusOrCreateSpiritDesktopWindows();
      } else {
        focusSpiritDesktopWindows();
      }
    }
  });
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

installMainStderrCapture();

const runtimeState = createMainRuntimeState();
const configFlags = createDesktopConfigFlagsReader(spiritDataDir);
const workspacePtyManager = new WorkspacePtyManager();
const extensionWebViewManager = new ExtensionWebViewManager({
  resolveOwner: async (request) =>
    (await ensureDesktopHostServiceReady()).resolveDesktopExtensionWebViewOwner(request),
  publish: (event) => {
    const loaded = runtimeState.getLoadedDesktopHostService();
    if (loaded) {
      loaded.publishDesktopExtensionWebViewEvent(event);
      return;
    }
    void ensureDesktopHostServiceReady()
      .then((service) => {
        service.publishDesktopExtensionWebViewEvent(event);
      })
      .catch((error: unknown) => {
        console.error("[spirit-desktop] failed to publish extension web view event", error);
      });
  },
  downloadsDir: (viewId) => path.join(webViewDownloadsRoot(spiritDataDir()), viewId),
});

const QUICK_MENU_REFRESH_COALESCE_MS = 1_000;
const QUICK_MENU_SESSIONS_BURST_CACHE_MS = 250;

const EXTENSION_MUTATING_HOST_COMMANDS = new Set<HostCommandName>([
  "importExtension",
  "installBuiltInExtension",
  "installMarketplaceExtension",
  "updateExtension",
  "deleteExtension",
  "setExtensionEnabled",
]);

function rendererDistPath(): string {
  return resolveRendererDistPath(__dirname);
}

let primaryBootstrapReady = false;
let isShuttingDown = false;
let pendingMainWindow: Promise<BrowserWindow> | undefined;
let hostServiceReadyPromise: Promise<DesktopHostServiceModule> | undefined;
let invalidateExtensionUiCache: ((extensionId?: string) => void) | undefined;
let cachedTrayIconEnabled = true;
let inFlightQuickMenuSessions: Promise<SessionListItem[]> | undefined;
let cachedQuickMenuSessions:
  | { sessions: SessionListItem[]; fetchedAt: number; expiry: NodeJS.Timeout }
  | undefined;
let inFlightWebHostSync: { config: DesktopWebHostConfigFile; promise: Promise<void> } | undefined;

function ensureDesktopHostServiceReady(): Promise<DesktopHostServiceModule> {
  hostServiceReadyPromise ??= runtimeState
    .loadDesktopHostService()
    .then((desktopHostService) => {
      if (isShuttingDown) {
        void desktopHostService.shutdownDesktopHostService().catch(() => undefined);
        return desktopHostService;
      }
      if (preview && !preview.local) {
        desktopHostService.setDesktopServerEntry(
          path.resolve(__dirname, "../../scripts/preview-server.mjs"),
        );
      }
      desktopHostService.setDesktopExtensionHostAdapter(desktopExtensionHostAdapter);
      desktopHostService.setDesktopMcpAppSandboxUrlProvider(() => MCP_APP_DESKTOP_SANDBOX_URL);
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
      registerHostEventSubscriptions({
        desktopHostService,
        runtimeState,
        onSessionListUpdated: () => {
          refreshQuickMenus();
        },
      });
      return desktopHostService;
    })
    .catch((error: unknown) => {
      hostServiceReadyPromise = undefined;
      throw error;
    });
  return hostServiceReadyPromise;
}

function openMainWindow(initialConfigFlags?: DesktopConfigFlags): Promise<BrowserWindow> {
  if (pendingMainWindow) {
    return pendingMainWindow;
  }
  const promise = createMainWindow({
    electronDir: __dirname,
    devServerUrl: DEV_SERVER_URL,
    rendererDistDir: rendererDistPath,
    configFlags,
    ...(initialConfigFlags ? { initialConfigFlags } : {}),
    runtimeState,
    workspacePtyManager,
    extensionWebViewManager,
  }).finally(() => {
    if (pendingMainWindow === promise) {
      pendingMainWindow = undefined;
    }
  });
  pendingMainWindow = promise;
  return promise;
}

async function focusOrCreateSpiritDesktopWindows(): Promise<void> {
  const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
  if (windows.length === 0) {
    await openMainWindow();
    return;
  }
  focusSpiritDesktopWindows();
}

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
  pages: {
    emit() {
      throw new Error("Extension identity is not bound to the page API.");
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
      const tabs = await runtimeState
        .requireDesktopHostService()
        .listDesktopExtensionTabs(extensionId, liveWindowIds());
      return tabs.find((tab) => tab.instanceId === instanceId)?.windowId ?? resolveWindowId();
    };
    return {
      boundExtensionId: extensionId,
      notifications: {
        show: (notification) =>
          runtimeState
            .requireDesktopHostService()
            .showExtensionNotification(extensionId, notification),
      },
      showMessageBox: (request) => desktopExtensionHostAdapter.showMessageBox(request),
      openExternal: (url) => desktopExtensionHostAdapter.openExternal(url),
      ui: {
        async open(viewId, params) {
          const service = runtimeState.requireDesktopHostService();
          const view = await service.resolveDesktopExtensionUiAsset({
            kind: "view",
            extensionId,
            id: viewId,
          });
          if (!view) {
            throw new Error(`Unknown extension view: ${extensionId}/${viewId}`);
          }
          return service.openDesktopHostExtensionUiSession({ extensionId, viewId, params });
        },
      },
      pages: {
        emit: (event, params) =>
          runtimeState
            .requireDesktopHostService()
            .emitDesktopExtensionPageEvent(extensionId, event, params),
      },
      tabs: {
        list: () =>
          runtimeState
            .requireDesktopHostService()
            .listDesktopExtensionTabs(extensionId, liveWindowIds()),
        open: (request) =>
          runtimeState.requireDesktopHostService().openDesktopExtensionTab({
            ...request,
            extensionId,
            windowId: resolveWindowId(request.windowId),
          }),
        focus: async (instanceId) =>
          runtimeState.requireDesktopHostService().focusDesktopExtensionTab({
            extensionId,
            windowId: await windowOfTab(instanceId),
            instanceId,
          }),
        close: async (instanceId) =>
          runtimeState.requireDesktopHostService().closeDesktopExtensionTab({
            extensionId,
            windowId: await windowOfTab(instanceId),
            instanceId,
          }),
        update: async (instanceId, patch) =>
          runtimeState.requireDesktopHostService().updateDesktopExtensionTab({
            extensionId,
            windowId: await windowOfTab(instanceId),
            instanceId,
            patch,
          }),
        emit: (instanceId, event, params) => {
          const send = (target: string) =>
            runtimeState.requireDesktopHostService().emitDesktopExtensionTabEvent({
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

function resolveEffectiveDesktopWebHostConfig(
  config: DesktopWebHostConfigFile,
): DesktopWebHostConfigFile {
  if (preview && !preview.local) return { ...config, enabled: false };
  if (shouldStartDesktopWebHostFromEnv()) {
    const { host, port } = resolveDesktopWebHostFromEnv();
    return { ...config, enabled: true, host, port };
  }
  return config;
}

async function syncInitialDesktopWebHost(initialConfig?: DesktopConfigFile): Promise<void> {
  const config = initialConfig ?? (await loadConfig());
  await syncDesktopWebHostWithConfig(resolveEffectiveDesktopWebHostConfig(config.webHost));
}

async function startDesktopRemoteControlSync(initialConfig?: DesktopConfigFile): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  await syncInitialDesktopWebHost(initialConfig);
  if (isShuttingDown) {
    return;
  }
  const refreshRemoteConfig = () => {
    void (async () => {
      const config = await loadConfig();
      cachedTrayIconEnabled = config.trayIcon !== false;
      const flags = configFlags.seedFromConfig(config);
      broadcastDesktopBootstrapFlagsUpdate(flags);
      await syncDesktopWebHostWithConfig(resolveEffectiveDesktopWebHostConfig(config.webHost));
      const service = await ensureDesktopHostServiceReady();
      await service.refreshDesktopRemoteControlConfig();
    })().catch((error: unknown) => {
      console.error("[spirit-desktop] remote control config refresh failed", error);
    });
  };
  const unsubscribe = await subscribeDesktopRemoteControl(spiritDataDir(), {
    onUpdated: refreshRemoteConfig,
    onConfirmationRequested: refreshRemoteConfig,
  });
  if (isShuttingDown) {
    unsubscribe();
    return;
  }
  runtimeState.registerSubscription(unsubscribe);
}

function registerDefaultSpiritProtocolClient(): void {
  try {
    if (process.defaultApp) {
      const entryArg = process.argv[1];
      if (entryArg) {
        app.setAsDefaultProtocolClient(product.urlProtocol, process.execPath, [
          path.resolve(entryArg),
        ]);
      }
      return;
    }
    app.setAsDefaultProtocolClient(product.urlProtocol);
  } catch (error) {
    console.warn("[spirit-desktop] failed to register default protocol client", error);
  }
}

function handleWindowsLaunchArgv(argv: readonly string[]): boolean {
  const parsed = parseWindowsLaunchArgv(argv);
  if (!parsed) {
    return false;
  }
  void handleSpiritProtocolAction(parsed);
  return true;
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

function listSessionsForQuickMenus(options?: {
  bypassCache?: boolean;
}): Promise<SessionListItem[]> {
  if (
    !options?.bypassCache &&
    cachedQuickMenuSessions &&
    Date.now() - cachedQuickMenuSessions.fetchedAt < QUICK_MENU_SESSIONS_BURST_CACHE_MS
  ) {
    return Promise.resolve(cachedQuickMenuSessions.sessions);
  }
  if (!inFlightQuickMenuSessions) {
    inFlightQuickMenuSessions = ensureDesktopHostServiceReady()
      .then((service) => service.invokeDesktopHostCommand("listSessions"))
      .then((listed) => {
        const sessions = Array.isArray(listed) ? (listed as SessionListItem[]) : [];
        // Release the full list even if no menu requests it again after this burst.
        clearTimeout(cachedQuickMenuSessions?.expiry);
        cachedQuickMenuSessions = {
          sessions,
          fetchedAt: Date.now(),
          expiry: setTimeout(() => {
            cachedQuickMenuSessions = undefined;
          }, QUICK_MENU_SESSIONS_BURST_CACHE_MS).unref(),
        };
        return sessions;
      })
      .finally(() => {
        inFlightQuickMenuSessions = undefined;
      });
  }
  return inFlightQuickMenuSessions;
}

async function syncAllQuickMenusNow(options?: { bypassCache?: boolean }): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  const needsWindowsJumpList = process.platform === "win32";
  const needsStatusTray =
    (process.platform === "darwin" || process.platform === "win32") && cachedTrayIconEnabled;
  const needsMacOSDockMenu = process.platform === "darwin";

  if (!needsWindowsJumpList && !needsStatusTray && !needsMacOSDockMenu) {
    if (process.platform === "darwin" || process.platform === "win32") {
      await syncStatusTray();
    }
    return;
  }

  let sessions: SessionListItem[] = [];
  try {
    sessions = await listSessionsForQuickMenus({ bypassCache: options?.bypassCache });
  } catch (error) {
    console.warn("[spirit-desktop] quick menu listSessions failed:", error);
  }
  if (isShuttingDown) {
    return;
  }

  const tasks: Promise<unknown>[] = [];
  if (needsWindowsJumpList) {
    tasks.push(
      syncWindowsJumpList(
        () => Promise.resolve(sessions),
        resolveWindowsJumpListIconPath(__dirname),
      ),
    );
  }
  if (process.platform === "darwin" || process.platform === "win32") {
    // Let status-tray read the live `readTrayIconEnabled()` inside its serialized critical section
    // so an in-flight session fetch cannot resurrect a tray disabled concurrently via updateConfig.
    tasks.push(syncStatusTray(undefined, { sessions }));
  }
  if (needsMacOSDockMenu) {
    tasks.push(syncMacOSDockMenu(undefined, { sessions }));
  }
  await Promise.all(tasks);
}

function refreshQuickMenus(): void {
  if (isShuttingDown || (process.platform !== "darwin" && process.platform !== "win32")) {
    return;
  }
  runtimeState.scheduleStatusTrayRefresh(QUICK_MENU_REFRESH_COALESCE_MS, () => {
    void syncAllQuickMenusNow({ bypassCache: true });
  });
}

async function invokeMainDesktopHostCommand(
  command: HostCommandName,
  payload?: unknown,
): Promise<unknown> {
  const desktopHostService = await ensureDesktopHostServiceReady();
  const result = await desktopHostService.invokeDesktopHostCommand(command, payload);
  if (EXTENSION_MUTATING_HOST_COMMANDS.has(command)) {
    invalidateExtensionUiCache?.();
  }
  const isBootstrapSnapshot = command === "bootstrap" && isDesktopSnapshot(result);
  const isUpdateConfigSnapshot = command === "updateConfig" && isDesktopSnapshot(result);
  if (isBootstrapSnapshot || isUpdateConfigSnapshot) {
    const config = await loadConfig();
    cachedTrayIconEnabled = config.trayIcon !== false;
    const nextFlags = configFlags.seedFromConfig(config);
    broadcastDesktopBootstrapFlagsUpdate(nextFlags);
    const effectiveWebHost = resolveEffectiveDesktopWebHostConfig(config.webHost);
    if (isUpdateConfigSnapshot) {
      await syncDesktopWebHostWithConfig(effectiveWebHost);
      // Toggling the tray must take effect immediately; it does not go through trailing-edge coalescing.
      void syncStatusTray();
    } else {
      void syncDesktopWebHostWithConfig(effectiveWebHost).catch((error: unknown) => {
        console.error("[spirit-desktop] bootstrap web host sync failed", error);
      });
    }
  }
  if (preview && isBootstrapSnapshot) {
    publishPreviewStatus(BrowserWindow.getAllWindows()[0]);
    void resumePreviewThreads(invokeMainDesktopHostCommand);
  }
  if (command === "syncLocale" || isBootstrapSnapshot) {
    if (process.platform !== "win32") {
      setDesktopApplicationMenu();
    }
    refreshQuickMenus();
  }
  return result;
}

const desktopWebHostSync = createDesktopWebHostSyncController({
  setRuntimeStatus: setDesktopWebHostRuntimeStatus,
  ensureWorkbenchProcess: ensureDesktopWorkbenchProcess,
  stopWorkbenchProcess: () => stopWorkbenchChild(runtimeState.desktopWorkbenchProcess),
  disableRemoteControl: async () => {
    await callDesktopRemoteControl(spiritDataDir(), "remote.disable");
  },
  onError: (error) => {
    console.error("[spirit-desktop] start desktop web host failed", error);
  },
});

function isSameDesktopWebHostConfig(
  a: DesktopWebHostConfigFile,
  b: DesktopWebHostConfigFile,
): boolean {
  return a.enabled === b.enabled && a.host === b.host && a.port === b.port;
}

async function syncDesktopWebHostWithConfig(config: DesktopWebHostConfigFile): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  if (inFlightWebHostSync && isSameDesktopWebHostConfig(inFlightWebHostSync.config, config)) {
    await inFlightWebHostSync.promise;
    return;
  }
  runtimeState.desktopWebHostConfig = config;
  const promise = desktopWebHostSync.sync(config).finally(() => {
    if (inFlightWebHostSync?.promise === promise) {
      inFlightWebHostSync = undefined;
    }
  });
  inFlightWebHostSync = { config, promise };
  await promise;
}

async function ensureDesktopWorkbenchProcess(
  config: DesktopWebHostConfigFile,
  isSuperseded: () => boolean,
): Promise<void> {
  if (isShuttingDown || isSuperseded()) {
    return;
  }
  const available = await callDesktopRemoteControl<{ hostAvailable?: boolean }>(
    spiritDataDir(),
    "remote.getState",
  );
  if (available.hostAvailable || isShuttingDown || isSuperseded()) return;

  if (!runtimeState.desktopWorkbenchProcess.child) {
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
    runtimeState.desktopWorkbenchProcess.child = child;
    child.once("exit", () => {
      if (runtimeState.desktopWorkbenchProcess.child === child) {
        runtimeState.desktopWorkbenchProcess.child = undefined;
      }
    });
    child.unref();
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (isShuttingDown || isSuperseded()) {
      await stopWorkbenchChild(runtimeState.desktopWorkbenchProcess);
      return;
    }
    const current = await callDesktopRemoteControl<{ hostAvailable?: boolean }>(
      spiritDataDir(),
      "remote.getState",
    );
    if (current.hostAvailable) return;
    if (isShuttingDown || isSuperseded()) {
      await stopWorkbenchChild(runtimeState.desktopWorkbenchProcess);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stopWorkbenchChild(runtimeState.desktopWorkbenchProcess);
  throw new Error("Workbench Host startup timed out.");
}

async function loadInitialConfig(): Promise<DesktopConfigFile | undefined> {
  try {
    return await loadConfig();
  } catch {
    // Fall back to OS preferred languages and default config flags when config.json cannot be read yet.
    return undefined;
  }
}

async function initializeHostLocale(initialConfig?: DesktopConfigFile): Promise<void> {
  const preference =
    typeof initialConfig?.uiLocale === "string" && initialConfig.uiLocale.trim()
      ? initialConfig.uiLocale.trim()
      : undefined;
  try {
    await i18nHost.changeLanguage(
      resolveUiLocalePreference(preference, [
        ...app.getPreferredSystemLanguages(),
        app.getLocale(),
      ]),
    );
  } catch {
    // ignore locale bootstrap errors
  }
}

async function bootstrapPrimaryInstance(): Promise<void> {
  // Overlap dynamic host-service import with initial config & locale load + BrowserWindow creation.
  const hostServiceReady = ensureDesktopHostServiceReady();
  const initialConfig = await loadInitialConfig();
  if (isShuttingDown) {
    return;
  }
  await initializeHostLocale(initialConfig);
  if (isShuttingDown) {
    return;
  }

  let initialConfigFlags: DesktopConfigFlags | undefined;
  if (initialConfig) {
    cachedTrayIconEnabled = initialConfig.trayIcon !== false;
    initialConfigFlags = configFlags.seedFromConfig(initialConfig);
  }

  setApprovalNotificationHandler(handleApprovalNotificationAction);
  setNotificationReplyHandler(handleNotificationReply);
  registerScreenLockPresence();
  registerWindowsToastActivationHandler();
  installMcpAppSandboxProtocolHandler({ devServerUrl: DEV_SERVER_URL });
  const desktopProtocol = installDesktopProtocolHandler({
    resolveExtensionUiAsset: (request) =>
      hostServiceReady.then((service) => service.resolveDesktopExtensionUiAsset(request)),
    resolveExtensionPageRuntimePath: () =>
      path.join(rendererDistPath(), "extension-ui", "page-runtime.js"),
  });
  invalidateExtensionUiCache = desktopProtocol.invalidateExtensionUiCache;
  if (!preview || preview.local) registerDefaultSpiritProtocolClient();
  bindSpiritProtocolActionHandlers({
    focusWindows: focusOrCreateSpiritDesktopWindows,
    openSession: handleSpiritOpenSessionFromProtocol,
  });
  setDesktopApplicationMenu();

  setNotificationOpenHandler(async (context) => {
    await focusOrCreateSpiritDesktopWindows();
    const target: DesktopNotificationTarget | undefined = context.sessionId
      ? { kind: "session", sessionId: context.sessionId }
      : context.page
        ? { kind: "page", ...context.page }
        : undefined;
    if (!target) return;
    // A window may already exist while its preload is still starting. The
    // renderer owns both session activation and the matching navigation entry.
    const window =
      (await pendingMainWindow) ??
      BrowserWindow.getFocusedWindow() ??
      BrowserWindow.getAllWindows()[0];
    if (window && !window.isDestroyed())
      window.webContents.send("desktop:notification-open", target);
  });

  // Register all IPC handlers before creating/loading the main window so early renderer IPC
  // cannot race handler installation.
  registerDesktopIpcHandlers({
    registerLocalVideo: desktopProtocol.registerLocalVideo,
    devServerUrl: DEV_SERVER_URL,
    rendererDistDir: rendererDistPath,
    configFlags,
    runtimeState,
    workspacePtyManager,
    extensionWebViewManager,
    invokeHostCommand: invokeMainDesktopHostCommand,
  });

  // Start window creation immediately without waiting on remote-control / Web Host startup
  // (which can poll up to 15s when webHost.enabled is true).
  const mainWindowPromise = openMainWindow(initialConfigFlags);

  void startDesktopRemoteControlSync(initialConfig).catch((error: unknown) => {
    console.error("[spirit-desktop] start desktop remote control sync failed", error);
  });

  await Promise.all([mainWindowPromise, hostServiceReady]);
  if (isShuttingDown) {
    return;
  }
  primaryBootstrapReady = true;
  if (!hasPendingSpiritProtocolAction()) {
    handleWindowsLaunchArgv(process.argv);
  }

  const openSessionFromQuickMenu = async (sessionId: string) => {
    await focusOrCreateSpiritDesktopWindows();
    await handleSpiritOpenSessionFromProtocol(sessionId);
  };

  bindStatusTrayDeps({
    listSessions: () => listSessionsForQuickMenus(),
    readTrayIconEnabled: () => cachedTrayIconEnabled,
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
    listSessions: () => listSessionsForQuickMenus(),
    openSession: openSessionFromQuickMenu,
  });

  void syncAllQuickMenusNow();
  void pruneClipboardPasteDir().catch((err) => {
    console.warn("[spirit-desktop] failed to prune clipboard-paste directory", err);
  });

  app.on("activate", async (_event, hasVisibleWindows) => {
    const liveWindows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
    const hasActiveVisibleWindow =
      hasVisibleWindows === true &&
      liveWindows.some((window) => window.isVisible() && !window.isMinimized());
    if (liveWindows.length === 0 || !hasActiveVisibleWindow) {
      await focusOrCreateSpiritDesktopWindows();
    }
  });
}

if (gotSpiritSingleInstanceLock) {
  void app.whenReady().then(bootstrapPrimaryInstance);
}

app.on("before-quit", (event) => {
  if (!gotSpiritSingleInstanceLock) {
    return;
  }
  isShuttingDown = true;
  runtimeState.clearRefreshTimers();
  disposeStatusTray();
  disposeMacOSDockMenu();
  runtimeState.disposeSubscriptions();
  // Always initiate Web Host shutdown even if desktopHostService has not finished importing yet
  // so an in-flight startup sync cannot spawn a detached workbench child during teardown.
  const webHostShutdown = desktopWebHostSync.shutdown();
  if (
    runtimeState.beginShutdown(() => app.quit(), {
      beforeHostShutdown: () => webHostShutdown,
    })
  ) {
    event.preventDefault();
  }
});

app.on("window-all-closed", () => {
  if ((preview && !preview.local) || process.platform !== "darwin") {
    app.quit();
  }
});
