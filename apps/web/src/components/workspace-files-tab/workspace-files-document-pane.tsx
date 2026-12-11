import type { FileSnippetAttachment } from "@spiritagent/ui/composer";
import { useTranslation } from "react-i18next";

import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
} from "@/components/tool-call/tool-call-types";
import {
  WorkspaceImagePreviewPane,
  type WorkspaceImagePreviewState,
} from "@/components/workspace-image-preview-pane";
import type { WorkspaceMonacoSearchMatchRange } from "@/components/workspace-monaco-editor";
import type { HostApi } from "@/host-api";
import { desktopTranslucencyFileDetailSurfaceClass } from "@/lib/desktop-translucency-surface";
import type {
  EditorFileRevealLocation,
  WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";
import type { LoadedDoc, SelectedEntry } from "./types";
import { WorkspaceFilesEditorPane } from "./workspace-files-editor-pane";
import { WorkspaceFilesMarkdownPreview } from "./workspace-files-markdown-preview";

export type WorkspaceFilesDocumentPaneProps = {
  api: HostApi | null;
  doc: LoadedDoc | null;
  selectedEntry: SelectedEntry;
  workspaceRoot: string;
  planPath: string;
  selectedEntryKey: string | null;
  selectedPath: string;
  draftText: string;
  savedText: string;
  isMarkdownDocument: boolean;
  isPreviewVisible: boolean;
  selectionEnabled: boolean;
  useTranslucency: boolean;
  codeCompletionEnabled: boolean;
  imagePreviewState: WorkspaceImagePreviewState;
  imagePreviewDataUrl: string | null;
  editorRevealLocation: EditorFileRevealLocation | null;
  monacoSearchMatchRanges: WorkspaceMonacoSearchMatchRange[];
  readManagedImagePreviewDataUrl?: (reference: string) => Promise<string | null>;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  onEditorSave: (text: string) => Promise<void>;
  onDraftTextChange: (text: string) => void;
  onMonacoDirtyChange: (dirty: boolean) => void;
  onEditorRevealConsumed: () => void;
  onOpenWorkspaceFile?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  onOpenWorkspaceFileInNewTab?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  onRevealDirectory: (relativePath: string) => void;
  onFileSnippetAddToThread?: (attachment: FileSnippetAttachment) => void;
};

export function WorkspaceFilesDocumentPane({
  api,
  doc,
  selectedEntry,
  workspaceRoot,
  planPath,
  selectedEntryKey,
  selectedPath,
  draftText,
  savedText,
  isMarkdownDocument,
  isPreviewVisible,
  selectionEnabled,
  useTranslucency,
  codeCompletionEnabled,
  imagePreviewState,
  imagePreviewDataUrl,
  editorRevealLocation,
  monacoSearchMatchRanges,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  onEditorSave,
  onDraftTextChange,
  onMonacoDirtyChange,
  onEditorRevealConsumed,
  onOpenWorkspaceFile,
  onOpenWorkspaceFileInNewTab,
  onRevealDirectory,
  onFileSnippetAddToThread,
}: WorkspaceFilesDocumentPaneProps) {
  const { t } = useTranslation();

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pl-2">
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {doc?.status === "loading" ? (
          <div className="h-full min-h-0 w-full" />
        ) : doc?.status === "error" ? (
          <p className="p-2 text-xs text-destructive/90">{doc.message}</p>
        ) : doc?.status === "empty" ? (
          <div className="flex h-full items-center justify-center p-4 text-center text-xs leading-relaxed text-muted-foreground">
            {t("workspace.planNotCreated")}
          </div>
        ) : doc?.status === "binary" ? (
          <div className="flex h-full items-center justify-center p-4 text-center text-xs leading-relaxed text-muted-foreground">
            {t("workspace.binaryFileNotSupported")}
          </div>
        ) : doc?.status === "image" ? (
          <WorkspaceImagePreviewPane
            className={desktopTranslucencyFileDetailSurfaceClass(useTranslucency)}
            previewState={imagePreviewState}
            previewDataUrl={imagePreviewDataUrl}
            fileLabel={doc.title}
          />
        ) : doc?.status === "ready" ? (
          isPreviewVisible ? (
            <WorkspaceFilesMarkdownPreview
              api={api}
              selectedEntry={selectedEntry}
              workspaceRoot={workspaceRoot}
              planPath={planPath}
              draftText={draftText}
              selectedPath={selectedPath}
              useTranslucency={useTranslucency}
              selectionEnabled={selectionEnabled}
              readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
              readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
              readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
              onOpenWorkspaceFile={onOpenWorkspaceFile}
              onOpenWorkspaceFileInNewTab={onOpenWorkspaceFileInNewTab}
              onRevealDirectory={onRevealDirectory}
              onFileSnippetAddToThread={onFileSnippetAddToThread}
            />
          ) : (
            <WorkspaceFilesEditorPane
              selectedEntryKey={selectedEntryKey}
              relativePath={doc.readOnly ? (planPath.split(/[/\\]/).pop() ?? "plan") : doc.subtitle}
              selectedPath={selectedPath}
              draftText={draftText}
              savedText={savedText}
              readOnly={doc.readOnly}
              isMarkdownDocument={isMarkdownDocument}
              codeCompletionEnabled={codeCompletionEnabled}
              selectionEnabled={selectionEnabled}
              revealLocation={editorRevealLocation}
              searchMatchRanges={monacoSearchMatchRanges}
              onSave={onEditorSave}
              onTextChange={onDraftTextChange}
              onDirtyChange={onMonacoDirtyChange}
              onRevealConsumed={onEditorRevealConsumed}
              onFileSnippetAddToThread={onFileSnippetAddToThread}
            />
          )
        ) : null}
      </div>
    </div>
  );
}
