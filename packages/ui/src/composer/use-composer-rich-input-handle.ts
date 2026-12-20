import { useCallback, useImperativeHandle, type ForwardedRef, type RefObject } from "react";
import type { LexicalEditor } from "lexical";

import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import {
  caretToPlainTextOffset,
  type ActiveSkillSlashQuery,
  type ActiveWorkspaceFileReferenceQuery,
  type RichSegment,
} from "./composer-segment-model.js";
import type { FileSnippetAttachment } from "./file-snippet-attachment.js";
import type { GitCommitAttachment } from "./git-commit-attachment.js";
import { focusComposerAtEnd, lexicalSelectionToSegmentCaret } from "./lexical/caret.js";
import {
  INSERT_ATTACHMENT_CHIP_COMMAND,
  INSERT_PLAIN_TEXT_COMMAND,
  INSERT_SESSION_REFERENCE_COMMAND,
  INSERT_SKILL_CHIP_COMMAND,
  INSERT_WORKSPACE_FILE_AT_CARET_COMMAND,
  INSERT_WORKSPACE_FILE_REFERENCE_COMMAND,
  REMOVE_SKILL_SLASH_COMMAND,
  REPLACE_SKILL_SLASH_COMMAND,
} from "./lexical/commands.js";
import type { MessageQuoteAttachment } from "./message-quote-attachment.js";
import type { PrDiffAttachment } from "./pr-diff-attachment.js";
import type { TerminalSnippetAttachment } from "./terminal-snippet-attachment.js";
import type { ComposerSegmentSyncState } from "./use-composer-segment-sync.js";

export type InsertSkillChipOptions = {
  /** Drop existing composer text; use when prefilling from settings or similar. */
  clearText?: boolean;
  /** Append a trailing space after the chip for natural-language follow-up. */
  appendTrailingSpace?: boolean;
};

export type ComposerRichInputHandle = {
  focus(): void;
  focusAtEnd(): void;
  insertAttachment(a: BrowserElementAttachment): void;
  insertPrDiffAttachment(attachment: PrDiffAttachment): void;
  insertGitCommitAttachment(attachment: GitCommitAttachment): void;
  insertTerminalSnippet(attachment: TerminalSnippetAttachment): void;
  insertFileSnippet(attachment: FileSnippetAttachment): void;
  insertMessageQuote(attachment: MessageQuoteAttachment): void;
  insertWorkspaceFileReference(
    path: string,
    query: ActiveWorkspaceFileReferenceQuery,
    finalize?: boolean,
  ): void;
  /** Replace an @ query, or insert at the editor's last caret when no query is supplied. */
  insertSessionReference(
    session: { path: string; title: string; content?: string; sessionId?: string },
    query?: ActiveWorkspaceFileReferenceQuery,
    finalize?: boolean,
  ): void;
  insertWorkspaceFileAtCaret(path: string, sourceTabId?: string): void;
  insertSkillChip(alias: string, options?: InsertSkillChipOptions): void;
  replaceSkillSlashQuery(
    query: ActiveSkillSlashQuery,
    replacement: string,
    finalize?: boolean,
  ): void;
  removeSkillSlashQuery(query: ActiveSkillSlashQuery): void;
  insertPlainTextAtCaret(text: string): void;
  getSegments(): RichSegment[];
  setSegments(segments: RichSegment[]): void;
  getPlainTextCaretClientRect(plainTextOffset: number): DOMRect | null;
};

export function useComposerRichInputHandle(options: {
  ref: ForwardedRef<ComposerRichInputHandle>;
  editor: LexicalEditor;
  contentEditableRef: RefObject<HTMLDivElement | null>;
  sync: ComposerSegmentSyncState;
}): void {
  const { ref, editor, contentEditableRef, sync } = options;
  const { segmentsRef, reportSelectionChange, applySegments } = sync;

  const getSegments = useCallback((): RichSegment[] => segmentsRef.current, [segmentsRef]);

  const insertAttachment = useCallback(
    (a: BrowserElementAttachment) => {
      editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
        kind: "element",
        attachment: a,
      });
    },
    [editor],
  );

  const insertPrDiffAttachment = useCallback(
    (attachment: PrDiffAttachment) => {
      editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
        kind: "prDiff",
        attachment,
      });
    },
    [editor],
  );

  const insertGitCommitAttachment = useCallback(
    (attachment: GitCommitAttachment) => {
      editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
        kind: "gitCommit",
        attachment,
      });
    },
    [editor],
  );

  const insertTerminalSnippet = useCallback(
    (attachment: TerminalSnippetAttachment) => {
      editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
        kind: "terminalSnippet",
        attachment,
      });
    },
    [editor],
  );

  const insertFileSnippet = useCallback(
    (attachment: FileSnippetAttachment) => {
      editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
        kind: "fileSnippet",
        attachment,
      });
    },
    [editor],
  );

  const insertMessageQuote = useCallback(
    (attachment: MessageQuoteAttachment) => {
      editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
        kind: "messageQuote",
        attachment,
      });
    },
    [editor],
  );

  const insertWorkspaceFileReference = useCallback(
    (path: string, query: ActiveWorkspaceFileReferenceQuery, finalize = true) => {
      editor.dispatchCommand(INSERT_WORKSPACE_FILE_REFERENCE_COMMAND, {
        path,
        query,
        finalize,
      });
    },
    [editor],
  );

  const insertSessionReference = useCallback(
    (
      session: { path: string; title: string; content?: string; sessionId?: string },
      query?: ActiveWorkspaceFileReferenceQuery,
      finalize = true,
    ) => {
      if (!query) {
        editor.dispatchCommand(INSERT_ATTACHMENT_CHIP_COMMAND, {
          ...session,
          kind: "sessionReference",
        });
        return;
      }
      editor.dispatchCommand(INSERT_SESSION_REFERENCE_COMMAND, {
        path: session.path,
        title: session.title,
        ...(session.content !== undefined ? { content: session.content } : {}),
        ...(session.sessionId ? { sessionId: session.sessionId } : {}),
        query,
        finalize,
      });
    },
    [editor],
  );

  const insertWorkspaceFileAtCaret = useCallback(
    (path: string, sourceTabId?: string) => {
      editor.dispatchCommand(INSERT_WORKSPACE_FILE_AT_CARET_COMMAND, { path, sourceTabId });
    },
    [editor],
  );

  const replaceSkillSlashQuery = useCallback(
    (query: ActiveSkillSlashQuery, replacement: string, finalize = false) => {
      editor.dispatchCommand(REPLACE_SKILL_SLASH_COMMAND, {
        query,
        replacement,
        finalize,
      });
    },
    [editor],
  );

  const removeSkillSlashQuery = useCallback(
    (query: ActiveSkillSlashQuery) => {
      editor.dispatchCommand(REMOVE_SKILL_SLASH_COMMAND, { query });
    },
    [editor],
  );

  const insertPlainTextAtCaret = useCallback(
    (text: string) => {
      editor.dispatchCommand(INSERT_PLAIN_TEXT_COMMAND, { text });
    },
    [editor],
  );

  const insertSkillChip = useCallback(
    (alias: string, chipOptions?: InsertSkillChipOptions) => {
      editor.dispatchCommand(INSERT_SKILL_CHIP_COMMAND, {
        alias,
        clearText: chipOptions?.clearText,
        appendTrailingSpace: chipOptions?.appendTrailingSpace,
      });
    },
    [editor],
  );

  const focusAtEnd = useCallback(() => {
    focusComposerAtEnd(editor, segmentsRef.current);
    reportSelectionChange();
  }, [editor, reportSelectionChange, segmentsRef]);

  const getPlainTextCaretClientRect = useCallback(
    (plainTextOffset: number): DOMRect | null => {
      const root = contentEditableRef.current;
      if (!root) {
        return null;
      }

      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) {
        return null;
      }
      const range = selection.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) {
        return null;
      }

      const caret = lexicalSelectionToSegmentCaret(editor, segmentsRef.current);
      if (!caret || caretToPlainTextOffset(segmentsRef.current, caret) !== plainTextOffset) {
        return null;
      }
      return range.cloneRange().getBoundingClientRect();
    },
    [contentEditableRef, editor, segmentsRef],
  );

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        contentEditableRef.current?.focus({ preventScroll: true });
        editor.focus();
      },
      focusAtEnd,
      insertAttachment,
      insertPrDiffAttachment,
      insertGitCommitAttachment,
      insertTerminalSnippet,
      insertFileSnippet,
      insertMessageQuote,
      insertWorkspaceFileReference,
      insertSessionReference,
      insertWorkspaceFileAtCaret,
      insertSkillChip,
      replaceSkillSlashQuery,
      removeSkillSlashQuery,
      insertPlainTextAtCaret,
      getSegments,
      setSegments: (next: RichSegment[]) => applySegments(next),
      getPlainTextCaretClientRect,
    }),
    [
      contentEditableRef,
      editor,
      insertAttachment,
      insertPrDiffAttachment,
      insertGitCommitAttachment,
      insertTerminalSnippet,
      insertFileSnippet,
      insertMessageQuote,
      insertWorkspaceFileReference,
      insertSessionReference,
      insertWorkspaceFileAtCaret,
      replaceSkillSlashQuery,
      removeSkillSlashQuery,
      insertPlainTextAtCaret,
      insertSkillChip,
      focusAtEnd,
      getSegments,
      getPlainTextCaretClientRect,
      applySegments,
    ],
  );
}
