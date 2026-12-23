import i18n from "@/lib/i18n";
import { resolveWorkspaceGroupingRoot } from "@spiritagent/ui/workspace-grouping";
import type { SessionListItem } from "@spiritagent/api/types";

import type { SessionWorkspaceGroup } from "./types";

export const SIDEBAR_SESSION_PAGE_SIZE = 10;

export function describeRenameError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toForwardLowerPath(value: string): string {
  const normalized = value.includes("\\") ? value.replace(/\\/g, "/") : value;
  return normalized.toLowerCase();
}

function stripTrailingSeparators(value: string): string {
  let end = value.length;
  while (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code === 47 || code === 92) {
      end -= 1;
    } else {
      break;
    }
  }
  return end === value.length ? value : value.slice(0, end);
}

export function samePath(a: string, b: string): boolean {
  return toForwardLowerPath(a) === toForwardLowerPath(b);
}

export function normalizePath(value: string): string {
  return toForwardLowerPath(stripTrailingSeparators(value));
}

export function deriveWorkspaceLabel(workspaceRoot: string | null | undefined): string {
  const trimmed = workspaceRoot?.trim();
  if (!trimmed) {
    return i18n.t("threadSidebar.currentWorkspace");
  }
  const stripped = stripTrailingSeparators(trimmed);
  const normalized = stripped.includes("\\") ? stripped.replace(/\\/g, "/") : stripped;
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized;
}

export function partitionPinnedSessions(sessions: SessionListItem[]): {
  pinnedSessions: SessionListItem[];
  unpinnedSessions: SessionListItem[];
} {
  const pinned: SessionListItem[] = [];
  const unpinned: SessionListItem[] = [];
  for (const session of sessions) {
    if (typeof session.pinnedAtUnixMs === "number") {
      pinned.push(session);
    } else {
      unpinned.push(session);
    }
  }
  pinned.sort((left, right) => {
    const pinnedOrder = (right.pinnedAtUnixMs ?? 0) - (left.pinnedAtUnixMs ?? 0);
    if (pinnedOrder !== 0) {
      return pinnedOrder;
    }
    return right.modifiedAtUnixMs - left.modifiedAtUnixMs;
  });
  return { pinnedSessions: pinned, unpinnedSessions: unpinned };
}

export function buildWorkspaceGroups(
  sessions: SessionListItem[],
  workspaceRoot: string | null | undefined,
): SessionWorkspaceGroup[] {
  const currentWorkspaceRoot = workspaceRoot?.trim() || null;
  const groups = new Map<string, SessionWorkspaceGroup>();
  const resolvedRootCache = new Map<string, { groupingRoot: string; id: string }>();

  for (const session of sessions) {
    const rootPath = session.workspaceRoot?.trim() || currentWorkspaceRoot;
    if (!rootPath) {
      continue;
    }

    let resolved = resolvedRootCache.get(rootPath);
    if (!resolved) {
      const groupingRoot = resolveWorkspaceGroupingRoot(rootPath);
      resolved = { groupingRoot, id: normalizePath(groupingRoot) };
      resolvedRootCache.set(rootPath, resolved);
    }

    const existing = groups.get(resolved.id);
    if (existing) {
      existing.sessions.push(session);
      existing.latestModifiedAtUnixMs = Math.max(
        existing.latestModifiedAtUnixMs,
        session.modifiedAtUnixMs,
      );
      continue;
    }

    groups.set(resolved.id, {
      id: resolved.id,
      label: deriveWorkspaceLabel(resolved.groupingRoot),
      rootPath: resolved.groupingRoot,
      sessions: [session],
      latestModifiedAtUnixMs: session.modifiedAtUnixMs,
    });
  }

  return [...groups.values()].sort(
    (left, right) => right.latestModifiedAtUnixMs - left.latestModifiedAtUnixMs,
  );
}

export function isNoWorkspaceSession(session: SessionListItem, homeDirectory: string): boolean {
  const root = session.workspaceRoot?.trim();
  if (!root) {
    return true;
  }
  return samePath(root, homeDirectory);
}

/** Name of the sidebar group a session belongs to; null when it has no workspace. */
export function sessionWorkspaceLabel(
  session: SessionListItem,
  homeDirectory: string | null,
): string | null {
  return isNoWorkspaceSession(session, homeDirectory?.trim() ?? "")
    ? null
    : deriveWorkspaceLabel(resolveWorkspaceGroupingRoot(session.workspaceRoot));
}

export function partitionSessionsForSidebar(
  sessions: SessionListItem[],
  homeDirectory: string | null | undefined,
): { bound: SessionListItem[]; unbound: SessionListItem[] } {
  const home = homeDirectory?.trim();
  if (!home) {
    return { bound: sessions, unbound: [] };
  }
  const normalizedHome = toForwardLowerPath(home);
  const bound: SessionListItem[] = [];
  const unbound: SessionListItem[] = [];
  for (const session of sessions) {
    const root = session.workspaceRoot?.trim();
    if (!root || toForwardLowerPath(root) === normalizedHome) {
      unbound.push(session);
    } else {
      bound.push(session);
    }
  }
  return { bound, unbound };
}

export function sortSessionsByModified(sessions: SessionListItem[]): SessionListItem[] {
  return [...sessions].sort((left, right) => right.modifiedAtUnixMs - left.modifiedAtUnixMs);
}

export function visibleCountForSessionIndex(index: number): number {
  if (index < 0) {
    return SIDEBAR_SESSION_PAGE_SIZE;
  }
  return Math.ceil((index + 1) / SIDEBAR_SESSION_PAGE_SIZE) * SIDEBAR_SESSION_PAGE_SIZE;
}
