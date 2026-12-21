import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  Menu,
  Tray,
  app,
  nativeImage,
  nativeTheme,
  type MenuItemConstructorOptions,
  type NativeImage,
} from "electron";

import { loadConfig } from "@spiritagent/sessions/host/storage";
import i18nHost from "@spiritagent/i18n/host";
import type { SessionListItem } from "@spiritagent/api/types";

import { buildRecentSessionMenuItems } from "./session-menu-items.js";
import { resolveTrayIconPath, shouldUseDarkWindowsTaskbar } from "./tray-icon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type StatusTrayDeps = {
  listSessions: () => Promise<unknown>;
  readTrayIconEnabled?: () => boolean | Promise<boolean>;
  focusOrCreateMainWindow: () => void | Promise<void>;
  openSession: (sessionId: string) => void | Promise<void>;
  newSession: () => void | Promise<void>;
  openSettings: () => void | Promise<void>;
};

export type SyncStatusTrayOptions = {
  /** Pre-fetched session list shared with other OS quick menus to avoid duplicate RPCs. */
  sessions?: readonly SessionListItem[];
  /** Known `trayIcon` preference from an already-loaded config snapshot. */
  trayIconEnabled?: boolean;
};

let tray: Tray | undefined;
let currentTrayIconPath: string | undefined;
let nativeThemeListenerAttached = false;
let depsStore: StatusTrayDeps | undefined;
let syncInFlight: Promise<void> | undefined;
/** True after quit; an in-flight sync must not ensureTray after awaiting. */
let disposed = false;
/** Incremented on dispose to invalidate stale syncs before they complete. */
let syncGeneration = 0;

function resolveCurrentTrayIconPath(): string | undefined {
  return resolveTrayIconPath({
    platform: process.platform,
    useDarkTaskbar: shouldUseDarkWindowsTaskbar(nativeTheme),
    searchDirs: [
      path.join(__dirname, "..", "..", "build", "tray"),
      path.join(process.cwd(), "build", "tray"),
    ],
  });
}

function createTrayImage(iconPath: string): NativeImage | string {
  const image = nativeImage.createFromPath(iconPath);
  if (process.platform === "darwin") {
    image.setTemplateImage(true);
  }
  return image.isEmpty() ? iconPath : image;
}

function handleNativeThemeUpdated(): void {
  if (disposed || process.platform !== "win32" || !tray) {
    return;
  }
  const nextIconPath = resolveCurrentTrayIconPath();
  if (!nextIconPath || nextIconPath === currentTrayIconPath) {
    return;
  }
  tray.setImage(createTrayImage(nextIconPath));
  currentTrayIconPath = nextIconPath;
}

export function buildTrayMenuTemplate(
  sessions: readonly SessionListItem[],
  deps: StatusTrayDeps,
): MenuItemConstructorOptions[] {
  const openSession = (sessionId: string) => {
    void deps.openSession(sessionId);
  };
  const recentItems = buildRecentSessionMenuItems(sessions, openSession);

  return [
    ...(recentItems.length > 0
      ? [
          {
            label: i18nHost.t("tray.recent"),
            enabled: false,
          },
          ...recentItems,
          { type: "separator" as const },
        ]
      : []),
    {
      label: i18nHost.t("tray.newThread"),
      click: () => {
        void deps.newSession();
      },
    },
    { type: "separator" },
    {
      label: i18nHost.t("tray.openApp"),
      click: () => {
        void deps.focusOrCreateMainWindow();
      },
    },
    {
      label: i18nHost.t("tray.settings"),
      click: () => {
        void deps.openSettings();
      },
    },
    {
      label: i18nHost.t("tray.quitApp"),
      click: () => {
        app.quit();
      },
    },
  ];
}

function buildTrayMenu(sessions: readonly SessionListItem[], deps: StatusTrayDeps): Menu {
  return Menu.buildFromTemplate(buildTrayMenuTemplate(sessions, deps));
}

function destroyTray(): void {
  if (nativeThemeListenerAttached) {
    nativeTheme.off("updated", handleNativeThemeUpdated);
    nativeThemeListenerAttached = false;
  }
  currentTrayIconPath = undefined;
  if (!tray) {
    return;
  }
  tray.destroy();
  tray = undefined;
}

function ensureTray(iconPath: string, menu: Menu): Tray {
  if (!tray) {
    tray = new Tray(createTrayImage(iconPath));
    currentTrayIconPath = iconPath;
    tray.setToolTip(i18nHost.t("tray.tooltip"));
    if (process.platform === "win32") {
      tray.on("click", () => {
        tray?.popUpContextMenu();
      });
      if (!nativeThemeListenerAttached) {
        nativeTheme.on("updated", handleNativeThemeUpdated);
        nativeThemeListenerAttached = true;
      }
    }
  } else {
    if (iconPath !== currentTrayIconPath) {
      tray.setImage(createTrayImage(iconPath));
      currentTrayIconPath = iconPath;
    }
    tray.setToolTip(i18nHost.t("tray.tooltip"));
  }
  tray.setContextMenu(menu);
  return tray;
}

function isSyncStale(generation: number): boolean {
  return disposed || generation !== syncGeneration;
}

async function syncStatusTrayUnlocked(
  deps: StatusTrayDeps,
  generation: number,
  options?: SyncStatusTrayOptions,
): Promise<void> {
  if (isSyncStale(generation)) {
    return;
  }
  if (process.platform !== "darwin" && process.platform !== "win32") {
    destroyTray();
    return;
  }

  let enabled = true;
  if (options?.trayIconEnabled !== undefined) {
    enabled = options.trayIconEnabled;
  } else if (deps.readTrayIconEnabled) {
    try {
      enabled = (await deps.readTrayIconEnabled()) !== false;
    } catch (error) {
      console.warn("[spirit-desktop] status tray readTrayIconEnabled failed:", error);
    }
  } else {
    try {
      const config = await loadConfig();
      enabled = config.trayIcon !== false;
    } catch (error) {
      console.warn("[spirit-desktop] status tray loadConfig failed:", error);
    }
  }

  if (isSyncStale(generation)) {
    return;
  }

  if (!enabled) {
    destroyTray();
    return;
  }

  const iconPath = resolveCurrentTrayIconPath();
  if (!iconPath) {
    console.warn("[spirit-desktop] status tray icon missing under build/tray");
    destroyTray();
    return;
  }

  let sessions: readonly SessionListItem[] = [];
  if (options?.sessions !== undefined) {
    sessions = options.sessions;
  } else {
    try {
      const listed = await deps.listSessions();
      sessions = Array.isArray(listed) ? (listed as SessionListItem[]) : [];
    } catch (error) {
      console.warn("[spirit-desktop] status tray listSessions failed:", error);
    }
  }

  if (isSyncStale(generation)) {
    return;
  }

  const menu = buildTrayMenu(sessions, deps);
  ensureTray(iconPath, menu);
}

export function bindStatusTrayDeps(deps: StatusTrayDeps): void {
  if (disposed) {
    return;
  }
  depsStore = deps;
}

export async function syncStatusTray(
  deps?: StatusTrayDeps,
  options?: SyncStatusTrayOptions,
): Promise<void> {
  if (disposed) {
    return;
  }
  const resolved = deps ?? depsStore;
  if (!resolved) {
    return;
  }
  depsStore = resolved;
  if (syncInFlight) {
    await syncInFlight;
  }
  if (disposed) {
    return;
  }
  const generation = syncGeneration;
  syncInFlight = syncStatusTrayUnlocked(resolved, generation, options).finally(() => {
    syncInFlight = undefined;
  });
  await syncInFlight;
}

export function disposeStatusTray(): void {
  disposed = true;
  syncGeneration += 1;
  destroyTray();
  depsStore = undefined;
}
