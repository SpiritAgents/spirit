import { useEffect, type RefObject } from "react";
import { COMMAND_PRIORITY_HIGH, KEY_DOWN_COMMAND, type LexicalEditor } from "lexical";

import { isCaretAtAgentModeRemovalPoint } from "./composer-agent-mode-segments.js";
import { normalizeCaretForComposer } from "./composer-caret-normalize.js";
import {
  isCaretAtInlineChipRemovalPoint,
  removeInlineChipAtRemovalPoint,
} from "./composer-inline-chip-caret.js";
import { isCaretAtLoopRemovalPoint } from "./composer-loop-segments.js";
import type { RichSegment, SegmentCaret } from "./composer-segment-model.js";
import {
  isCaretOnStructuralChipLeadingSpacer,
  isStructuralChipInsertedSpacerOnly,
  structuralChipKindBeforeCaret,
  trimStructuralChipLeadingSpacerAtCaret,
} from "./composer-structural-chip-caret.js";
import { lexicalSelectionToSegmentCaret } from "./lexical/caret.js";

export type ComposerCommitSegments = (
  next: RichSegment[],
  caret?: SegmentCaret | null,
  options?: {
    notifyParent?: boolean;
    syncLoop?: boolean;
    syncAgentMode?: boolean;
    pushEditor?: boolean;
    /** Host-driven sync: content+selection update without moving focus or scroll. */
    preserveFocusAndScroll?: boolean;
  },
) => void;

export function useComposerKeyDownCommand(options: {
  editor: LexicalEditor;
  segmentsRef: RefObject<RichSegment[]>;
  commitSegments: ComposerCommitSegments;
  removeLoopChip: () => void;
  removeAgentModeChip: () => void;
}): void {
  const { editor, segmentsRef, commitSegments, removeLoopChip, removeAgentModeChip } = options;

  useEffect(() => {
    return editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event: globalThis.KeyboardEvent) => {
        if (
          event.key === "Enter" &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.isComposing
        ) {
          return true;
        }
        if (event.key !== "Backspace") {
          return false;
        }
        const segs = segmentsRef.current;
        const rawCaret = lexicalSelectionToSegmentCaret(editor, segs);
        if (!rawCaret) {
          return false;
        }
        const caret = normalizeCaretForComposer(segs, rawCaret);

        if (isCaretAtLoopRemovalPoint(segs, caret)) {
          event.preventDefault();
          removeLoopChip();
          return true;
        }
        if (isCaretAtAgentModeRemovalPoint(segs, caret)) {
          event.preventDefault();
          removeAgentModeChip();
          return true;
        }
        if (isCaretOnStructuralChipLeadingSpacer(segs, caret)) {
          if (isStructuralChipInsertedSpacerOnly(segs, caret)) {
            const chipKind = structuralChipKindBeforeCaret(segs, caret);
            event.preventDefault();
            if (chipKind === "loop") {
              removeLoopChip();
            } else if (chipKind === "plan" || chipKind === "ask" || chipKind === "debug") {
              removeAgentModeChip();
            }
            return true;
          }
          const trimmed = trimStructuralChipLeadingSpacerAtCaret(segs, caret);
          if (trimmed) {
            event.preventDefault();
            commitSegments(trimmed.segments, trimmed.caret);
            return true;
          }
        }
        if (isCaretAtInlineChipRemovalPoint(segs, caret)) {
          const removed = removeInlineChipAtRemovalPoint(segs, caret);
          if (removed) {
            event.preventDefault();
            commitSegments(removed.segments, removed.caret);
            return true;
          }
        }
        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [commitSegments, editor, removeAgentModeChip, removeLoopChip, segmentsRef]);
}
