import type {
  DesktopGitSnapshot,
  WorkspaceContentInvalidation,
  WorkspaceContentInvalidationReason,
} from "@spiritagent/api/types";

export function toWorkspaceRelativePosixPath(
  workspaceRoot: string,
  resolvedPath: string,
): string | null {
  const root = workspaceRoot.replace(/[/\\]+$/, "").replace(/\\/g, "/");
  const resolved = resolvedPath.replace(/\\/g, "/");
  if (!root || !resolved) {
    return null;
  }
  if (resolved === root) {
    return "";
  }
  const prefix = `${root}/`;
  if (!resolved.startsWith(prefix)) {
    return null;
  }
  return resolved.slice(prefix.length);
}

export function gitWorkingTreeFingerprint(
  git: Pick<
    DesktopGitSnapshot,
    "hasChanges" | "workingTreeLineDelta" | "branch" | "aheadCount" | "behindCount"
  >,
): string {
  return JSON.stringify({
    hasChanges: git.hasChanges,
    workingTreeLineDelta: git.workingTreeLineDelta ?? null,
    branch: git.branch ?? "",
    aheadCount: git.aheadCount,
    behindCount: git.behindCount,
  });
}

export function nextWorkspaceContentInvalidation(
  current: WorkspaceContentInvalidation | undefined,
  paths: readonly string[],
  reason: WorkspaceContentInvalidationReason,
): WorkspaceContentInvalidation {
  return {
    revision: (current?.revision ?? 0) + 1,
    paths: [...paths],
    reason,
  };
}
