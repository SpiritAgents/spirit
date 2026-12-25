import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { BrowserWindow, app, nativeTheme, screen, shell } from "electron";

import type { TranslucencyPreference } from "@spiritagent/api/lib/translucency";
import { shouldBlockExtensionTabNavigation } from "@spiritagent/extensions/ui-protocol";
import i18nHost from "@spiritagent/i18n/host";
import { getLocaleDirection } from "@spiritagent/i18n/ui-locale";

import { attachMainWindowContextMenu } from "./context-menu.js";
import {
  attachCrashPageNavigationListener,
  hasWindowCrashRecovery,
  isWindowShowingCrashPage,
  markCrashPageShown,
  registerWindowCrashRecovery,
  reloadOrRecoverWindow,
} from "./crash-recovery.js";
import {
  CRASH_PAGE_RELOAD_URL,
  buildCrashLogText,
  buildIssueFeedbackUrl,
  crashPageDataUrl,
  recordCrashLog,
  type CrashSceneDetails,
} from "./crash-report.js";
import { registerDesktopAttention } from "./desktop-attention.js";
import type { DesktopConfigFlags, DesktopConfigFlagsReader } from "./desktop-config-flags.js";
import {
  clampUiLayoutScaleValue,
  formatDesktopBootstrapFlagsArg,
  readTrafficLightPositionFromFile,
  readUiLayoutScaleFromFile,
} from "./desktop-config-flags.js";
import { registerDesktopNotifications } from "./desktop-notifications.js";
import type { ExtensionWebViewManager } from "./extension-web-view.js";
import { resolveMainWindowInputShortcut } from "./main-window-shortcuts.js";
import type { MainRuntimeState } from "./main-runtime-state.js";
import { attachMainWindowNavigationGuard } from "./main-window-navigation-guard.js";
import { preview } from "./preview.js";
import { flushPendingSpiritProtocolActions } from "./spirit-protocol-actions.js";
import { applyWebviewAttachPolicy } from "./webview-attach-policy.js";
import { syncWindowsImmersiveDarkMode } from "./win-dwm.js";
import { toggleBrowserWindowFullScreen } from "./window-fullscreen.js";
import { registerWindowPresence } from "./window-presence.js";
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  WINDOW_STATE_FILENAME,
  readWindowStateFromFile,
  registerWindowStatePersistence,
  resolveInitialWindowBounds,
  type DisplayWorkArea,
} from "./window-state.js";
import {
  LAUNCH_SPLASH_REVEAL_FAILSAFE_MS,
  loadInitialRendererEntry,
  revealWindowSafely,
  scheduleLaunchSplashRevealFailsafe,
} from "./window-reveal.js";
import type { WorkspacePtyManager } from "./workspace-pty.js";

/** Must match `titleBarOverlay.height` and the custom title bar CSS height (px) at scale=1. */
const TITLE_BAR_OVERLAY_HEIGHT = 32;
const windowDarkContent = new WeakMap<BrowserWindow, boolean>();
const windowUiLayoutScale = new WeakMap<BrowserWindow, number>();

export function computeWin32TitleBarOverlayHeight(scale: number): number {
  const normalized = Number.isFinite(scale) ? clampUiLayoutScaleValue(scale) : 1;
  return Math.round(TITLE_BAR_OVERLAY_HEIGHT * normalized);
}

function win32TitleBarOverlayOptions(
  darkContent: boolean,
  scale: number,
): Electron.TitleBarOverlayOptions {
  return {
    height: computeWin32TitleBarOverlayHeight(scale),
    color: "#00000000",
    symbolColor: darkContent ? "#f5f5f5" : "#1f1f1f",
  };
}

export function syncWin32TitleBarOverlayScale(window: BrowserWindow, scale: number): void {
  const normalized = Number.isFinite(scale) ? clampUiLayoutScaleValue(scale) : 1;
  windowUiLayoutScale.set(window, normalized);
  if (process.platform !== "win32" || window.isDestroyed()) {
    return;
  }
  const darkContent = windowDarkContent.get(window) ?? nativeTheme.shouldUseDarkColors;
  try {
    window.setTitleBarOverlay(win32TitleBarOverlayOptions(darkContent, normalized));
  } catch {
    // Ignore when the overlay is not enabled or the platform does not support it
  }
}
/** Matches the Void dark `--background` (#000000) in `src/styles.css`; used when translucency is off. */
const WIN32_APP_BACKGROUND_DARK = "#000000";
const WIN32_APP_BACKGROUND_LIGHT = "#fafafa";
const MACOS_WINDOW_VIBRANCY = "under-window" as const;
/** Keep in sync with `APPEARANCE_STORAGE_KEY` in `apps/web/src/lib/appearance.ts`. */
const RENDERER_APPEARANCE_STORAGE_KEY = "spirit-desktop-appearance";
/** Grace period for an unresponsive renderer to recover before it is replaced by the crash page. */
const RENDERER_UNRESPONSIVE_GRACE_MS = 10_000;
/** Tracks the active crash-page feedback URL per window so its external-open handler isn't flagged as untrusted. */
const activeCrashFeedbackUrls = new WeakMap<Electron.WebContents, string>();

type RendererAppearancePrefs = {
  dark: boolean;
  nativeTheme: "system" | "light" | "dark";
  pref: string;
};

const READ_RENDERER_APPEARANCE_PREFS_JS = `(() => {
  const raw = localStorage.getItem(${JSON.stringify(RENDERER_APPEARANCE_STORAGE_KEY)});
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

export function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function trafficLightPositionCachePath(): string {
  return path.join(app.getPath("userData"), "traffic-light-position.json");
}

export function uiLayoutScaleCachePath(): string {
  return path.join(app.getPath("userData"), "ui-layout-scale.json");
}

export function windowStateCachePath(): string {
  return path.join(app.getPath("userData"), WINDOW_STATE_FILENAME);
}

function readDisplayWorkAreas(): {
  displays: DisplayWorkArea[];
  primaryWorkArea?: DisplayWorkArea;
} {
  try {
    const displays =
      typeof screen.getAllDisplays === "function"
        ? screen.getAllDisplays().map((display) => display.workArea)
        : [];
    const primary =
      typeof screen.getPrimaryDisplay === "function" ? screen.getPrimaryDisplay() : undefined;
    const primaryWorkArea =
      primary?.workArea ??
      (primary?.workAreaSize
        ? { x: 0, y: 0, width: primary.workAreaSize.width, height: primary.workAreaSize.height }
        : undefined);
    return { displays, primaryWorkArea };
  } catch {
    return { displays: [] };
  }
}

function windowIconPath(dark: boolean): string | undefined {
  // macOS selects the appearance from the compiled asset catalog.
  if (process.platform !== "win32" && process.platform !== "linux") return undefined;
  const icon = path.resolve(
    import.meta.dirname,
    "../../build",
    dark ? "icon.png" : "icon-light.png",
  );
  return existsSync(icon) ? icon : undefined;
}

/**
 * Windows Jump List icon: IShellLink::SetIconLocation only renders .ico/.exe/.dll paths on disk.
 * Packaged builds embed icon.ico in process.execPath; dev builds resolve build/icon.ico on disk.
 */
export function resolveWindowsJumpListIconPath(
  electronDir: string,
  fileExists: (candidate: string) => boolean = existsSync,
): string | undefined {
  if (app.isPackaged) {
    return process.execPath;
  }
  const fromBuild = path.join(electronDir, "..", "..", "build", "icon.ico");
  if (fileExists(fromBuild)) {
    return fromBuild;
  }
  const fromCwd = path.join(process.cwd(), "build", "icon.ico");
  if (fileExists(fromCwd)) {
    return fromCwd;
  }
  return undefined;
}

export function workspaceWindowIdForWebContents(webContents: Electron.WebContents): string {
  const owner = BrowserWindow.fromWebContents(webContents);
  const primary = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
  return owner && primary === owner ? "main" : `window-${owner?.id ?? webContents.id}`;
}

export function focusSpiritDesktopWindows(): void {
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
export function revealMainWindowWhenLaunchSplashReady(window: BrowserWindow): void {
  revealWindowSafely(window, {
    inactive: Boolean(preview),
    focusApp: () => app.focus({ steal: true }),
  });
}

function isNativeTranslucencyEnabled(pref: TranslucencyPreference): boolean {
  return pref !== "off";
}

function nativeTranslucencyActive(translucencyEnabled: boolean): boolean {
  return translucencyEnabled && (process.platform === "win32" || process.platform === "darwin");
}

function electronRootBackgroundForBackdrop(
  translucencyEnabled: boolean,
  darkContent: boolean,
): string {
  if (translucencyEnabled && (process.platform === "win32" || process.platform === "darwin")) {
    return "#00000000";
  }
  return darkContent ? WIN32_APP_BACKGROUND_DARK : WIN32_APP_BACKGROUND_LIGHT;
}

export function applyNativeWindowBackdrop(
  window: BrowserWindow,
  darkContent: boolean,
  configFlags: DesktopConfigFlagsReader,
  translucencyOverride?: boolean,
): void {
  if (windowDarkContent.get(window) !== darkContent) {
    windowDarkContent.set(window, darkContent);
    const icon = windowIconPath(darkContent);
    if (icon) {
      try {
        window.setIcon(icon);
      } catch (err) {
        console.error("[spirit-desktop] setIcon failed", err);
      }
    }
  }
  const translucencyEnabled =
    translucencyOverride ?? isNativeTranslucencyEnabled(configFlags.readTranslucency());

  if (process.platform === "win32") {
    try {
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

  if (process.platform !== "win32") {
    return;
  }

  syncWindowsImmersiveDarkMode(window, darkContent);

  try {
    const scale =
      windowUiLayoutScale.get(window) ??
      (typeof window.webContents?.getZoomFactor === "function"
        ? window.webContents.getZoomFactor()
        : 1);
    // Transparent overlay: background and bottom border are painted by the page showing
    // through, and the system only draws the three button glyphs.
    window.setTitleBarOverlay(win32TitleBarOverlayOptions(darkContent, scale));
  } catch {
    // Ignore when the overlay is not enabled or the platform does not support it
  }
}

async function syncBrowserWindowFrameFromRendererStorage(
  window: BrowserWindow,
  configFlags: DesktopConfigFlagsReader,
): Promise<RendererAppearancePrefs | null> {
  let prefs: RendererAppearancePrefs | null;
  try {
    prefs = (await window.webContents.executeJavaScript(
      READ_RENDERER_APPEARANCE_PREFS_JS,
    )) as RendererAppearancePrefs;
  } catch (err) {
    console.error("[spirit-desktop] readRendererAppearancePrefs failed", err);
    return null;
  }
  if (!prefs) {
    return null;
  }
  nativeTheme.themeSource = prefs.nativeTheme;
  applyNativeWindowBackdrop(window, prefs.dark, configFlags);
  return prefs;
}

export function reloadMainWindow(window: BrowserWindow, options?: { ignoreCache?: boolean }): void {
  reloadOrRecoverWindow(window, options);
}

export function showRendererCrashPage(
  window: BrowserWindow,
  details: CrashSceneDetails,
  configFlags: DesktopConfigFlagsReader,
): void {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return;
  }
  markCrashPageShown(window, true);
  const canReload = hasWindowCrashRecovery(window);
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
      ...(canReload ? { reloadLabel: i18nHost.t("titleBar.reload") } : {}),
      reportLabel: i18nHost.t("crashPage.reportOnGitHub"),
      lang: i18nHost.language,
      dir: getLocaleDirection(i18nHost.language),
    },
    logText,
    {
      translucency: nativeTranslucencyActive(
        isNativeTranslucencyEnabled(configFlags.readTranslucency()),
      ),
    },
    { url: feedbackUrl },
    canReload ? { url: CRASH_PAGE_RELOAD_URL } : undefined,
  );
  // The crash page has no scripts, so its action links navigate in-window; intercept them
  // in main after removing any prior crash-page interceptor so repeated crashes never stack listeners.
  activeCrashFeedbackUrls.set(window.webContents, feedbackUrl);
  const detachNavigationInterceptor = attachCrashPageNavigationListener(window, {
    feedbackUrl,
    ...(canReload ? { reloadUrl: CRASH_PAGE_RELOAD_URL } : {}),
    onOpenFeedback: (targetUrl) => {
      void shell.openExternal(targetUrl).catch((err) => {
        console.error("[spirit-desktop] failed to open crash feedback URL", err);
      });
    },
    ...(canReload
      ? {
          onReload: () => {
            reloadOrRecoverWindow(window);
          },
        }
      : {}),
  });
  window.webContents.once("destroyed", () => {
    activeCrashFeedbackUrls.delete(window.webContents);
  });
  window.webContents.loadURL(url).catch((err) => {
    activeCrashFeedbackUrls.delete(window.webContents);
    detachNavigationInterceptor();
    console.error("[spirit-desktop] failed to load crash page", err);
  });
  // Ensure the crash page is never trapped behind `show: false` if the failure happened before
  // the renderer could emit `desktop:launch-splash-ready`.
  revealMainWindowWhenLaunchSplashReady(window);
}

interface RendererCrashPageState {
  isCrashPageShown(): boolean;
  markCrashPageShown(): void;
}

function registerRendererCrashPage(
  window: BrowserWindow,
  deps: MainWindowDeps,
): RendererCrashPageState {
  let forceCrashedForUnresponsive = false;
  let unresponsiveTimer: NodeJS.Timeout | undefined;

  const clearUnresponsiveTimer = () => {
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = undefined;
    }
  };

  registerWindowCrashRecovery(window, async () => {
    clearUnresponsiveTimer();
    forceCrashedForUnresponsive = false;
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      return;
    }
    try {
      if (deps.devServerUrl) {
        await window.loadURL(deps.devServerUrl);
      } else {
        await window.loadFile(path.join(deps.rendererDistDir(), "index.html"));
      }
      if (window.isDestroyed() || isWindowShowingCrashPage(window)) {
        return;
      }
      const storedUiLayoutScale = readUiLayoutScaleFromFile(uiLayoutScaleCachePath());
      if (storedUiLayoutScale !== 1) {
        window.webContents.setZoomFactor(storedUiLayoutScale);
      }
      await syncBrowserWindowFrameFromRendererStorage(window, deps.configFlags);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      recordCrashLog("main", `renderer reload from crash page failed: ${message}`);
      console.error("[spirit-desktop] failed to reload renderer from crash page", err);
      if (!window.isDestroyed() && !isWindowShowingCrashPage(window)) {
        showRendererCrashPage(
          window,
          {
            trigger: "renderer-error",
            reason: "reload-failed",
          },
          deps.configFlags,
        );
      }
    }
  });

  window.webContents.on("render-process-gone", (_event, details) => {
    recordCrashLog(
      "main",
      `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`,
    );
    const wasForceCrashed = forceCrashedForUnresponsive;
    forceCrashedForUnresponsive = false;
    const unexpected =
      details.reason !== "clean-exit" && (details.reason !== "killed" || wasForceCrashed);
    if (!unexpected || isWindowShowingCrashPage(window)) {
      return;
    }
    showRendererCrashPage(
      window,
      {
        trigger: wasForceCrashed ? "unresponsive" : "render-process-gone",
        reason: wasForceCrashed ? "unresponsive" : details.reason,
        exitCode: details.exitCode,
      },
      deps.configFlags,
    );
  });

  window.webContents.on("unresponsive", () => {
    recordCrashLog("main", "renderer became unresponsive");
    if (isWindowShowingCrashPage(window) || unresponsiveTimer) {
      return;
    }
    unresponsiveTimer = setTimeout(() => {
      unresponsiveTimer = undefined;
      if (
        window.isDestroyed() ||
        window.webContents.isDestroyed() ||
        isWindowShowingCrashPage(window)
      ) {
        return;
      }
      forceCrashedForUnresponsive = true;
      try {
        window.webContents.forcefullyCrashRenderer();
      } catch (err) {
        console.error("[spirit-desktop] forcefullyCrashRenderer failed", err);
      }
    }, RENDERER_UNRESPONSIVE_GRACE_MS);
  });

  window.webContents.on("responsive", () => {
    clearUnresponsiveTimer();
  });

  window.webContents.on("console-message", (event) => {
    if (event.level !== "warning" && event.level !== "error") {
      return;
    }
    const location = event.sourceId ? ` (${event.sourceId}:${event.lineNumber})` : "";
    recordCrashLog("renderer", `${event.message}${location}`);
  });

  window.once("closed", () => {
    clearUnresponsiveTimer();
  });

  return {
    isCrashPageShown: () => isWindowShowingCrashPage(window),
    markCrashPageShown: () => {
      markCrashPageShown(window, true);
    },
  };
}

export interface MainWindowDeps {
  electronDir: string;
  devServerUrl: string | undefined;
  rendererDistDir: () => string;
  configFlags: DesktopConfigFlagsReader;
  /** Pre-parsed config flags from startup `loadConfig()` to avoid re-reading `config.json`. */
  initialConfigFlags?: DesktopConfigFlags;
  runtimeState: MainRuntimeState;
  workspacePtyManager: WorkspacePtyManager;
  extensionWebViewManager: ExtensionWebViewManager;
}

export async function createMainWindow(deps: MainWindowDeps): Promise<BrowserWindow> {
  const initialFlags: DesktopConfigFlags =
    deps.initialConfigFlags ??
    (typeof deps.configFlags.readFlags === "function"
      ? deps.configFlags.readFlags()
      : {
          translucency: deps.configFlags.readTranslucency(),
          onboardingCompleted:
            typeof deps.configFlags.readOnboardingCompleted === "function"
              ? deps.configFlags.readOnboardingCompleted()
              : false,
        });
  const translucencyOnDisk = isNativeTranslucencyEnabled(initialFlags.translucency);
  const initialDark = nativeTheme.shouldUseDarkColors;
  const initialOsPrefersDark =
    nativeTheme.themeSource === "system" ? initialDark : deps.runtimeState.osPrefersDark;
  const initialBg = electronRootBackgroundForBackdrop(
    nativeTranslucencyActive(translucencyOnDisk),
    initialDark,
  );
  const bootstrapFlagsArg = formatDesktopBootstrapFlagsArg({
    translucency: initialFlags.translucency,
    onboardingCompleted: initialFlags.onboardingCompleted,
    osPrefersDark: initialOsPrefersDark,
  });
  const preloadPath = path.join(deps.electronDir, "preload.cjs");
  if (!existsSync(preloadPath)) {
    console.error(
      "[spirit-desktop] preload missing (run build:electron to generate preload.cjs):",
      preloadPath,
    );
  }

  const windowIcon = windowIconPath(initialDark);
  const storedTrafficLightPosition =
    process.platform === "darwin"
      ? readTrafficLightPositionFromFile(trafficLightPositionCachePath())
      : undefined;
  const storedUiLayoutScale = readUiLayoutScaleFromFile(uiLayoutScaleCachePath());

  const windowStatePath = windowStateCachePath();
  const { displays, primaryWorkArea } = readDisplayWorkAreas();
  const initialBounds = resolveInitialWindowBounds(
    readWindowStateFromFile(windowStatePath),
    displays,
    primaryWorkArea,
  );

  const window = new BrowserWindow({
    ...(initialBounds.x !== undefined && initialBounds.y !== undefined
      ? { x: initialBounds.x, y: initialBounds.y }
      : {}),
    width: initialBounds.width,
    height: initialBounds.height,
    // Phone-class minimum (the standard 360x640 handset viewport), so
    // small-screen and phone-like layouts stay testable by resizing.
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    ...(preview ? { title: preview.name } : {}),
    ...(windowIcon ? { icon: windowIcon } : {}),
    backgroundColor: initialBg,
    // macOS: always attach the vibrancy layer at construction so runtime setVibrancy and
    // transparent-background switching go through the same compositing path;
    // when Blur is off, call setVibrancy(null) before load so the first frame is not blurred.
    ...(process.platform === "darwin"
      ? {
          vibrancy: MACOS_WINDOW_VIBRANCY,
          visualEffectState: "followWindow",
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
        ? win32TitleBarOverlayOptions(initialDark, storedUiLayoutScale)
        : undefined,
    webPreferences: {
      preload: preloadPath,
      additionalArguments: [bootstrapFlagsArg],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      scrollBounce: true,
      spellcheck: false,
      webviewTag: true,
    },
  });

  if (preview) {
    window.on("page-title-updated", (event) => event.preventDefault());
  }
  windowDarkContent.set(window, initialDark);
  registerWindowStatePersistence(window, {
    filePath: windowStatePath,
    initialBounds,
  });

  if (process.platform === "darwin" && !translucencyOnDisk) {
    try {
      window.setVibrancy(null);
    } catch (err) {
      console.error("[spirit-desktop] setVibrancy(null) during create failed", err);
    }
  }

  attachMainWindowNavigationGuard(window.webContents, {
    devServerUrl: deps.devServerUrl,
    rendererDistDir: deps.rendererDistDir,
    getCrashFeedbackUrl: () => activeCrashFeedbackUrls.get(window.webContents),
  });
  const webContents = window.webContents;
  const webContentsId = webContents.id;
  window.once("closed", () => {
    deps.workspacePtyManager.disposeAllForWebContents(webContentsId);
    deps.extensionWebViewManager.disposeAllForWebContents(webContents);
  });
  // A crash or full navigation orphans PTYs. Same-document navigation keeps their owner alive.
  window.webContents.on("render-process-gone", () => {
    deps.workspacePtyManager.disposeAllForWebContents(webContentsId);
    deps.extensionWebViewManager.disposeAllForWebContents(window.webContents);
  });
  // Register crash handlers and the bounded launch-splash reveal failsafe BEFORE starting the
  // initial navigation so early crashes or load failures cannot leave a hidden window deadlocked.
  const crashPageState = registerRendererCrashPage(window, deps);
  scheduleLaunchSplashRevealFailsafe(window, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
    inactive: Boolean(preview),
    focusApp: () => app.focus({ steal: true }),
    onFailsafeTimeout: () => {
      console.warn("[spirit-desktop] launch splash ready timed out; revealing window via failsafe");
    },
  });
  window.webContents.on("did-finish-load", () => {
    // A freshly loaded renderer bootstraps its own full snapshot; drop the delta baseline so
    // the next push is a full snapshot and no delta is applied against bootstrapping state.
    deps.runtimeState.lastLivePushByWebContents.delete(window.webContents);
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
      if (!details.url.startsWith("data:")) {
        markCrashPageShown(window, false);
      }
      deps.workspacePtyManager.disposeAllForWebContents(webContentsId);
      deps.extensionWebViewManager.disposeAllForWebContents(window.webContents);
    }
  });

  registerDesktopNotifications(window);
  registerDesktopAttention(window);
  registerWindowPresence(window);
  attachMainWindowContextMenu(window);

  window.webContents.setWindowOpenHandler((details) => {
    const url = typeof details.url === "string" ? details.url.trim() : "";
    if (url && isHttpUrl(url) && !window.webContents.isDestroyed()) {
      window.webContents.send("desktop:open-url", { url });
    }
    return { action: "deny" };
  });

  // Windows has no system menu and the top-bar MenubarShortcut does not bind accelerators;
  // F11/F12/Ctrl+Q/Ctrl+R/Ctrl+Shift+R are bound by the main process (macOS/Linux still go through native menu roles).
  const isDevChrome = Boolean(deps.devServerUrl) || !app.isPackaged;
  window.webContents.on("before-input-event", (event, input) => {
    const action = resolveMainWindowInputShortcut(input, {
      platform: process.platform,
      isDevChrome,
    });
    if (!action) {
      return;
    }

    event.preventDefault();
    switch (action) {
      case "toggle-fullscreen":
        toggleBrowserWindowFullScreen(window.webContents);
        break;
      case "toggle-dev-tools":
        window.webContents.toggleDevTools();
        break;
      case "quit":
        app.quit();
        break;
      case "reload":
        window.webContents.reload();
        break;
      case "force-reload":
        window.webContents.reloadIgnoringCache();
        break;
    }
  });

  const initialLoadSucceeded = await loadInitialRendererEntry({
    load: () =>
      deps.devServerUrl
        ? window.loadURL(deps.devServerUrl)
        : window.loadFile(path.join(deps.rendererDistDir(), "index.html")),
    isWindowDestroyed: () => window.isDestroyed(),
    isCrashPageShown: crashPageState.isCrashPageShown,
    onLoadFailed: (err) => {
      const message = err instanceof Error ? err.message : String(err);
      recordCrashLog("main", `initial renderer load failed: ${message}`);
      console.error("[spirit-desktop] initial renderer load failed", err);
      crashPageState.markCrashPageShown();
      showRendererCrashPage(
        window,
        {
          trigger: "renderer-error",
          reason: "initial-load-failed",
        },
        deps.configFlags,
      );
    },
  });

  if (process.platform === "darwin") {
    const broadcastWindowFullscreen = () => {
      if (window.isDestroyed()) {
        return;
      }
      window.webContents.send("desktop:window-fullscreen-changed", window.isFullScreen());
    };
    window.on("enter-full-screen", broadcastWindowFullscreen);
    window.on("leave-full-screen", broadcastWindowFullscreen);
    if (initialLoadSucceeded) {
      broadcastWindowFullscreen();
    }
  }

  if (initialLoadSucceeded) {
    // Native Chromium page zoom re-rasterizes canvas content (terminal WebGL, Monaco) at the
    // zoomed resolution; applied before the window is revealed so no unzoomed frame shows.
    windowUiLayoutScale.set(window, storedUiLayoutScale);
    if (storedUiLayoutScale !== 1) {
      window.webContents.setZoomFactor(storedUiLayoutScale);
    }

    await syncBrowserWindowFrameFromRendererStorage(window, deps.configFlags);
    flushPendingSpiritProtocolActions();
  }

  return window;
}
