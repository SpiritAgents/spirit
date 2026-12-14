import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  BrowserWindow,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
  type IpcMainInvokeEvent,
} from "electron";

import type { HostCommandName } from "@spiritagent/api/commands";
import { diffLiveSnapshots } from "@spiritagent/api/live-update";
import type { DesktopLiveUpdate, DesktopSnapshot } from "@spiritagent/api/types";
import i18nHost from "@spiritagent/i18n/host";
import { callDesktopRemoteControl } from "@spiritagent/sessions/host/remote-control-client";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

import { rememberEditCommandState } from "./application-menu.js";
import { readClipboardFilePathsFromReader } from "./clipboard-file-paths.js";
import { recordRendererError, type RendererErrorReport } from "./crash-report.js";
import { clampUiLayoutScaleValue, type DesktopConfigFlagsReader } from "./desktop-config-flags.js";
import { buildRemoteControlParams, createDesktopInvokeDispatcher } from "./desktop-ipc-dispatch.js";
import { emailComposerUrl } from "./email-composer.js";
import type { ExtensionWebViewManager } from "./extension-web-view.js";
import { createTrustedIpcRegistrar } from "./ipc-sender-guard.js";
import type { DesktopHostServiceModule, MainRuntimeState } from "./main-runtime-state.js";
import {
  applyNativeWindowBackdrop,
  isHttpUrl,
  reloadMainWindow,
  revealMainWindowWhenLaunchSplashReady,
  showRendererCrashPage,
  syncWin32TitleBarOverlayScale,
  trafficLightPositionCachePath,
  uiLayoutScaleCachePath,
  workspaceWindowIdForWebContents,
} from "./main-window.js";
import {
  buildSaveImageDialogOptions,
  imagePreviewMimeType,
  managedGeneratedVideoRefFromPath,
  readImagePreviewDataUrlFromPath,
  readLocalVideoPreviewUrlFromPath,
  resolveManagedGeneratedAssetPath,
} from "./media-preview-assets.js";
import { openSystemTerminalInDirectory } from "./open-system-terminal.js";
import { PRODUCT_DISPLAY_NAME } from "./product-display-name.js";
import { safeSendToWindow } from "./safe-window-send.js";
import { listSystemFonts } from "./system-fonts.js";
import { toggleBrowserWindowFullScreen } from "./window-fullscreen.js";
import type { WorkspacePtyManager } from "./workspace-pty.js";

export interface HostEventSubscriptionDeps {
  desktopHostService: DesktopHostServiceModule;
  runtimeState: MainRuntimeState;
  onSessionListUpdated: () => void;
}

export function registerHostEventSubscriptions(deps: HostEventSubscriptionDeps): void {
  const { desktopHostService, runtimeState } = deps;

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopDreamUpdates((snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        // A crashed webContents cannot receive IPC (sending throws EPIPE); the crash page
        // reload re-enables delivery, so skipping here is safe.
        if (
          window.isDestroyed() ||
          window.webContents.isDestroyed() ||
          window.webContents.isCrashed()
        ) {
          continue;
        }
        const webContents = window.webContents;
        const previous = runtimeState.lastLivePushByWebContents.get(webContents);
        const delta = previous ? diffLiveSnapshots(previous, snapshot) : undefined;
        const payload: DesktopLiveUpdate = delta ?? { kind: "full", snapshot };
        if (safeSendToWindow(window, "desktop:dream-updated", payload)) {
          runtimeState.lastLivePushByWebContents.set(webContents, snapshot);
        }
      }
    }),
  );

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopAutomationsUpdates((snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        safeSendToWindow(window, "desktop:automations-updated", snapshot);
      }
    }),
  );

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopTasksUpdates((items) => {
      for (const window of BrowserWindow.getAllWindows()) {
        safeSendToWindow(window, "desktop:tasks-updated", items);
      }
    }),
  );

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopSessionListUpdates(deps.onSessionListUpdated),
  );

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopWorkspaceToolTabsUpdates((windowId, snapshot) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (
          !window.isDestroyed() &&
          !window.webContents.isDestroyed() &&
          workspaceWindowIdForWebContents(window.webContents) === windowId
        ) {
          safeSendToWindow(window, "desktop:workspace-tool-tabs-updated", snapshot);
        }
      }
    }),
  );

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopExtensionTabEvents((event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (
          !window.isDestroyed() &&
          !window.webContents.isDestroyed() &&
          workspaceWindowIdForWebContents(window.webContents) === event.windowId
        ) {
          safeSendToWindow(window, "desktop:extension-tab-event", event);
        }
      }
    }),
  );

  runtimeState.registerSubscription(
    desktopHostService.subscribeDesktopExtensionWebViewEvents((event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (
          !window.isDestroyed() &&
          !window.webContents.isDestroyed() &&
          workspaceWindowIdForWebContents(window.webContents) === event.windowId
        ) {
          safeSendToWindow(window, "desktop:extension-web-view-event", event);
        }
      }
    }),
  );
}

export interface DesktopIpcHandlerDeps {
  devServerUrl: string | undefined;
  rendererDistDir: () => string;
  configFlags: DesktopConfigFlagsReader;
  runtimeState: MainRuntimeState;
  workspacePtyManager: WorkspacePtyManager;
  extensionWebViewManager: ExtensionWebViewManager;
  invokeHostCommand: (command: HostCommandName, payload?: unknown) => Promise<unknown>;
}

export function registerDesktopIpcHandlers(deps: DesktopIpcHandlerDeps): void {
  const trustedIpc = createTrustedIpcRegistrar(ipcMain, {
    ...(deps.devServerUrl ? { devServerUrl: deps.devServerUrl } : {}),
    rendererDistDir: deps.rendererDistDir(),
    isMainWindowWebContents: (sender) =>
      BrowserWindow.fromWebContents(sender as Electron.WebContents) !== null,
  });

  const dispatchDesktopInvoke = createDesktopInvokeDispatcher({
    invokeHostCommand: deps.invokeHostCommand,
  });

  trustedIpc.handle("desktop:extension-web-view", (event, request) =>
    deps.extensionWebViewManager.handleRenderer(
      event.sender,
      request as Parameters<typeof deps.extensionWebViewManager.handleRenderer>[1],
      workspaceWindowIdForWebContents(event.sender),
    ),
  );

  trustedIpc.handle("desktop:invoke", (event, command: unknown, payload?: unknown) =>
    dispatchDesktopInvoke(command, payload, () => workspaceWindowIdForWebContents(event.sender)),
  );

  trustedIpc.handle("desktop:remote-control", (_event, method: string, params: unknown) =>
    callDesktopRemoteControl(
      spiritDataDir(),
      method,
      buildRemoteControlParams(params, `desktop-${process.pid}`),
    ),
  );

  trustedIpc.handle("desktop:export-session", async (_event, request?: { sessionId?: string }) => {
    const sessionId =
      request && typeof request.sessionId === "string" ? request.sessionId.trim() : "";
    const result = (await deps.invokeHostCommand(
      "exportSession",
      sessionId ? { sessionId } : undefined,
    )) as {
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
      ? await dialog.showOpenDialog(targetWindow, { properties: ["openDirectory"] })
      : await dialog.showOpenDialog({ properties: ["openDirectory"] });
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
      if (!base64) {
        return null;
      }
      const dir = path.join(spiritDataDir(), "clipboard-paste");
      await mkdir(dir, { recursive: true });
      const filePath = path.join(dir, `element-${Date.now()}.png`);
      await writeFile(filePath, Buffer.from(base64, "base64"));
      return filePath;
    },
  );

  trustedIpc.on(
    "desktop:read-clipboard-file-paths",
    (event) => {
      event.returnValue = readClipboardFilePathsFromReader(clipboard, process.platform);
    },
    { returnValue: [] },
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
      return filePath ? readImagePreviewDataUrlFromPath(filePath) : null;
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
      return filePath ? readImagePreviewDataUrlFromPath(filePath) : null;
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
      return filePath ? managedGeneratedVideoRefFromPath(filePath) : null;
    },
  );

  trustedIpc.handle(
    "desktop:read-local-video-preview",
    async (_event, payload: { filePath?: string }) => {
      const filePath = typeof payload?.filePath === "string" ? payload.filePath.trim() : "";
      return filePath ? readLocalVideoPreviewUrlFromPath(filePath) : null;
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
        if (win) {
          reloadMainWindow(win);
        } else {
          event.sender.reload();
        }
        break;
      case "forceReload":
        if (win) {
          reloadMainWindow(win, { ignoreCache: true });
        } else {
          event.sender.reloadIgnoringCache();
        }
        break;
      case "showAbout": {
        const target = win ?? BrowserWindow.getFocusedWindow();
        if (target) {
          void dialog.showMessageBox(target, {
            type: "info",
            title: PRODUCT_DISPLAY_NAME,
            message: PRODUCT_DISPLAY_NAME,
            detail: i18nHost.t("titleBar.versionDetail", { version: app.getVersion() }),
          });
        }
        break;
      }
      default:
        break;
    }
  });

  trustedIpc.on("desktop:launch-splash-ready", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) {
      revealMainWindowWhenLaunchSplashReady(window);
    }
  });

  trustedIpc.on(
    "desktop:read-translucency",
    (event) => {
      event.returnValue = deps.configFlags.readTranslucency();
    },
    { returnValue: "off" },
  );

  trustedIpc.on(
    "desktop:read-onboarding-completed",
    (event) => {
      event.returnValue = deps.configFlags.readOnboardingCompleted();
    },
    { returnValue: false },
  );

  // Tracked value of the OS-level dark preference. While themeSource is overridden to
  // light/dark, shouldUseDarkColors / prefers-color-scheme on both sides follow the override
  // instead of the OS; capture the initial value before any override, and refresh on system
  // transitions and `desktop:sync-window-frame` returns to "system".
  deps.runtimeState.osPrefersDark = nativeTheme.shouldUseDarkColors;
  nativeTheme.on("updated", () => {
    if (nativeTheme.themeSource === "system") {
      deps.runtimeState.osPrefersDark = nativeTheme.shouldUseDarkColors;
    }
  });

  trustedIpc.on(
    "desktop:read-os-prefers-dark",
    (event) => {
      event.returnValue = deps.runtimeState.osPrefersDark;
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
      const dark =
        request.nativeTheme === "system" ? nativeTheme.shouldUseDarkColors : request.dark;
      if (request.nativeTheme === "system") {
        deps.runtimeState.osPrefersDark = dark;
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) {
        console.warn("[spirit-desktop] desktop:sync-window-frame: no BrowserWindow for sender");
        return dark;
      }
      applyNativeWindowBackdrop(window, dark, deps.configFlags, request.translucency);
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

  // The renderer applies the zoom synchronously via webFrame; the main process syncs the
  // Win32 native titleBarOverlay height and persists the scale for the next launch.
  trustedIpc.on("desktop:persist-ui-layout-scale", (event, scale: unknown) => {
    if (typeof scale !== "number" || !Number.isFinite(scale)) {
      return;
    }
    const clamped = clampUiLayoutScaleValue(scale);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) {
      syncWin32TitleBarOverlayScale(window, clamped);
    }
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
        showRendererCrashPage(
          window,
          {
            trigger: "renderer-error",
            reason: "react-render-error",
          },
          deps.configFlags,
        );
      }
    }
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
      return deps.workspacePtyManager.createSession(event.sender, {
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
    deps.workspacePtyManager.write(event.sender, payload.id, payload.data);
  });

  trustedIpc.on(
    "desktop:pty-resize",
    (event, payload: { id: string; cols: number; rows: number }) => {
      deps.workspacePtyManager.resize(event.sender, payload.id, payload.cols, payload.rows);
    },
  );

  trustedIpc.handle("desktop:pty-kill", (event, id: string) => {
    deps.workspacePtyManager.kill(event.sender, id);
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

  trustedIpc.handle("desktop:open-email-composer", async (_event, payload: { email?: string }) => {
    const email = typeof payload?.email === "string" ? payload.email : "";
    await shell.openExternal(emailComposerUrl(email));
  });

  trustedIpc.on("desktop:sync-edit-command-state", (_event, payload: unknown) => {
    rememberEditCommandState(payload);
  });

  // The composer paste pipeline (image attachments, rich segments) only runs on a real
  // ClipboardEvent, so the Edit-menu paste routes back through Chromium's native paste.
  trustedIpc.on("desktop:paste-into-focused-content", (event) => {
    event.sender.paste();
  });
}
