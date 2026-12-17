import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useLayoutEffect, type RefObject } from "react";
import type { LexicalEditor } from "lexical";

import { caretAtEnd } from "../../composer-segment-model.js";
import { normalizeCaretForInlineAttachmentChips } from "../../composer-inline-chip-caret.js";
import { composerHostSyncTagsForEditor } from "../host-sync.js";
import { richSegmentsToEditorState } from "../bridge/index.js";
import { segmentCaretToLexicalSelection } from "../caret.js";
import type { RichSegment } from "../../composer-segment-model.js";

type ComposerSegmentsHydratePluginProps = {
  editorRef: RefObject<LexicalEditor | null>;
  segmentsRef: RefObject<RichSegment[]>;
  skipEditorSyncRef: RefObject<boolean>;
  mountHydratedRef: RefObject<boolean>;
};

/** One-shot mount hydrate: push current segment state into Lexical. */
export function ComposerSegmentsHydratePlugin({
  editorRef,
  segmentsRef,
  skipEditorSyncRef,
  mountHydratedRef,
}: ComposerSegmentsHydratePluginProps) {
  const [editor] = useLexicalComposerContext();

  useLayoutEffect(() => {
    editorRef.current = editor;
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  useLayoutEffect(() => {
    if (mountHydratedRef.current) {
      return;
    }
    mountHydratedRef.current = true;
    // Defer out of the layout-effect window: with chip decorators present, the mount push makes
    // @lexical/react flushSync synchronously, which React dev-mode flags when it happens inside
    // a layout effect. The microtask still lands before first paint, so nothing flashes.
    queueMicrotask(() => {
      const segments = segmentsRef.current;
      skipEditorSyncRef.current = true;
      const tag = composerHostSyncTagsForEditor(editor);
      richSegmentsToEditorState(segments, editor, { tag });
      segmentCaretToLexicalSelection(
        editor,
        segments,
        normalizeCaretForInlineAttachmentChips(segments, caretAtEnd(segments)),
        { tag },
      );
      skipEditorSyncRef.current = false;
    });
  }, [editor, mountHydratedRef, segmentsRef, skipEditorSyncRef]);

  return null;
}
