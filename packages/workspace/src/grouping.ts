export type SessionWorkLocation = "local" | "worktree";

export const SPIRIT_WORKTREE_PATH_PATTERN = /^(.+)\.worktrees\/[^/]+$/u;

export function normalizeWorkspacePathForMatch(workspaceRoot: string): string {
  const normalized = workspaceRoot.trim().replace(/\\/gu, "/");
  if (!normalized) {
    return "";
  }
  if (/^\/+$/u.test(normalized)) {
    return "/";
  }
  if (/^[a-zA-Z]:\/+$/u.test(normalized)) {
    return `${normalized.slice(0, 2)}/`;
  }
  return normalized.replace(/\/+$/u, "");
}

/**
 * Browser-safe workspace grouping resolver.
 * Maps a linked Spirit worktree path (`<repo>.worktrees/<name>`) back to its
 * primary repository root string without relying on Node builtins.
 */
export function resolveWorkspaceGroupingRoot(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim();
  const asPosix = normalizeWorkspacePathForMatch(trimmed);
  const match = asPosix.match(SPIRIT_WORKTREE_PATH_PATTERN);
  if (match?.[1]) {
    return match[1];
  }
  return asPosix || trimmed;
}

export function isSpiritWorktreeWorkspaceRoot(workspaceRoot: string): boolean {
  const asPosix = normalizeWorkspacePathForMatch(workspaceRoot);
  return SPIRIT_WORKTREE_PATH_PATTERN.test(asPosix);
}

export function resolveSessionWorkLocation(workspaceRoot: string): SessionWorkLocation {
  return isSpiritWorktreeWorkspaceRoot(workspaceRoot) ? "worktree" : "local";
}
