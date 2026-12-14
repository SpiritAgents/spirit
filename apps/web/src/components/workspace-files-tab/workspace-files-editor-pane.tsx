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
  selectedEntryKey: string | null;
  relativePath: string;
  selectedPath: string;
  draftText: string;
  savedText: string;
  readOnly: boolean;
  isMarkdownDocument: boolean;
  codeCompletionEnabled: boolean;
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
  selectedEntryKey,
  relativePath,
  selectedPath,
  draftText,
  savedText,
  readOnly,
  isMarkdownDocument,
  codeCompletionEnabled,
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
    <div ref={monacoContainerRef} dir="ltr" className="relative h-full min-h-0 w-full">
      <WorkspaceMonacoEditor
        key={selectedEntryKey}
        ref={editorRef}
        relativePath={relativePath}
        initialText={draftText}
        baselineText={savedText}
        onSave={onSave}
        onTextChange={isMarkdownDocument ? onTextChange : undefined}
        onDirtyChange={readOnly ? undefined : onDirtyChange}
        readOnly={readOnly}
        codeCompletionEnabled={codeCompletionEnabled}
        onEditorReady={setMonacoEditor}
        revealLocation={revealLocation}
        onRevealConsumed={onRevealConsumed}
        searchMatchRanges={searchMatchRanges}
      />
      {selectionEnabled ? (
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
