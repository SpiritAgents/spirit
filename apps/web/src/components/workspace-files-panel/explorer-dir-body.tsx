import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Fragment, useEffect, type DragEvent } from "react";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import {
  collapseWorkspaceExplorerDirChain,
  collectWorkspaceExplorerDirCollapsePrefetchRels,
  isWorkspaceExplorerCollapsedDirOpen,
  joinExplorerRel,
} from "@/lib/workspace-explorer-dir-collapse";
import type { WorkspaceExplorerEntry } from "@spiritagent/api/types";

import { ExplorerCreateRow } from "./explorer-create-row";
import { EXPLORER_ROW_LEADING_SPACER, ExplorerRow } from "./explorer-row";
import {
  EXPLORER_DIR_CHEVRON_CLASS,
  EXPLORER_ROW_ICON_CLASS,
  fileBasename,
  isDragLeaveForCurrentTarget,
  isExplorerFolderDropTarget,
  isExplorerListChromeDragTarget,
} from "./helpers";
import type { CreatingEntryState, DirCacheEntry } from "./types";

export type ExplorerDirBodyTreeView = {
  cache: Readonly<Record<string, DirCacheEntry>>;
  expanded: Readonly<Record<string, boolean>>;
  getExplorerDirEntries: (relativePath: string) => WorkspaceExplorerEntry[] | undefined;
  loadDir: (rel: string) => Promise<void>;
  fileRowSelected: (childRel: string) => boolean;
  directoryRowFocused: (dirRel: string) => boolean;
};

export type ExplorerDirBodyEditingView = {
  creatingEntry: CreatingEntryState | null;
  handleCreateValueChange: (value: string) => void;
  handleCreateCommit: () => Promise<void>;
  handleCreateCancel: () => void;
  renamingPath: string | null;
  renameValue: string;
  renameError: string;
  setRenameValue: (value: string) => void;
  handleRenameCommit: () => Promise<void>;
  handleRenameCancel: () => void;
};

export type ExplorerDirBodyDragView = {
  dragEnabled: boolean;
  dragOverDirectory: string | null;
  handleClearDragOverDirectory: (directoryRel: string) => void;
  handleDragStart: (
    event: DragEvent<HTMLButtonElement>,
    target: WorkspaceExplorerContextTarget,
  ) => void;
  handleDirectoryDragOver: (event: DragEvent<HTMLElement>, directoryRel: string) => void;
  handleDirectoryDrop: (event: DragEvent<HTMLElement>, targetDirectoryRel: string) => void;
};

export type ExplorerDirBodyProps = {
  rel: string;
  depth: number;
  tree: ExplorerDirBodyTreeView;
  editing: ExplorerDirBodyEditingView;
  drag: ExplorerDirBodyDragView;
  onFileClick: (childRel: string) => void;
  onDirectoryClick: (dirRel: string, chainRels: readonly string[]) => void;
  onFocusRoot: () => void;
};

export function ExplorerDirBody({
  rel,
  depth,
  tree,
  editing,
  drag,
  onFileClick,
  onDirectoryClick,
  onFocusRoot,
}: ExplorerDirBodyProps) {
  const { cache, getExplorerDirEntries, loadDir } = tree;

  useEffect(() => {
    const dirState = cache[rel];
    if (!dirState || dirState.status !== "ready") {
      return;
    }
    for (const entry of dirState.entries) {
      if (entry.kind !== "dir") {
        continue;
      }
      const childRel = joinExplorerRel(rel, entry.name);
      for (const prefetchRel of collectWorkspaceExplorerDirCollapsePrefetchRels(
        childRel,
        getExplorerDirEntries,
      )) {
        if (cache[prefetchRel] === undefined) {
          queueMicrotask(() => void loadDir(prefetchRel));
        }
      }
    }
  }, [cache, getExplorerDirEntries, loadDir, rel]);

  const state = cache[rel];
  if (!state || state.status === "loading") {
    return null;
  }
  if (state.status === "error") {
    return <p className="py-1 ps-1 text-destructive/90">{state.message}</p>;
  }

  const firstFileIndex = state.entries.findIndex((entry) => entry.kind === "file");
  const creatingHere =
    editing.creatingEntry !== null && editing.creatingEntry.parentRel === rel
      ? editing.creatingEntry
      : null;

  const commitCreate = () => void editing.handleCreateCommit();
  const commitRename = () => void editing.handleRenameCommit();

  return (
    <div
      onDragOver={
        drag.dragEnabled
          ? (event) => {
              event.stopPropagation();
              if (
                isExplorerFolderDropTarget(event.target) ||
                isExplorerListChromeDragTarget(event.target)
              ) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                return;
              }
              drag.handleDirectoryDragOver(event, rel);
            }
          : undefined
      }
      onDragLeave={
        drag.dragEnabled
          ? (event) => {
              if (
                !isDragLeaveForCurrentTarget(event) ||
                isExplorerFolderDropTarget(event.relatedTarget)
              ) {
                return;
              }
              event.stopPropagation();
              drag.handleClearDragOverDirectory(rel);
            }
          : undefined
      }
      onDrop={
        drag.dragEnabled
          ? (event) => {
              event.stopPropagation();
              drag.handleDirectoryDrop(event, rel);
            }
          : undefined
      }
    >
      <ul className="list-none space-y-0.5 p-0">
        {creatingHere?.kind === "dir" ? (
          <ExplorerCreateRow
            depth={depth}
            kind="dir"
            value={creatingHere.value}
            error={creatingHere.error}
            onValueChange={editing.handleCreateValueChange}
            onCommit={commitCreate}
            onCancel={editing.handleCreateCancel}
          />
        ) : null}
        {state.entries.map((entry, index) => {
          const childRel = joinExplorerRel(rel, entry.name);
          const isDir = entry.kind === "dir";
          const showFileCreateBefore =
            creatingHere?.kind === "file" && entry.kind === "file" && index === firstFileIndex;
          const fileCreateRow = showFileCreateBefore ? (
            <ExplorerCreateRow
              key="__creating-file__"
              depth={depth}
              kind="file"
              value={creatingHere.value}
              error={creatingHere.error}
              onValueChange={editing.handleCreateValueChange}
              onCommit={commitCreate}
              onCancel={editing.handleCreateCancel}
            />
          ) : null;
          const collapsedDir = isDir
            ? collapseWorkspaceExplorerDirChain(childRel, entry.name, getExplorerDirEntries)
            : null;
          const dirRel = collapsedDir?.leafRel ?? childRel;
          const open =
            isDir &&
            collapsedDir !== null &&
            isWorkspaceExplorerCollapsedDirOpen(collapsedDir.chainRels, tree.expanded);
          const target: WorkspaceExplorerContextTarget = {
            relativePath: dirRel,
            kind: entry.kind,
            name: isDir ? fileBasename(dirRel) : entry.name,
          };

          if (!isDir) {
            return (
              <Fragment key={childRel}>
                {fileCreateRow}
                <ExplorerRow
                  target={target}
                  depth={depth}
                  expanded={false}
                  selected={tree.fileRowSelected(childRel)}
                  ignored={entry.ignored === true}
                  renaming={editing.renamingPath === childRel}
                  renameValue={editing.renameValue}
                  renameError={editing.renamingPath === childRel ? editing.renameError : ""}
                  onRenameValueChange={editing.setRenameValue}
                  onRenameCommit={commitRename}
                  onRenameCancel={editing.handleRenameCancel}
                  onClick={() => onFileClick(childRel)}
                  leading={EXPLORER_ROW_LEADING_SPACER}
                  icon={
                    <WorkspaceFileIcon
                      name={entry.name}
                      kind={entry.kind}
                      className={EXPLORER_ROW_ICON_CLASS}
                    />
                  }
                  draggable={drag.dragEnabled}
                  onDragStart={
                    drag.dragEnabled ? (event) => drag.handleDragStart(event, target) : undefined
                  }
                  onFocusRoot={onFocusRoot}
                />
              </Fragment>
            );
          }

          return (
            <Fragment key={childRel}>
              {fileCreateRow}
              <ExplorerRow
                target={target}
                depth={depth}
                expanded={open}
                selected={tree.directoryRowFocused(dirRel)}
                ignored={entry.ignored === true}
                renaming={editing.renamingPath === dirRel}
                renameValue={editing.renameValue}
                renameError={editing.renamingPath === dirRel ? editing.renameError : ""}
                onRenameValueChange={editing.setRenameValue}
                onRenameCommit={commitRename}
                onRenameCancel={editing.handleRenameCancel}
                onClick={() => onDirectoryClick(dirRel, collapsedDir?.chainRels ?? [dirRel])}
                label={collapsedDir?.displayName}
                leading={EXPLORER_ROW_LEADING_SPACER}
                icon={
                  open ? (
                    <ChevronDown
                      className={EXPLORER_DIR_CHEVRON_CLASS}
                      aria-hidden
                      strokeWidth={1.75}
                    />
                  ) : (
                    <ChevronRight
                      className={`${EXPLORER_DIR_CHEVRON_CLASS} rtl:rotate-180`}
                      aria-hidden
                      strokeWidth={1.75}
                    />
                  )
                }
                dropHighlight={drag.dragEnabled && drag.dragOverDirectory === dirRel}
                draggable={drag.dragEnabled}
                onDragStart={
                  drag.dragEnabled ? (event) => drag.handleDragStart(event, target) : undefined
                }
                onDragOver={
                  drag.dragEnabled
                    ? (event) => {
                        event.stopPropagation();
                        drag.handleDirectoryDragOver(event, dirRel);
                      }
                    : undefined
                }
                onDragLeave={
                  drag.dragEnabled
                    ? (event) => {
                        if (isDragLeaveForCurrentTarget(event)) {
                          event.stopPropagation();
                        }
                      }
                    : undefined
                }
                onDrop={
                  drag.dragEnabled
                    ? (event) => {
                        event.stopPropagation();
                        drag.handleDirectoryDrop(event, dirRel);
                      }
                    : undefined
                }
                onFocusRoot={onFocusRoot}
              >
                {open ? (
                  <div className="min-w-0">
                    <ExplorerDirBody
                      rel={dirRel}
                      depth={depth + 1}
                      tree={tree}
                      editing={editing}
                      drag={drag}
                      onFileClick={onFileClick}
                      onDirectoryClick={onDirectoryClick}
                      onFocusRoot={onFocusRoot}
                    />
                  </div>
                ) : null}
              </ExplorerRow>
            </Fragment>
          );
        })}
        {creatingHere?.kind === "file" && firstFileIndex === -1 ? (
          <ExplorerCreateRow
            depth={depth}
            kind="file"
            value={creatingHere.value}
            error={creatingHere.error}
            onValueChange={editing.handleCreateValueChange}
            onCommit={commitCreate}
            onCancel={editing.handleCreateCancel}
          />
        ) : null}
      </ul>
    </div>
  );
}
