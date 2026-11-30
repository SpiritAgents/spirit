import {
  collectPaneSessionPaths,
  countPanes,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";

// v2: bindings are keyed by session ID.
const SESSION_SPLIT_BINDINGS_STORAGE_KEY = "spirit-desktop-session-split-bindings-v2";

function readBindingMap(): Record<string, SplitLayoutNode> {
  try {
    if (typeof localStorage === "undefined") {
      return {};
    }
    const raw = localStorage.getItem(SESSION_SPLIT_BINDINGS_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Record<string, SplitLayoutNode>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeBindingMap(map: Record<string, SplitLayoutNode>): void {
  try {
    if (typeof localStorage === "undefined") {
      return;
    }
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(SESSION_SPLIT_BINDINGS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(SESSION_SPLIT_BINDINGS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function summarizeSessionSplitBindings(): Array<{
  key: string;
  paneCount: number;
  paths: string[];
}> {
  const map = readBindingMap();
  return Object.entries(map).map(([key, layout]) => ({
    key,
    paneCount: countPanes(layout),
    paths: collectPaneSessionPaths(layout),
  }));
}

export function readSessionSplitBinding(sessionPath: string): SplitLayoutNode | null {
  const layout = readBindingMap()[sessionPath];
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
  isForegroundDraft: (sessionPath: string) => boolean,
): void {
  if (countPanes(layout) <= 1) {
    return;
  }
  const map = readBindingMap();
  for (const path of collectPaneSessionPaths(layout)) {
    if (isForegroundDraft(path)) {
      delete map[path];
    } else {
      map[path] = layout;
    }
  }
  writeBindingMap(map);
}

export function clearSessionSplitBindings(sessionPaths: readonly string[]): void {
  if (sessionPaths.length === 0) {
    return;
  }
  const map = readBindingMap();
  let changed = false;
  for (const sessionPath of sessionPaths) {
    if (map[sessionPath]) {
      delete map[sessionPath];
      changed = true;
    }
  }
  if (changed) {
    writeBindingMap(map);
  }
}
