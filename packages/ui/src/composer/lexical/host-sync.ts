import {
  SKIP_DOM_SELECTION_TAG,
  SKIP_SCROLL_INTO_VIEW_TAG,
  SKIP_SELECTION_FOCUS_TAG,
  type LexicalEditor,
} from "lexical";

/** Host-driven syncs must not move focus or scroll any ancestor to reveal the caret. */
export const COMPOSER_HOST_SYNC_TAGS = [SKIP_SELECTION_FOCUS_TAG, SKIP_SCROLL_INTO_VIEW_TAG];

/** Returns whether `editor`'s root element currently contains DOM focus. */
export function isComposerEditorFocused(editor: LexicalEditor): boolean {
  const root = editor.getRootElement();
  const active = typeof document !== "undefined" ? document.activeElement : null;
  return Boolean(root && active && root.contains(active));
}

/**
 * Update tags for host-driven Lexical syncs (mount hydrate, controlled `segments`, mode/loop chips).
 *
 * When the editor does not currently own DOM focus, include `SKIP_DOM_SELECTION_TAG`:
 * `SKIP_SELECTION_FOCUS_TAG` only skips an explicit `root.focus()`, whereas Lexical's
 * `setDOMSelectionBaseAndExtent()` on an unfocused `contenteditable` still moves Chromium's
 * activeElement and OS IME anchor into that editor. When the editor already owns focus, keep DOM
 * selection reconciliation so the caret survives `root.clear()`.
 */
export function composerHostSyncTagsForEditor(editor: LexicalEditor): string[] {
  return isComposerEditorFocused(editor)
    ? COMPOSER_HOST_SYNC_TAGS
    : [SKIP_DOM_SELECTION_TAG, ...COMPOSER_HOST_SYNC_TAGS];
}
