import type { FileSnippetAttachment } from "@spiritagent/ui/composer";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
} from "@/components/tool-call/tool-call-types";
import { useHostApi } from "@/hooks/useHostApi";
import { cn } from "@spiritagent/ui/cn";
import type {
  EditorFileRevealLocation,
  EditorFileTarget,
  WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";
import type {
  PlanSnapshot,
  WorkspaceContentInvalidation,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";
import {
  computeMonacoSearchMatchRanges,
  dispatchWorkspaceFileOpen,
  isMarkdownPath,
  resolveHeaderTitle,
  resolveSelectedEntryKey,
  resolveSelectedPath,
} from "./workspace-files-tab/helpers";
import { useFileTreeResize } from "./workspace-files-tab/use-file-tree-resize";
import { useImagePreview } from "./workspace-files-tab/use-image-preview";
import { useWorkspaceFileDocument } from "./workspace-files-tab/use-workspace-file-document";
import { useWorkspaceFileNavigation } from "./workspace-files-tab/use-workspace-file-navigation";
import { useWorkspaceFilesTabCallbacks } from "./workspace-files-tab/use-workspace-files-tab-callbacks";
import { WorkspaceFilesDocumentPane } from "./workspace-files-tab/workspace-files-document-pane";
import { WorkspaceFilesExplorerToolbar } from "./workspace-files-tab/workspace-files-explorer-toolbar";
import { WorkspaceFilesSidebarPane } from "./workspace-files-tab/workspace-files-sidebar-pane";

export type WorkspaceFilesTabProps = {
  workspaceRoot: string;
  plan: PlanSnapshot;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  readWorkspaceTextFile: (relativePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeWorkspaceTextFile: (request: WriteWorkspaceTextFileRequest) => Promise<void>;
  readHostTextFile: (absolutePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeHostTextFile: (request: WriteHostTextFileRequest) => Promise<void>;
  readManagedImagePreviewDataUrl?: (reference: string) => Promise<string | null>;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  onStartImplementing?: () => void;
  startImplementingDisabled?: boolean;
  autoRevealPlanNonce?: number;
  /** When false, does not respond to Plan auto-expansion (only the target tab is true when multiple files tabs exist) */
  planRevealEnabled?: boolean;
  autoRevealFileNonce?: number;
  /** When false, does not respond to external open-file requests (only the target tab is true when multiple files tabs exist) */
  fileRevealEnabled?: boolean;
  fileRevealPath?: string;
  fileRevealAbsolutePath?: string;
  fileRevealScope?: EditorFileTarget["scope"];
  fileRevealViewMode?: WorkspaceEditorViewMode;
  fileRevealDirectoryOnly?: boolean;
  fileRevealLine?: number | null;
  fileRevealColumn?: number | null;
  searchWorkspaceContent?: (
    request: WorkspaceContentSearchRequest,
  ) => Promise<WorkspaceContentSearchResult>;
  /** Notifies the parent when the currently open file name changes, for the tab title display; undefined when nothing is selected */
  onTitleChange?: (title: string | undefined) => void;
  /** Notifies the parent when the currently open file's dirty state changes, for the tab's unsaved indicator */
  onDirtyChange?: (dirty: boolean) => void;
  /** Opens a file from a workspace path such as the file tree (an existing files tab may be reused in the normal state) */
  onOpenWorkspaceFile?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  /** When the current tab already has an unsaved open file, opening another file from the file tree should create a new files tab */
  onOpenWorkspaceFileInNewTab?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  /** Currently open workspace-relative path; undefined when no workspace file is selected */
  onFilesWorkspacePathChange?: (relativePath: string | undefined) => void;
  /** Whether the tab currently displays the session Plan document */
  onFilesPlanChange?: (isPlan: boolean) => void;
  onFilesViewModeChange?: (viewMode: WorkspaceEditorViewMode) => void;
  onFileSnippetAddToThread?: (attachment: FileSnippetAttachment) => void;
  onWorkspaceFileAddToThread?: (relativePath: string) => void;
  gitRevision?: number;
  workspaceContentInvalidation?: WorkspaceContentInvalidation;
  useTranslucency?: boolean;
  codeCompletionEnabled?: boolean;
};

export function WorkspaceFilesTab({
  workspaceRoot,
  plan,
  listExplorerChildren,
  readWorkspaceTextFile,
  writeWorkspaceTextFile,
  readHostTextFile,
  writeHostTextFile,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  onStartImplementing,
  startImplementingDisabled = false,
  autoRevealPlanNonce = 0,
  planRevealEnabled = true,
  autoRevealFileNonce = 0,
  fileRevealEnabled = false,
  fileRevealPath = "",
  fileRevealAbsolutePath = "",
  fileRevealScope = "workspace",
  fileRevealViewMode = "edit",
  fileRevealDirectoryOnly = false,
  fileRevealLine = null,
  fileRevealColumn = null,
  searchWorkspaceContent,
  onTitleChange,
  onDirtyChange,
  onOpenWorkspaceFile,
  onOpenWorkspaceFileInNewTab,
  onFilesWorkspacePathChange,
  onFilesPlanChange,
  onFilesViewModeChange,
  onFileSnippetAddToThread,
  onWorkspaceFileAddToThread,
  gitRevision,
  workspaceContentInvalidation,
  useTranslucency = false,
  codeCompletionEnabled = true,
}: WorkspaceFilesTabProps) {
  const { t } = useTranslation();
  const planLabel = t("workspace.plan");
  const { api } = useHostApi();

  const {
    fileTreeWidthPx,
    maxFileTreeWidthPx,
    isResizingFileTree,
    handleSplitContainerRef,
    onFileTreeResizePointerDown,
    onFileTreeResizePointerMove,
    endFileTreeResize,
    onFileTreeResizeKeyDown,
    onFileTreeResizeDoubleClick,
  } = useFileTreeResize();

  const {
    selectedEntry,
    markdownViewMode,
    fileTreeOpen,
    fileSearchOpen,
    directoryRevealPath,
    directoryRevealNonce,
    editorRevealLocation,
    searchHighlightSession,
    setSearchHighlightSession,
    setMarkdownViewMode,
    clearEditorRevealLocation,
    revealDirectoryInThisTab,
    onToggleMarkdownViewMode,
    onToggleFileTree,
    onToggleFileSearch,
    onOpenPlan,
    onWorkspaceEntryRemapped,
    onWorkspaceEntryDeleted,
    selectWorkspaceEntry,
    prepareSearchMatchReveal,
  } = useWorkspaceFileNavigation({
    autoRevealPlanNonce,
    planRevealEnabled,
    autoRevealFileNonce,
    fileRevealEnabled,
    fileRevealPath,
    fileRevealAbsolutePath,
    fileRevealScope,
    fileRevealViewMode,
    fileRevealDirectoryOnly,
    fileRevealLine,
    fileRevealColumn,
  });

  const selectedPath = resolveSelectedPath(selectedEntry, plan.path);

  const { doc, saveError, draftText, setDraftText, savedText, onEditorSave } =
    useWorkspaceFileDocument({
      api,
      selectedEntry,
      selectedPath,
      workspaceRoot,
      plan,
      planLabel,
      readWorkspaceTextFile,
      writeWorkspaceTextFile,
      readHostTextFile,
      writeHostTextFile,
      workspaceContentInvalidation,
      onClearEditorRevealLocation: clearEditorRevealLocation,
    });

  const imagePreviewPath = doc?.status === "image" ? doc.absolutePath : null;
  const { imagePreviewDataUrl, imagePreviewState } = useImagePreview(
    imagePreviewPath,
    readLocalImagePreviewDataUrl,
  );

  const headerTitle = resolveHeaderTitle(selectedEntry, doc, planLabel);
  const headerSubtitle = doc?.subtitle ?? selectedPath;
  const isMarkdownDocument = Boolean(selectedPath && isMarkdownPath(selectedPath));
  const isPreviewVisible =
    doc?.status === "ready" && isMarkdownDocument && markdownViewMode === "preview";
  const selectionEnabled =
    doc?.status === "ready" && Boolean(onFileSnippetAddToThread && selectedPath);

  const { editorDirty, onMonacoDirtyChange } = useWorkspaceFilesTabCallbacks({
    selectedEntry,
    planLabel,
    markdownViewMode,
    isPreviewVisible,
    docReadOnly: doc?.readOnly ?? false,
    draftText,
    savedText,
    onTitleChange,
    onDirtyChange,
    onFilesWorkspacePathChange,
    onFilesPlanChange,
    onFilesViewModeChange,
  });

  const onOpenFile = useCallback(
    (relativePath: string) => {
      clearEditorRevealLocation();
      const viewMode = isMarkdownPath(relativePath) ? "preview" : "edit";
      if (selectedEntry?.kind === "workspace" && selectedEntry.relativePath === relativePath) {
        setMarkdownViewMode(viewMode);
        return;
      }
      dispatchWorkspaceFileOpen({
        selectedEntry,
        relativePath,
        editorDirty,
        viewMode,
        onOpenWorkspaceFile,
        onOpenWorkspaceFileInNewTab,
        onSelectLocally: () => selectWorkspaceEntry(relativePath, viewMode),
      });
    },
    [
      clearEditorRevealLocation,
      editorDirty,
      onOpenWorkspaceFile,
      onOpenWorkspaceFileInNewTab,
      selectWorkspaceEntry,
      selectedEntry,
      setMarkdownViewMode,
    ],
  );

  const openSearchMatch = useCallback(
    (relativePath: string, reveal: EditorFileRevealLocation) => {
      prepareSearchMatchReveal(reveal);
      if (selectedEntry?.kind === "workspace" && selectedEntry.relativePath === relativePath) {
        return;
      }
      dispatchWorkspaceFileOpen({
        selectedEntry,
        relativePath,
        editorDirty,
        viewMode: "edit",
        reveal,
        onOpenWorkspaceFile,
        onOpenWorkspaceFileInNewTab,
        onSelectLocally: () => selectWorkspaceEntry(relativePath),
      });
    },
    [
      editorDirty,
      onOpenWorkspaceFile,
      onOpenWorkspaceFileInNewTab,
      prepareSearchMatchReveal,
      selectWorkspaceEntry,
      selectedEntry,
    ],
  );

  const monacoSearchMatchRanges = useMemo(
    () => computeMonacoSearchMatchRanges(fileSearchOpen, searchHighlightSession, selectedEntry),
    [fileSearchOpen, searchHighlightSession, selectedEntry],
  );

  const selectedEntryKey = resolveSelectedEntryKey(selectedEntry);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <WorkspaceFilesExplorerToolbar
        fileTreeOpen={fileTreeOpen}
        onToggleFileTree={onToggleFileTree}
        fileSearchOpen={fileSearchOpen}
        onToggleFileSearch={onToggleFileSearch}
        fileOpen={Boolean(selectedEntry)}
        headerTitle={headerTitle}
        headerSubtitle={headerSubtitle}
        isMarkdownDocument={isMarkdownDocument}
        markdownViewMode={markdownViewMode}
        onToggleMarkdownViewMode={onToggleMarkdownViewMode}
        docReady={doc?.status === "ready"}
        docReadOnly={doc?.readOnly ?? false}
        showStartImplementing={selectedEntry?.kind === "plan"}
        startImplementingDisabled={startImplementingDisabled}
        onStartImplementing={onStartImplementing}
      />
      {saveError ? (
        <p className="shrink-0 px-2 pt-1 text-xs text-destructive/90">{saveError}</p>
      ) : null}
      <div
        ref={handleSplitContainerRef}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
          isResizingFileTree && "select-none",
        )}
      >
        <WorkspaceFilesSidebarPane
          workspaceRoot={workspaceRoot}
          plan={plan}
          listExplorerChildren={listExplorerChildren}
          gitRevision={gitRevision}
          selectedEntryKey={selectedEntryKey}
          hasSelectedEntry={Boolean(selectedEntry)}
          fileTreeOpen={fileTreeOpen}
          fileSearchOpen={fileSearchOpen}
          fileTreeWidthPx={fileTreeWidthPx}
          maxFileTreeWidthPx={maxFileTreeWidthPx}
          isResizingFileTree={isResizingFileTree}
          directoryRevealPath={directoryRevealPath}
          directoryRevealNonce={directoryRevealNonce}
          searchWorkspaceContent={searchWorkspaceContent}
          onOpenFile={onOpenFile}
          onOpenPlan={onOpenPlan}
          onWorkspaceEntryRemapped={onWorkspaceEntryRemapped}
          onWorkspaceEntryDeleted={onWorkspaceEntryDeleted}
          onWorkspaceFileAddToThread={onWorkspaceFileAddToThread}
          onOpenSearchMatch={openSearchMatch}
          onSearchSessionChange={setSearchHighlightSession}
          onFileTreeResizePointerDown={onFileTreeResizePointerDown}
          onFileTreeResizePointerMove={onFileTreeResizePointerMove}
          endFileTreeResize={endFileTreeResize}
          onFileTreeResizeKeyDown={onFileTreeResizeKeyDown}
          onFileTreeResizeDoubleClick={onFileTreeResizeDoubleClick}
        />
        {selectedEntry ? (
          <WorkspaceFilesDocumentPane
            api={api}
            doc={doc}
            selectedEntry={selectedEntry}
            workspaceRoot={workspaceRoot}
            planPath={plan.path}
            selectedEntryKey={selectedEntryKey}
            selectedPath={selectedPath}
            draftText={draftText}
            savedText={savedText}
            isMarkdownDocument={isMarkdownDocument}
            isPreviewVisible={isPreviewVisible}
            selectionEnabled={selectionEnabled}
            useTranslucency={useTranslucency}
            codeCompletionEnabled={codeCompletionEnabled}
            imagePreviewState={imagePreviewState}
            imagePreviewDataUrl={imagePreviewDataUrl}
            editorRevealLocation={editorRevealLocation}
            monacoSearchMatchRanges={monacoSearchMatchRanges}
            readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
            readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
            readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
            onEditorSave={onEditorSave}
            onDraftTextChange={setDraftText}
            onMonacoDirtyChange={onMonacoDirtyChange}
            onEditorRevealConsumed={clearEditorRevealLocation}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
            onOpenWorkspaceFileInNewTab={onOpenWorkspaceFileInNewTab}
            onRevealDirectory={revealDirectoryInThisTab}
            onFileSnippetAddToThread={onFileSnippetAddToThread}
          />
        ) : null}
      </div>
    </div>
  );
}
