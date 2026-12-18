import type { ExtensionPageLocation } from "@/lib/extension-navigation";
import type { SettingsSidebarTab } from "@/components/thread-sidebar";

export type AppNavigationHistoryEntry =
  | {
      surface: "conversation";
      /** Persisted session ID, or `null` for an empty / New Thread conversation. */
      sessionId: string | null;
    }
  | ({ surface: "extension-page" } & ExtensionPageLocation)
  | {
      surface: "marketplace";
      /** Extension ID when viewing a detail page, or `null` for the Extensions list. */
      extensionId: string | null;
    }
  | {
      surface: "settings";
      settingsTab: SettingsSidebarTab;
      extensionSettingsId: string | null;
    };

export type AppNavigationHistoryState = {
  entries: readonly AppNavigationHistoryEntry[];
  /** Current position in `entries`, or `-1` before the initial location is recorded. */
  index: number;
};

export type AppNavigationHistoryDirection = "back" | "forward";

export const DEFAULT_MAX_NAVIGATION_HISTORY_ENTRIES = 100;

export function createEmptyNavigationHistory(): AppNavigationHistoryState {
  return { entries: [], index: -1 };
}

export function areNavigationHistoryEntriesEqual(
  a: AppNavigationHistoryEntry,
  b: AppNavigationHistoryEntry,
): boolean {
  if (a.surface !== b.surface) {
    return false;
  }
  switch (a.surface) {
    case "conversation":
      return b.surface === "conversation" && a.sessionId === b.sessionId;
    case "extension-page":
      return (
        b.surface === "extension-page" &&
        a.extensionId === b.extensionId &&
        a.contributionId === b.contributionId &&
        a.route === b.route
      );
    case "marketplace":
      return b.surface === "marketplace" && a.extensionId === b.extensionId;
    case "settings":
      if (b.surface !== "settings") {
        return false;
      }
      if (a.extensionSettingsId !== null || b.extensionSettingsId !== null) {
        return a.extensionSettingsId === b.extensionSettingsId;
      }
      return a.settingsTab === b.settingsTab;
  }
}

export function canGoBack(state: AppNavigationHistoryState): boolean {
  return state.index > 0;
}

export function canGoForward(state: AppNavigationHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

export function getCurrentNavigationHistoryEntry(
  state: AppNavigationHistoryState,
): AppNavigationHistoryEntry | null {
  if (state.index < 0 || state.index >= state.entries.length) {
    return null;
  }
  return state.entries[state.index] ?? null;
}

export function pushNavigationHistory(
  state: AppNavigationHistoryState,
  entry: AppNavigationHistoryEntry,
  maxEntries = DEFAULT_MAX_NAVIGATION_HISTORY_ENTRIES,
): AppNavigationHistoryState {
  const limit = Math.max(1, maxEntries);
  if (state.index < 0 || state.entries.length === 0) {
    return { entries: [entry], index: 0 };
  }
  const current = state.entries[state.index];
  if (current && areNavigationHistoryEntriesEqual(current, entry)) {
    return state;
  }
  const base = state.entries.slice(0, state.index + 1);
  base.push(entry);
  const trimmed = base.length > limit ? base.slice(base.length - limit) : base;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

function collapseAdjacentDuplicates(
  entries: readonly AppNavigationHistoryEntry[],
  index: number,
): AppNavigationHistoryState {
  if (entries.length === 0) {
    return createEmptyNavigationHistory();
  }
  const collapsed: AppNavigationHistoryEntry[] = [];
  let nextIndex = -1;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const prev = collapsed[collapsed.length - 1];
    if (prev && areNavigationHistoryEntriesEqual(prev, entry)) {
      if (i === index) {
        nextIndex = collapsed.length - 1;
      }
      continue;
    }
    if (i === index) {
      nextIndex = collapsed.length;
    }
    collapsed.push(entry);
  }
  if (nextIndex < 0) {
    nextIndex = Math.min(Math.max(index, 0), collapsed.length - 1);
  }
  return { entries: collapsed, index: nextIndex };
}

export function replaceCurrentNavigationHistoryEntry(
  state: AppNavigationHistoryState,
  entry: AppNavigationHistoryEntry,
): AppNavigationHistoryState {
  if (state.index < 0 || state.entries.length === 0) {
    return { entries: [entry], index: 0 };
  }
  const current = state.entries[state.index];
  if (current && areNavigationHistoryEntriesEqual(current, entry)) {
    return state;
  }
  const nextEntries = state.entries.slice();
  nextEntries[state.index] = entry;
  return collapseAdjacentDuplicates(nextEntries, state.index);
}

export function stepNavigationHistory(
  state: AppNavigationHistoryState,
  direction: AppNavigationHistoryDirection,
): { state: AppNavigationHistoryState; target: AppNavigationHistoryEntry } | null {
  if (direction === "back") {
    if (!canGoBack(state)) {
      return null;
    }
    const nextIndex = state.index - 1;
    const target = state.entries[nextIndex];
    if (!target) {
      return null;
    }
    return {
      state: { entries: state.entries, index: nextIndex },
      target,
    };
  }
  if (!canGoForward(state)) {
    return null;
  }
  const nextIndex = state.index + 1;
  const target = state.entries[nextIndex];
  if (!target) {
    return null;
  }
  return {
    state: { entries: state.entries, index: nextIndex },
    target,
  };
}

export function pruneNavigationHistory(
  state: AppNavigationHistoryState,
  shouldKeep: (entry: AppNavigationHistoryEntry) => boolean,
): AppNavigationHistoryState {
  if (state.entries.length === 0) {
    return state;
  }
  let removedAny = false;
  const kept: AppNavigationHistoryEntry[] = [];
  let nextIndex = -1;

  for (let i = 0; i < state.entries.length; i += 1) {
    const entry = state.entries[i]!;
    if (!shouldKeep(entry)) {
      removedAny = true;
      continue;
    }
    if (i <= state.index) {
      nextIndex = kept.length;
    }
    kept.push(entry);
  }

  if (!removedAny) {
    return state;
  }
  if (kept.length === 0) {
    return createEmptyNavigationHistory();
  }
  if (nextIndex < 0) {
    nextIndex = 0;
  }
  return collapseAdjacentDuplicates(kept, nextIndex);
}
