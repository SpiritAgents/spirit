import { resizeCursor } from "@spiritagent/ui/resize-cursor";
import type { KeyboardEvent, PointerEvent } from "react";
import { useTranslation } from "react-i18next";

import { WorkspaceFilesPanel } from "@/components/workspace-files-panel";
import { WorkspaceFilesSearchPanel } from "@/components/workspace-files-search-panel";
import {
  DESKTOP_SHELL_LAYOUT_TRANSITION,
  DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS,
} from "@/lib/desktop-chrome";
import { WORKSPACE_FILES_TREE_MIN_WIDTH_PX } from "@/lib/layout-prefs";
import { useIsRtl } from "@/lib/direction";
import { cn } from "@spiritagent/ui/cn";
import type { EditorFileRevealLocation } from "@/lib/workspace-editor-navigation";
import type {
  PlanSnapshot,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
} from "@spiritagent/api/types";
import type { SearchHighlightSession } from "./types";

export type WorkspaceFilesSidebarPaneProps = {
  workspaceRoot: string;
  plan: PlanSnapshot;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  gitRevision?: number;
  selectedEntryKey: string | null;
  hasSelectedEntry: boolean;
  fileTreeOpen: boolean;
  fileSearchOpen: boolean;
  fileTreeWidthPx: number;
  maxFileTreeWidthPx: number;
  isResizingFileTree: boolean;
  directoryRevealPath: string;
  directoryRevealNonce: number;
  searchWorkspaceContent?: (
    request: WorkspaceContentSearchRequest,
  ) => Promise<WorkspaceContentSearchResult>;
  onOpenFile: (relativePath: string) => void;
  onOpenPlan: () => void;
  onWorkspaceEntryRemapped: (oldRelativePath: string, newRelativePath: string) => void;
  onWorkspaceEntryDeleted: (relativePath: string) => void;
  onWorkspaceFileAddToThread?: (relativePath: string) => void;
  onOpenSearchMatch: (relativePath: string, reveal: EditorFileRevealLocation) => void;
  onSearchSessionChange: (session: SearchHighlightSession | null) => void;
  onFileTreeResizePointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onFileTreeResizePointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  endFileTreeResize: (event: PointerEvent<HTMLDivElement>) => void;
  onFileTreeResizeKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFileTreeResizeDoubleClick: () => void;
};

export function WorkspaceFilesSidebarPane({
  workspaceRoot,
  plan,
  listExplorerChildren,
  gitRevision,
  selectedEntryKey,
  hasSelectedEntry,
  fileTreeOpen,
  fileSearchOpen,
  fileTreeWidthPx,
  maxFileTreeWidthPx,
  isResizingFileTree,
  directoryRevealPath,
  directoryRevealNonce,
  searchWorkspaceContent,
  onOpenFile,
  onOpenPlan,
  onWorkspaceEntryRemapped,
  onWorkspaceEntryDeleted,
  onWorkspaceFileAddToThread,
  onOpenSearchMatch,
  onSearchSessionChange,
  onFileTreeResizePointerDown,
  onFileTreeResizePointerMove,
  endFileTreeResize,
  onFileTreeResizeKeyDown,
  onFileTreeResizeDoubleClick,
}: WorkspaceFilesSidebarPaneProps) {
  const { t } = useTranslation();
  const isRtl = useIsRtl();

  return (
    <>
      <div
        className={cn(
          "flex min-h-0 shrink-0 flex-col overflow-hidden",
          !isResizingFileTree && DESKTOP_SHELL_LAYOUT_TRANSITION,
          fileTreeOpen
            ? hasSelectedEntry
              ? "border-e border-border/40"
              : "min-w-0 flex-1"
            : "w-0",
        )}
        style={fileTreeOpen && hasSelectedEntry ? { width: fileTreeWidthPx } : undefined}
      >
        <div
          className={cn(
            "relative flex h-full min-h-0 w-full flex-col overflow-hidden pe-2",
            !fileTreeOpen && "pointer-events-none select-none",
          )}
          aria-hidden={!fileTreeOpen}
          inert={!fileTreeOpen ? true : undefined}
        >
          <div
            hidden={fileSearchOpen}
            inert={fileSearchOpen ? true : undefined}
            aria-hidden={fileSearchOpen}
            className={cn(
              "absolute inset-0 flex min-h-0 flex-col overflow-hidden",
              fileSearchOpen && "invisible",
            )}
          >
            <WorkspaceFilesPanel
              workspaceRoot={workspaceRoot}
              plan={plan}
              listExplorerChildren={listExplorerChildren}
              gitRevision={gitRevision}
              selectedEntryKey={selectedEntryKey}
              expandDirectoryPath={directoryRevealPath}
              expandDirectoryNonce={directoryRevealNonce}
              onOpenFile={onOpenFile}
              onOpenPlan={onOpenPlan}
              onWorkspaceEntryRenamed={onWorkspaceEntryRemapped}
              onWorkspaceEntryMoved={onWorkspaceEntryRemapped}
              onWorkspaceEntryDeleted={onWorkspaceEntryDeleted}
              onWorkspaceFileAddToThread={onWorkspaceFileAddToThread}
            />
          </div>
          {searchWorkspaceContent ? (
            <div
              hidden={!fileSearchOpen}
              inert={!fileSearchOpen ? true : undefined}
              aria-hidden={!fileSearchOpen}
              className={cn(
                "absolute inset-0 flex min-h-0 flex-col overflow-hidden",
                !fileSearchOpen && "invisible",
              )}
            >
              <WorkspaceFilesSearchPanel
                searchWorkspaceContent={searchWorkspaceContent}
                onOpenSearchMatch={onOpenSearchMatch}
                onSearchSessionChange={onSearchSessionChange}
              />
            </div>
          ) : null}
        </div>
      </div>
      {fileTreeOpen && hasSelectedEntry ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("workspace.resizeFileTreeWidth")}
          aria-valuenow={Math.round(fileTreeWidthPx)}
          aria-valuemin={WORKSPACE_FILES_TREE_MIN_WIDTH_PX}
          aria-valuemax={Math.max(
            WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
            Math.round(maxFileTreeWidthPx),
          )}
          className={cn(
            "group relative z-10 -ms-px w-1 shrink-0 touch-none select-none self-stretch outline-none",
            "before:absolute before:inset-y-0 before:-end-1 before:w-3 before:content-['']",
          )}
          style={{
            cursor: resizeCursor(
              fileTreeWidthPx,
              WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
              maxFileTreeWidthPx,
              isRtl ? "left" : "right",
            ),
          }}
          onPointerDown={onFileTreeResizePointerDown}
          onPointerMove={onFileTreeResizePointerMove}
          onPointerUp={endFileTreeResize}
          onPointerCancel={endFileTreeResize}
          onKeyDown={onFileTreeResizeKeyDown}
          onDoubleClick={onFileTreeResizeDoubleClick}
        >
          <div
            className={cn(
              "pointer-events-none absolute inset-y-0 start-0 w-px bg-transparent",
              DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS,
            )}
            aria-hidden
          />
        </div>
      ) : null}
    </>
  );
}
