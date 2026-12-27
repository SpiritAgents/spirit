/* Path helpers for composer chips. The directory-predicate pair mirrors
 * `@spiritagent/api/workspace-file-reference-query` (the write-time source of truth);
 * keep the suffix semantics aligned with it. */

/** Directory references carry a trailing `/` (the workspace reference query convention). */
export function isWorkspaceReferenceDirectoryPath(path: string): boolean {
  return path.endsWith("/") && path.length > 1;
}

export function normalizeWorkspaceReferenceDirectoryPath(path: string): string {
  return path.replace(/\/+$/u, "");
}

export { workspaceFileBasename } from "../rendering/file-picker-path.js";
