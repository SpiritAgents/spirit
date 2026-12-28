import { isElectronHostBridgeAvailable } from "@/adapters/electron";
import {
  collectPaneSessionIds,
  countPanes,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import { readStorageItem, removeStorageItem, writeStorageItem } from "@/lib/safe-storage";

const SESSION_SPLIT_BINDINGS_STORAGE_KEY = "spirit-desktop-session-split-bindings-v3";

/** Each browser tab has its own layouts; the desktop app keeps them across restarts. */
function storageArea() {
  return isElectronHostBridgeAvailable() ? "localStorage" : "sessionStorage";
}

function readBindingMap(): Record<string, SplitLayoutNode> {
  const raw = readStorageItem(SESSION_SPLIT_BINDINGS_STORAGE_KEY, storageArea());
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, SplitLayoutNode>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeBindingMap(map: Record<string, SplitLayoutNode>): void {
  if (Object.keys(map).length === 0) {
    removeStorageItem(SESSION_SPLIT_BINDINGS_STORAGE_KEY, storageArea());
    return;
  }
  writeStorageItem(SESSION_SPLIT_BINDINGS_STORAGE_KEY, JSON.stringify(map), storageArea());
}

export function readSessionSplitBinding(sessionId: string): SplitLayoutNode | null {
  const layout = readBindingMap()[sessionId];
  if (!layout || countPanes(layout) <= 1) {
    return null;
  }
  return layout;
}

/**
 * Remembers the layout under each of its sessions. A workspace's empty draft is reused for
 * every new conversation, so `isForegroundDraft` sessions get no entry of their own.
 */
export function persistSessionSplitBinding(
  layout: SplitLayoutNode,
  isForegroundDraft: (sessionId: string) => boolean,
): void {
  if (countPanes(layout) <= 1) {
    return;
  }
  const map = readBindingMap();
  for (const sessionId of collectPaneSessionIds(layout)) {
    if (isForegroundDraft(sessionId)) {
      delete map[sessionId];
    } else {
      map[sessionId] = layout;
    }
  }
  writeBindingMap(map);
}

export function clearSessionSplitBindings(sessionIds: readonly string[]): void {
  if (sessionIds.length === 0) {
    return;
  }
  const map = readBindingMap();
  let changed = false;
  for (const sessionId of sessionIds) {
    if (map[sessionId]) {
      delete map[sessionId];
      changed = true;
    }
  }
  if (changed) {
    writeBindingMap(map);
  }
}
