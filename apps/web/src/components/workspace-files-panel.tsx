import { FolderOpen } from "lucide-react";
import { useCallback, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  WorkspaceFileContextMenuContent,
  type WorkspaceExplorerContextTarget,
} from "@/components/workspace-file-context-menu";
import { ContextMenu, ContextMenuTrigger } from "@spiritagent/ui/context-menu";
import { EmptyCard } from "@spiritagent/ui/empty";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { useHostApi } from "@/hooks/useHostApi";
import type { PlanSnapshot, WorkspaceExplorerListResult } from "@spiritagent/api/types";

import { ExplorerDialogs } from "./workspace-files-panel/explorer-dialogs";
import { ExplorerDirBody } from "./workspace-files-panel/explorer-dir-body";
import { ExplorerPlanItem } from "./workspace-files-panel/explorer-plan-item";
import { ExplorerRootHeader } from "./workspace-files-panel/explorer-root-header";
import { fileBasename, isExplorerTreeBlankTarget } from "./workspace-files-panel/helpers";
import { useExplorerContextMenu } from "./workspace-files-panel/use-explorer-context-menu";
import { useExplorerDelete } from "./workspace-files-panel/use-explorer-delete";
import { useExplorerDragMove } from "./workspace-files-panel/use-explorer-drag-move";
import { useExplorerInlineEditing } from "./workspace-files-panel/use-explorer-inline-editing";
import { useExplorerTreeState } from "./workspace-files-panel/use-explorer-tree-state";

export type WorkspaceFilesPanelProps = {
  workspaceRoot: string;
  plan: PlanSnapshot;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  /** Currently selected entry; `plan` is the managed plan file, `workspace:*` is a workspace-relative path. */
  selectedEntryKey?: string | null;
  /** Expands, focuses, and keeps selected this directory (without trailing `/`). */
  expandDirectoryPath?: string;
  expandDirectoryNonce?: number;
  onOpenFile?: (relativePath: string) => void;
  onOpenPlan?: () => void;
  /** Notifies the parent to update the editor path after a workspace entry is renamed. */
  onWorkspaceEntryRenamed?: (oldRelativePath: string, newRelativePath: string) => void;
  /** Notifies the parent to update the editor path after a workspace entry is moved. */
  onWorkspaceEntryMoved?: (oldRelativePath: string, newRelativePath: string) => void;
  /** Notifies the parent to close the editor after a workspace entry is deleted. */
  onWorkspaceEntryDeleted?: (relativePath: string) => void;
  onWorkspaceFileAddToThread?: (relativePath: string) => void;
  /** Git status revision; refreshes the file tree's ignore-tinting cache when it changes. */
  gitRevision?: number;
};

export function WorkspaceFilesPanel({
  workspaceRoot,
  plan,
  listExplorerChildren,
  selectedEntryKey = null,
  expandDirectoryPath = "",
  expandDirectoryNonce = 0,
  onOpenFile,
  onOpenPlan,
  onWorkspaceEntryRenamed,
  onWorkspaceEntryMoved,
  onWorkspaceEntryDeleted,
  onWorkspaceFileAddToThread,
  gitRevision,
}: WorkspaceFilesPanelProps) {
  const { t } = useTranslation();
  const { api, kind } = useHostApi();
  const isElectron = kind === "electron";
  const workspaceRootLabel = fileBasename(workspaceRoot.trim()) || workspaceRoot.trim();

  const [treeHovered, setTreeHovered] = useState(false);
  const [treeFocused, setTreeFocused] = useState(false);
  const treeHoverContainerRef = useRef<HTMLDivElement>(null);
  const explorerTreeRef = useRef<HTMLDivElement>(null);
  const explorerRootTriggerRef = useRef<HTMLButtonElement>(null);

  const tree = useExplorerTreeState({
    workspaceRoot,
    listExplorerChildren,
    selectedEntryKey,
    expandDirectoryPath,
    expandDirectoryNonce,
    gitRevision,
  });

  const inlineEditing = useExplorerInlineEditing({
    api,
    isElectron,
    invalidateDir: tree.invalidateDir,
    evictExplorerPathPrefix: tree.evictExplorerPathPrefix,
    clearFocusedDirectory: tree.clearFocusedDirectory,
    resolveCreateParentDir: tree.resolveCreateParentDir,
    ensureParentDirectoryExpanded: tree.ensureParentDirectoryExpanded,
    onOpenFile,
    onWorkspaceEntryRenamed,
  });

  const deleteState = useExplorerDelete({
    api,
    invalidateDir: tree.invalidateDir,
    evictExplorerPathPrefix: tree.evictExplorerPathPrefix,
    onWorkspaceEntryDeleted,
  });

  const dragMove = useExplorerDragMove({
    api,
    isElectron,
    workspaceRootLabel,
    invalidateDir: tree.invalidateDir,
    evictExplorerPathPrefix: tree.evictExplorerPathPrefix,
    onWorkspaceEntryMoved,
  });

  const contextMenu = useExplorerContextMenu({
    api,
    onWorkspaceFileAddToThread,
  });

  const { clearFocusedDirectory, setFocusedDirectoryRel, setRootOpen, onToggleDir } = tree;
  const { handleCreateCancel } = inlineEditing;

  const handleScrollAreaMouseDownCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target instanceof Element ? event.target : null;
      const treeRect = explorerTreeRef.current?.getBoundingClientRect();
      const clickBelowTreeContent = treeRect ? event.clientY > treeRect.bottom : false;
      const isBlank =
        !target?.closest('[role="treeitem"]') &&
        !target?.closest("button") &&
        (isExplorerTreeBlankTarget(event.target) || clickBelowTreeContent);
      if (isBlank) {
        clearFocusedDirectory();
        handleCreateCancel();
      }
    },
    [clearFocusedDirectory, handleCreateCancel],
  );

  const handleTreeMouseEnter = useCallback(() => setTreeHovered(true), []);
  const handleTreeMouseLeave = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (!(related instanceof Node && treeHoverContainerRef.current?.contains(related))) {
      setTreeHovered(false);
    }
  }, []);
  const handleTreeFocus = useCallback(() => setTreeFocused(true), []);
  const handleTreeBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (!(related instanceof Node && treeHoverContainerRef.current?.contains(related))) {
      setTreeFocused(false);
    }
  }, []);

  const focusRoot = useCallback(() => explorerRootTriggerRef.current?.focus(), []);
  const focusFirstTreeItem = useCallback(() => {
    explorerTreeRef.current?.querySelector<HTMLElement>("[data-roving-focus-item]")?.focus();
  }, []);

  const handleRootClick = useCallback(() => {
    setFocusedDirectoryRel("");
    setRootOpen((open) => !open);
  }, [setFocusedDirectoryRel, setRootOpen]);

  const handleFileClick = useCallback(
    (childRel: string) => {
      clearFocusedDirectory();
      onOpenFile?.(childRel);
    },
    [clearFocusedDirectory, onOpenFile],
  );

  const handleDirectoryClick = useCallback(
    (dirRel: string, chainRels: readonly string[]) => {
      setFocusedDirectoryRel(dirRel);
      onToggleDir(dirRel, chainRels);
    },
    [onToggleDir, setFocusedDirectoryRel],
  );

  const handlePlanSelect = useCallback(() => {
    clearFocusedDirectory();
    onOpenPlan?.();
  }, [clearFocusedDirectory, onOpenPlan]);

  if (!workspaceRoot.trim()) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyCard
          className="w-full"
          role="status"
          icon={<FolderOpen strokeWidth={1.75} />}
          title={t("workspace.noWorkspaceTitle")}
          description={t("workspace.connectToShowFiles")}
        />
      </div>
    );
  }

  const rootTarget: WorkspaceExplorerContextTarget = {
    relativePath: "",
    kind: "dir",
    name: workspaceRootLabel,
  };

  const planItem = (
    <ExplorerPlanItem
      planPath={plan.path}
      selected={selectedEntryKey === "plan" && tree.focusedDirectoryRel === null}
      hasOpenHandler={Boolean(onOpenPlan)}
      onSelect={handlePlanSelect}
      onFocusRoot={focusRoot}
    />
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-xs">
      {contextMenu.revealError ? (
        <p className="mb-1 shrink-0 text-destructive/90" role="alert">
          {contextMenu.revealError}
        </p>
      ) : null}
      <div
        ref={treeHoverContainerRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        onMouseEnter={handleTreeMouseEnter}
        onMouseLeave={handleTreeMouseLeave}
        onFocusCapture={handleTreeFocus}
        onBlurCapture={handleTreeBlur}
      >
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className="flex min-h-0 min-w-0 flex-1 flex-col"
              onContextMenuCapture={contextMenu.handleContextMenuCapture}
            >
              <ExplorerRootHeader
                rootLabel={workspaceRootLabel}
                rootTarget={rootTarget}
                rootOpen={tree.rootOpen}
                rootFocused={tree.focusedDirectoryRel === ""}
                isElectron={isElectron}
                treeCreateActionsVisible={treeHovered || treeFocused}
                rootTriggerRef={explorerRootTriggerRef}
                onRootClick={handleRootClick}
                onSetRootOpen={tree.setRootOpen}
                onFocusFirstTreeItem={focusFirstTreeItem}
                onCreateStart={inlineEditing.handleCreateStart}
              />
              {tree.rootOpen ? (
                <div
                  className="flex min-h-0 min-w-0 flex-1 flex-col"
                  onMouseDownCapture={handleScrollAreaMouseDownCapture}
                >
                  <ScrollArea overscroll="contain" className="min-h-0 flex-1" type="auto">
                    <RovingFocusGroup asChild ref={explorerTreeRef} orientation="vertical">
                      <div
                        role="tree"
                        aria-label={t("workspace.fileList")}
                        aria-busy={tree.cache[""]?.status === "loading" ? true : undefined}
                      >
                        <ExplorerDirBody
                          rel=""
                          depth={0}
                          tree={tree}
                          editing={inlineEditing}
                          drag={dragMove}
                          onFileClick={handleFileClick}
                          onDirectoryClick={handleDirectoryClick}
                          onFocusRoot={focusRoot}
                        />
                        <div className="mt-1">{planItem}</div>
                      </div>
                    </RovingFocusGroup>
                  </ScrollArea>
                </div>
              ) : (
                <div className="mb-1">{planItem}</div>
              )}
            </div>
          </ContextMenuTrigger>
          <WorkspaceFileContextMenuContent
            target={contextMenu.target}
            targetRef={contextMenu.targetRef}
            workspaceRoot={workspaceRoot}
            isElectron={isElectron}
            onReveal={contextMenu.handleReveal}
            onRename={inlineEditing.handleRenameStartFromMenu}
            onDelete={deleteState.handleDeleteRequest}
            onAddToThread={onWorkspaceFileAddToThread ? contextMenu.handleAddToThread : undefined}
            onCloseAutoFocus={inlineEditing.handleFileContextMenuCloseAutoFocus}
          />
        </ContextMenu>
      </div>

      <ExplorerDialogs deleteState={deleteState} moveState={dragMove} />
    </div>
  );
}
