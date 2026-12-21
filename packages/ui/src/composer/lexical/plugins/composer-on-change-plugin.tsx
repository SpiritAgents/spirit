import { useLayoutEffect, type RefObject } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getSelection,
  $isRangeSelection,
  HISTORY_MERGE_TAG,
  type LexicalEditor,
  type RangeSelection,
} from "lexical";

import { isComposerEditorFocused } from "../host-sync.js";
import { $isSpiritChipNode } from "../nodes/spirit-chip-node.js";

function $getChipAfterCaret(selection: RangeSelection, editor: LexicalEditor): HTMLElement | null {
  const { anchor } = selection;
  if (!selection.isCollapsed() || anchor.type !== "element" || anchor.offset === 0) return null;
  const next = anchor.getNode().getChildAtIndex(anchor.offset);
  return $isSpiritChipNode(next) && $isSpiritChipNode(next.getPreviousSibling())
    ? editor.getElementByKey(next.getKey())
    : null;
}

type ComposerOnChangePluginProps = {
  skipEditorSyncRef: RefObject<boolean>;
  isComposingRef: RefObject<boolean>;
  onEditorChange(editor: LexicalEditor): void;
  reportSelectionChange?: () => void;
};

export function ComposerOnChangePlugin({
  skipEditorSyncRef,
  isComposingRef,
  onEditorChange,
  reportSelectionChange,
}: ComposerOnChangePluginProps) {
  const [editor] = useLexicalComposerContext();
  useLayoutEffect(() => {
    let lastSelection = "";
    let chipAfterCaret: HTMLElement | null = null;
    const unregister = editor.registerUpdateListener(
      ({ editorState, prevEditorState, dirtyElements, dirtyLeaves, tags }) => {
        // Adjacent chips can share a plain-text offset. Use the actual Lexical
        // boundary even when the host doesn't subscribe to selection changes.
        const { key, nextChip } = editorState.read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return { key: "none", nextChip: null };
          const { anchor, focus } = selection;
          return {
            key: `${anchor.key}:${anchor.offset}:${focus.key}:${focus.offset}`,
            nextChip: $getChipAfterCaret(selection, editor),
          };
        });
        if (nextChip !== chipAfterCaret) {
          chipAfterCaret?.removeAttribute("data-caret-before");
          nextChip?.setAttribute("data-caret-before", "");
          chipAfterCaret = nextChip;
        }
        if (isComposingRef.current) return;

        // Caret offsets are clamped to the committed segments. Keep both steps in
        // one listener so a rerender cannot reorder the two subscriptions.
        const contentChanged = dirtyElements.size > 0 || dirtyLeaves.size > 0;
        if (
          contentChanged &&
          !skipEditorSyncRef.current &&
          !tags.has(HISTORY_MERGE_TAG) &&
          !prevEditorState.isEmpty()
        ) {
          onEditorChange(editor);
        }
        if (!reportSelectionChange || !isComposerEditorFocused(editor)) return;
        if (!contentChanged && key === lastSelection) return;
        lastSelection = key;
        reportSelectionChange();
      },
    );
    return () => {
      unregister();
      chipAfterCaret?.removeAttribute("data-caret-before");
    };
  }, [editor, isComposingRef, onEditorChange, reportSelectionChange, skipEditorSyncRef]);

  return null;
}
