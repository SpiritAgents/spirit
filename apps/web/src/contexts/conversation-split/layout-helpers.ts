import {
  closePane,
  collectPaneSessionIds,
  countPanes,
  createSinglePaneLayout,
  findDuplicateSessionIdLeaves,
  findWorkspaceToolsAnchorPaneId,
  splitPaneAt,
  splitPaneAtZone,
  updateLeafSessionId,
  type PaneRepositionZone,
  type SplitDirection,
  type SplitLayoutLeafNode,
  type SplitLayoutNode,
} from "@/lib/conversation-split-layout";
import { isForegroundDraftSession } from "@/lib/pane-desktop-snapshot";
import { persistSessionSplitBinding, readSessionSplitBinding } from "@/lib/session-split-binding";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export function layoutIncludesSessionId(layout: SplitLayoutNode, sessionId: string): boolean {
  return collectPaneSessionIds(layout).some((entry) => entry === sessionId);
}

/**
 * Strips any duplicate-session leaves from a layout tree so every pane always references a unique
 * session ID. Used at restoration boundaries (e.g. persisted bindings) to uphold the uniqueness
 * invariant before a layout ever enters state.
 */
export function deduplicateLayoutSessionIds(layout: SplitLayoutNode): SplitLayoutNode {
  const duplicates = findDuplicateSessionIdLeaves(layout);
  if (duplicates.length === 0) {
    return layout;
  }
  let sanitized: SplitLayoutNode = layout;
  for (const duplicate of duplicates) {
    const pruned = closePane(sanitized, duplicate.paneId);
    if (pruned) {
      sanitized = pruned;
    }
  }
  return sanitized;
}

/**
 * Inserts a new leaf via directional split only if its `sessionId` is not already present in
 * `layout`. Returns `null` if inserting the leaf would violate pane session uniqueness.
 */
export function splitPaneWithUniqueSession(
  layout: SplitLayoutNode,
  targetPaneId: string,
  direction: SplitDirection,
  newLeaf: SplitLayoutLeafNode,
): SplitLayoutNode | null {
  if (layoutIncludesSessionId(layout, newLeaf.sessionId)) {
    return null;
  }
  return splitPaneAt(layout, targetPaneId, direction, newLeaf);
}

/**
 * Inserts a new leaf at a drop zone only if its `sessionId` is not already present in `layout`.
 * Returns `null` if inserting the leaf would violate pane session uniqueness.
 */
export function splitPaneAtZoneWithUniqueSession(
  layout: SplitLayoutNode,
  targetPaneId: string,
  zone: PaneRepositionZone,
  newLeaf: SplitLayoutLeafNode,
): SplitLayoutNode | null {
  if (layoutIncludesSessionId(layout, newLeaf.sessionId)) {
    return null;
  }
  return splitPaneAtZone(layout, targetPaneId, zone, newLeaf);
}

/** The remembered layout of a session, sanitized to enforce unique pane sessions. A reused empty draft starts without one. */
export function readBindingForSession(
  sessionId: string,
  snapshot: DesktopSnapshot | null,
): SplitLayoutNode | null {
  if (isForegroundDraftSession(snapshot, sessionId)) {
    return null;
  }
  const raw = readSessionSplitBinding(sessionId);
  if (!raw) {
    return null;
  }
  const sanitized = deduplicateLayoutSessionIds(raw);
  return countPanes(sanitized) > 1 ? sanitized : null;
}

export function persistBinding(
  layout: SplitLayoutNode,
  snapshotRef: { readonly current: DesktopSnapshot | null },
): void {
  const sanitized = deduplicateLayoutSessionIds(layout);
  if (countPanes(sanitized) <= 1) {
    return;
  }
  persistSessionSplitBinding(sanitized, (sessionId) =>
    isForegroundDraftSession(snapshotRef.current, sessionId),
  );
}

export function resolveLayoutForActiveSession(
  activeSessionId: string,
  current: SplitLayoutNode | null,
  rootPaneId: string,
  snapshot: DesktopSnapshot | null,
): SplitLayoutNode {
  if (current && countPanes(current) > 1) {
    // Must first check whether the session is already in the current layout; otherwise clicking the empty-session anchor pane would wrongly collapse it to a single pane because it shows the foreground draft
    if (layoutIncludesSessionId(current, activeSessionId)) {
      return current;
    }

    if (isForegroundDraftSession(snapshot, activeSessionId)) {
      return createSinglePaneLayout(rootPaneId, activeSessionId);
    }
  }

  const binding = readBindingForSession(activeSessionId, snapshot);

  if (binding && countPanes(binding) > 1) {
    return binding;
  }

  if (!current) {
    return createSinglePaneLayout(rootPaneId, activeSessionId);
  }

  if (countPanes(current) === 1) {
    const anchorPaneId = findWorkspaceToolsAnchorPaneId(current);
    return updateLeafSessionId(current, anchorPaneId, activeSessionId);
  }

  return createSinglePaneLayout(rootPaneId, activeSessionId);
}

export function computeLayoutDecision(
  current: SplitLayoutNode | null,
  activeSessionId: string,
  snapshot: DesktopSnapshot | null,
): string {
  const binding = readBindingForSession(activeSessionId, snapshot);

  if (!current) {
    return binding ? "restore-binding" : "init-single";
  }

  if (countPanes(current) > 1 && layoutIncludesSessionId(current, activeSessionId)) {
    return "keep-split-in-group";
  }

  if (countPanes(current) > 1) {
    return binding ? "restore-binding" : "collapse-external-nav";
  }

  if (binding) {
    return "restore-binding";
  }

  if (countPanes(current) === 1) {
    return "sync-single-pane";
  }

  return "collapse-single";
}
