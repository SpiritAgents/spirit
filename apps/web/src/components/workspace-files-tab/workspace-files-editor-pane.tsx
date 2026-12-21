import type { FileSnippetAttachment } from "@spiritagent/ui/composer";
import type * as Monaco from "monaco-editor";
import { useRef, useState } from "react";

import { FileMonacoSelectionMenu } from "@/components/workspace-file-selection-menu";
import {
  WorkspaceMonacoEditor,
  type WorkspaceMonacoEditorHandle,
  type WorkspaceMonacoSearchMatchRange,
} from "@/components/workspace-monaco-editor";
import type { EditorFileRevealLocation } from "@/lib/workspace-editor-navigation";

type MonacoEditor = Monaco.editor.IStandaloneCodeEditor;

export type WorkspaceFilesEditorPaneProps = {
  /** When false, hides the pane while keeping the live Monaco instance mounted for fast file switches. */
  active?: boolean;
  selectedEntryKey: string | null;
  relativePath: string;
  selectedPath: string;
  draftText: string;
  savedText: string;
  isMarkdownDocument: boolean;
  selectionEnabled: boolean;
  revealLocation: EditorFileRevealLocation | null;
  searchMatchRanges: WorkspaceMonacoSearchMatchRange[];
  onSave: (text: string) => Promise<void>;
  onTextChange: (text: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onRevealConsumed: () => void;
  onFileSnippetAddToThread?: (attachment: FileSnippetAttachment) => void;
};

export function WorkspaceFilesEditorPane({
  active = true,
  selectedEntryKey,
  relativePath,
  selectedPath,
  draftText,
  savedText,
  isMarkdownDocument,
  selectionEnabled,
  revealLocation,
  searchMatchRanges,
  onSave,
  onTextChange,
  onDirtyChange,
  onRevealConsumed,
  onFileSnippetAddToThread,
}: WorkspaceFilesEditorPaneProps) {
  const [monacoEditor, setMonacoEditor] = useState<MonacoEditor | null>(null);
  const editorRef = useRef<WorkspaceMonacoEditorHandle>(null);
  const monacoContainerRef = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={monacoContainerRef}
      dir="ltr"
      hidden={!active}
      className={active ? "relative h-full min-h-0 w-full" : "hidden"}
    >
      <WorkspaceMonacoEditor
        ref={editorRef}
        modelKey={selectedEntryKey ?? relativePath}
        active={active}
        relativePath={relativePath}
        initialText={draftText}
        baselineText={savedText}
        onSave={onSave}
        onTextChange={isMarkdownDocument ? onTextChange : undefined}
        onDirtyChange={onDirtyChange}
        onEditorReady={setMonacoEditor}
        revealLocation={revealLocation}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={searchMatchRanges}
      />
      {active && selectionEnabled ? (
        <FileMonacoSelectionMenu
          containerRef={monacoContainerRef}
          editor={monacoEditor}
          filePath={selectedPath}
          onFileSnippetAddToThread={onFileSnippetAddToThread}
        />
      ) : null}
    </div>
  );
}
