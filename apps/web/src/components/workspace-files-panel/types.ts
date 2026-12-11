import type { WorkspaceExplorerEntry } from "@spiritagent/api/types";

export type DirCacheEntry =
  | { status: "loading" }
  | { status: "ready"; entries: WorkspaceExplorerEntry[] }
  | { status: "error"; message: string };

export type PendingMoveTarget = {
  sourceRelativePath: string;
  sourceName: string;
  targetDirectoryRel: string;
  targetDirectoryLabel: string;
};

export type CreatingEntryState = {
  parentRel: string;
  kind: "file" | "dir";
  value: string;
  error: string;
};
