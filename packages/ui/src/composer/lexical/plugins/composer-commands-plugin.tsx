import { useEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { COMMAND_PRIORITY_EDITOR } from "lexical";

import type { ComposerCommitSegments } from "../../use-composer-keydown-command.js";
import {
  INSERT_ATTACHMENT_CHIP_COMMAND,
  INSERT_PLAIN_TEXT_COMMAND,
  INSERT_SKILL_CHIP_COMMAND,
  INSERT_WORKSPACE_FILE_AT_CARET_COMMAND,
  INSERT_WORKSPACE_FILE_REFERENCE_COMMAND,
  INSERT_SESSION_REFERENCE_COMMAND,
  REMOVE_SKILL_SLASH_COMMAND,
  REPLACE_SKILL_SLASH_COMMAND,
} from "../commands.js";
import {
  caretAtEnd,
  emptySegments,
  insertSegmentAtCaret,
  normalizeWorkspaceFilePath,
  replaceComposerQueryInSegments,
  replaceSessionReferenceInSegments,
  replaceSkillSlashQueryInSegments,
  replaceWorkspaceFileReferenceInSegments,
  type RichSegment,
  type SegmentCaret,
} from "../../composer-segment-model.js";

type ComposerCommandsPluginProps = {
  segmentsRef: React.MutableRefObject<RichSegment[]>;
  commitSegments: ComposerCommitSegments;
  getInsertionCaret: () => SegmentCaret;
};

export function ComposerCommandsPlugin({
  segmentsRef,
  commitSegments,
  getInsertionCaret,
}: ComposerCommandsPluginProps) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const unregisterInsertAttachment = editor.registerCommand(
      INSERT_ATTACHMENT_CHIP_COMMAND,
      (payload) => {
        const current = segmentsRef.current;
        const caret = getInsertionCaret();
        editor.focus();
        const { segments: next, caret: nextCaret } = insertSegmentAtCaret(current, caret, payload);
        commitSegments(next, nextCaret);
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterInsertWorkspaceFileAtCaret = editor.registerCommand(
      INSERT_WORKSPACE_FILE_AT_CARET_COMMAND,
      ({ path, sourceTabId }) => {
        const current = segmentsRef.current;
        const caret = getInsertionCaret();
        editor.focus();
        const { segments: next, caret: nextCaret } = insertSegmentAtCaret(current, caret, {
          kind: "workspaceFile",
          path: normalizeWorkspaceFilePath(path),
          ...(sourceTabId ? { sourceTabId } : {}),
        });
        commitSegments(next, nextCaret);
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterInsertWorkspaceFileReference = editor.registerCommand(
      INSERT_WORKSPACE_FILE_REFERENCE_COMMAND,
      ({ path, query }) => {
        editor.focus();
        const { segments: next, caret } = replaceWorkspaceFileReferenceInSegments(
          segmentsRef.current,
          query,
          path,
        );
        commitSegments(next, caret);
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterInsertSessionReference = editor.registerCommand(
      INSERT_SESSION_REFERENCE_COMMAND,
      ({ path, title, content, query }) => {
        editor.focus();
        const { segments: next, caret } = replaceSessionReferenceInSegments(
          segmentsRef.current,
          query,
          { path, title, ...(content !== undefined ? { content } : {}) },
        );
        commitSegments(next, caret);
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterInsertSkillChip = editor.registerCommand(
      INSERT_SKILL_CHIP_COMMAND,
      ({ alias, clearText, query }) => {
        const chip = { kind: "skill", alias } as const;
        const current = clearText ? emptySegments() : segmentsRef.current;
        const result = query
          ? replaceComposerQueryInSegments(current, query, chip)
          : insertSegmentAtCaret(
              current,
              clearText ? caretAtEnd(current) : getInsertionCaret(),
              chip,
            );
        editor.focus();
        commitSegments(result.segments, result.caret, { finalizeSlashCommand: Boolean(query) });
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterInsertPlainText = editor.registerCommand(
      INSERT_PLAIN_TEXT_COMMAND,
      ({ text }) => {
        if (!text) {
          return true;
        }
        const current = segmentsRef.current;
        // Add Context owns focus. Save the insertion point before the DOM selection resets.
        const caret = getInsertionCaret();
        editor.getRootElement()?.focus({ preventScroll: true });
        const { segments: next, caret: nextCaret } = insertSegmentAtCaret(current, caret, {
          kind: "text",
          value: text,
        });
        commitSegments(next, nextCaret);
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterReplaceSkillSlash = editor.registerCommand(
      REPLACE_SKILL_SLASH_COMMAND,
      ({ query, replacement, finalize = false }) => {
        editor.focus();
        const { segments: next, caret } = replaceSkillSlashQueryInSegments(
          segmentsRef.current,
          query,
          replacement,
          finalize,
        );
        commitSegments(next, caret, { finalizeSlashCommand: finalize });
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    const unregisterRemoveSkillSlash = editor.registerCommand(
      REMOVE_SKILL_SLASH_COMMAND,
      ({ query }) => {
        editor.dispatchCommand(REPLACE_SKILL_SLASH_COMMAND, {
          query,
          replacement: "",
          finalize: false,
        });
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );

    return () => {
      unregisterInsertAttachment();
      unregisterInsertWorkspaceFileAtCaret();
      unregisterInsertWorkspaceFileReference();
      unregisterInsertSessionReference();
      unregisterInsertSkillChip();
      unregisterInsertPlainText();
      unregisterReplaceSkillSlash();
      unregisterRemoveSkillSlash();
    };
  }, [commitSegments, editor, getInsertionCaret, segmentsRef]);

  return null;
}
