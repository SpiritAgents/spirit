import { Menu, app } from "electron";

import type { SessionListItem } from "@spiritagent/api/types";

import { buildRecentSessionMenuItems } from "./session-menu-items.js";

export type MacOSDockMenuDeps = {
  listSessions: () => Promise<unknown>;
  openSession: (sessionId: string) => void | Promise<void>;
};

export type SyncMacOSDockMenuOptions = {
  /** Pre-fetched session list shared with other OS quick menus to avoid duplicate RPCs. */
  sessions?: readonly SessionListItem[];
};

let depsStore: MacOSDockMenuDeps | undefined;
let syncInFlight: Promise<void> | undefined;
let disposed = false;
let syncGeneration = 0;

function isSyncStale(generation: number): boolean {
  return disposed || generation !== syncGeneration;
}

function buildDockMenu(sessions: readonly SessionListItem[], deps: MacOSDockMenuDeps): Menu {
  const openSession = (sessionId: string) => {
    void deps.openSession(sessionId);
  };
  // Inserted between the system "Window" list and "Options"; the system already adds
  // separators around that section, so do not wrap it in another separator.
  return Menu.buildFromTemplate(buildRecentSessionMenuItems(sessions, openSession));
}

async function syncMacOSDockMenuUnlocked(
  deps: MacOSDockMenuDeps,
  generation: number,
  options?: SyncMacOSDockMenuOptions,
): Promise<void> {
  if (isSyncStale(generation)) {
    return;
  }
  if (process.platform !== "darwin" || !app.dock) {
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
      console.warn("[spirit-desktop] dock menu listSessions failed:", error);
    }
  }

  if (isSyncStale(generation)) {
    return;
  }

  app.dock.setMenu(buildDockMenu(sessions, deps));
}

export function bindMacOSDockMenuDeps(deps: MacOSDockMenuDeps): void {
  if (disposed) {
    return;
  }
  depsStore = deps;
}

export async function syncMacOSDockMenu(
  deps?: MacOSDockMenuDeps,
  options?: SyncMacOSDockMenuOptions,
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
  syncInFlight = syncMacOSDockMenuUnlocked(resolved, generation, options).finally(() => {
    syncInFlight = undefined;
  });
  await syncInFlight;
}

export function disposeMacOSDockMenu(): void {
  disposed = true;
  syncGeneration += 1;
  depsStore = undefined;
  if (process.platform === "darwin" && app.dock) {
    app.dock.setMenu(Menu.buildFromTemplate([]));
  }
}
