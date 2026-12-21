import { useLayoutEffect, type RefObject } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getSelection, $isRangeSelection, HISTORY_MERGE_TAG, type LexicalEditor } from "lexical";

import { isComposerEditorFocused } from "../host-sync.js";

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
    return editor.registerUpdateListener(
      ({ editorState, prevEditorState, dirtyElements, dirtyLeaves, tags }) => {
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
        const key = editorState.read(() => {
          const selection = $getSelection();
          return $isRangeSelection(selection)
            ? `${selection.anchor.key}:${selection.anchor.offset}:${selection.focus.key}:${selection.focus.offset}`
            : "none";
        });
        if (!contentChanged && key === lastSelection) return;
        lastSelection = key;
        reportSelectionChange();
      },
    );
  }, [editor, isComposingRef, onEditorChange, reportSelectionChange, skipEditorSyncRef]);

  return null;
}
