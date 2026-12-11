import { normalizeWorkspaceEntryRel } from "./workspace-entry-path-sync.js";
import type { WorkspaceContentInvalidation } from "@spiritagent/api/types";

export function workspaceContentInvalidationTouchesPath(
  invalidation: Pick<WorkspaceContentInvalidation, "paths" | "reason">,
  relativePath: string,
): boolean {
  if (invalidation.paths.length === 0) {
    return invalidation.reason === "git-working-tree";
  }
  const rel = normalizeWorkspaceEntryRel(relativePath);
  return invalidation.paths.some((entry) => normalizeWorkspaceEntryRel(entry) === rel);
}
