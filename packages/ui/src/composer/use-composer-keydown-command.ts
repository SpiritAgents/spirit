import { useEffect, type RefObject } from "react";
import { COMMAND_PRIORITY_HIGH, KEY_DOWN_COMMAND, type LexicalEditor } from "lexical";

import { removeInlineChipAtRemovalPoint } from "./composer-inline-chip-caret.js";
import type { RichSegment, SegmentCaret } from "./composer-segment-model.js";
import { lexicalSelectionToSegmentCaret } from "./lexical/caret.js";

export type ComposerCommitSegments = (
  next: RichSegment[],
  caret?: SegmentCaret | null,
  options?: {
    notifyParent?: boolean;
    pushEditor?: boolean;
    finalizeSlashCommand?: boolean;
    /** Host-driven sync: content+selection update without moving focus or scroll. */
    preserveFocusAndScroll?: boolean;
  },
) => void;

export function useComposerKeyDownCommand(options: {
  editor: LexicalEditor;
  segmentsRef: RefObject<RichSegment[]>;
  commitSegments: ComposerCommitSegments;
}): void {
  const { editor, segmentsRef, commitSegments } = options;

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
        if (event.key !== "Backspace" || event.isComposing) {
          return false;
        }
        const segs = segmentsRef.current;
        const rawCaret = lexicalSelectionToSegmentCaret(editor, segs);
        if (!rawCaret) {
          return false;
        }
        const removed = removeInlineChipAtRemovalPoint(segs, rawCaret);
        if (!removed) {
          return false;
        }
        event.preventDefault();
        commitSegments(removed.segments, removed.caret);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [commitSegments, editor, segmentsRef]);
}
