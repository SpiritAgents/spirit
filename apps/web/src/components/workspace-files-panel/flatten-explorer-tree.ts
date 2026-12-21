import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import {
  collapseWorkspaceExplorerDirChain,
  isWorkspaceExplorerCollapsedDirOpen,
  joinExplorerRel,
} from "@/lib/workspace-explorer-dir-collapse";
import type { WorkspaceExplorerEntry } from "@spiritagent/api/types";

import { fileBasename } from "./helpers";
import type { CreatingEntryState, DirCacheEntry } from "./types";

export type ExplorerVirtualEntryRow = {
  kind: "entry";
  key: string;
  tabStopId: string;
  entry: WorkspaceExplorerEntry;
  childRel: string;
  dirRel: string;
  parentDirRel: string;
  depth: number;
  isDir: boolean;
  open: boolean;
  chainRels: readonly string[];
  displayName: string;
  target: WorkspaceExplorerContextTarget;
  parentTabStopId: string | null;
  firstChildTabStopId: string | null;
  ariaPosInSet: number;
  ariaSetSize: number;
};

export type ExplorerVirtualCreateRow = {
  kind: "create";
  key: string;
  parentDirRel: string;
  depth: number;
  createKind: CreatingEntryState["kind"];
};

export type ExplorerVirtualErrorRow = {
  kind: "dir-error";
  key: string;
  rel: string;
  parentDirRel: string;
  depth: number;
  message: string;
};

export type ExplorerVirtualRow =
  | ExplorerVirtualEntryRow
  | ExplorerVirtualCreateRow
  | ExplorerVirtualErrorRow;

export type FlattenExplorerTreeParams = {
  rootRel: string;
  rootDepth: number;
  cache: Readonly<Record<string, DirCacheEntry>>;
  expanded: Readonly<Record<string, boolean>>;
  creatingParentRel: string | null;
  creatingKind: CreatingEntryState["kind"] | null;
};

/**
 * Flattens the visible expanded explorer directory tree into a single ordered array for
 * virtualized rendering, preserving directory chain collapse, inline create placement,
 * parent/first-child keyboard navigation pointers, and ARIA tree set metadata.
 */
export function flattenExplorerTree({
  rootRel,
  rootDepth,
  cache,
  expanded,
  creatingParentRel,
  creatingKind,
}: FlattenExplorerTreeParams): ExplorerVirtualRow[] {
  const rows: ExplorerVirtualRow[] = [];

  const getReadyEntries = (relativePath: string): WorkspaceExplorerEntry[] | undefined => {
    const state = cache[relativePath];
    return state?.status === "ready" ? state.entries : undefined;
  };

  const visitDir = (
    rel: string,
    depth: number,
    parentTabStopId: string | null,
    parentRow: ExplorerVirtualEntryRow | null,
  ): void => {
    const state = cache[rel];
    if (!state || state.status === "loading") {
      return;
    }
    if (state.status === "error") {
      rows.push({
        kind: "dir-error",
        key: `error:${rel}`,
        rel,
        parentDirRel: rel,
        depth,
        message: state.message,
      });
      return;
    }

    const entries = state.entries;
    const creatingHereKind = creatingParentRel === rel ? creatingKind : null;
    const firstFileIndex =
      creatingHereKind === "file" ? entries.findIndex((entry) => entry.kind === "file") : -1;
    const ariaSetSize = entries.length;

    if (creatingHereKind === "dir") {
      rows.push({
        kind: "create",
        key: `create:${rel}:dir`,
        parentDirRel: rel,
        depth,
        createKind: "dir",
      });
    }

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (creatingHereKind === "file" && entry.kind === "file" && index === firstFileIndex) {
        rows.push({
          kind: "create",
          key: `create:${rel}:file`,
          parentDirRel: rel,
          depth,
          createKind: "file",
        });
      }

      const childRel = joinExplorerRel(rel, entry.name);
      const isDir = entry.kind === "dir";
      const collapsedDir = isDir
        ? collapseWorkspaceExplorerDirChain(childRel, entry.name, getReadyEntries)
        : null;
      const dirRel = collapsedDir?.leafRel ?? childRel;
      const open =
        isDir &&
        collapsedDir !== null &&
        isWorkspaceExplorerCollapsedDirOpen(collapsedDir.chainRels, expanded);
      const chainRels = collapsedDir?.chainRels ?? [dirRel];
      const displayName = collapsedDir?.displayName ?? entry.name;
      const tabStopId = `entry:${dirRel}`;

      const row: ExplorerVirtualEntryRow = {
        kind: "entry",
        key: `entry:${childRel}`,
        tabStopId,
        entry,
        childRel,
        dirRel,
        parentDirRel: rel,
        depth,
        isDir,
        open,
        chainRels,
        displayName,
        target: {
          relativePath: dirRel,
          kind: entry.kind,
          name: isDir ? fileBasename(dirRel) : entry.name,
        },
        parentTabStopId,
        firstChildTabStopId: null,
        ariaPosInSet: index + 1,
        ariaSetSize,
      };

      if (parentRow !== null && parentRow.firstChildTabStopId === null) {
        parentRow.firstChildTabStopId = tabStopId;
      }

      rows.push(row);

      if (isDir && open) {
        visitDir(dirRel, depth + 1, tabStopId, row);
      }
    }

    if (creatingHereKind === "file" && firstFileIndex === -1) {
      rows.push({
        kind: "create",
        key: `create:${rel}:file`,
        parentDirRel: rel,
        depth,
        createKind: "file",
      });
    }
  };

  visitDir(rootRel, rootDepth, null, null);
  return rows;
}
