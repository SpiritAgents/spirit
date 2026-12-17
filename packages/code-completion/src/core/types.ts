export type CodeCompletionKind = "insert" | "replace" | "delete";

export interface CodeCompletionOperation {
  kind: CodeCompletionKind;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  text?: string;
}

export interface CodeCompletionResult {
  operations: CodeCompletionOperation[];
}

export interface InlineCompletionItemSpec {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  insertText: string;
}

export interface InlineCompletionMapContext {
  lineText: string;
  cursorLine: number;
  cursorColumn: number;
}

/** Delete-span diff preview for Monaco (red highlight + side preview). */
export interface InlineDeleteDiffPreviewSpec {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  deletedText: string;
  previewText: string;
  anchorLineNumber: number;
}
