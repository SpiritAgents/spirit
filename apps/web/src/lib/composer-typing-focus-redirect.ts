// Chromium dispatches IME input before the renderer receives keydown. Focus
// the composer on click so the IME sees the first character. The keydown
// fallback moves focus and lets the native input pipeline deliver the key.

/** Do not redirect when the target is itself editable or activatable: buttons/links/menu items must keep their Enter/Space semantics. */
export const TYPING_FOCUS_REDIRECT_INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[tabindex]:not([tabindex="-1"])',
  ".xterm",
  ".monaco-editor",
].join(", ");

/** Do not redirect when the target is inside an overlay: keystrokes in dialogs / menus / listboxes belong to the overlay. */
export const TYPING_FOCUS_REDIRECT_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

type TargetLike = Pick<HTMLElement, "tagName" | "isContentEditable" | "closest"> | null;

export type TypingFocusRedirectKeyEvent = Pick<
  KeyboardEvent,
  "defaultPrevented" | "ctrlKey" | "metaKey" | "altKey" | "key"
> & {
  target: EventTarget | null;
};

export function isTypingFocusRedirectEditableTarget(target: TargetLike): boolean {
  if (!target) {
    return false;
  }
  return (
    target.tagName === "TEXTAREA" ||
    target.tagName === "INPUT" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function isInteractiveOrOverlayTarget(target: TargetLike): boolean {
  if (!target) {
    return false;
  }
  return (
    target.closest(TYPING_FOCUS_REDIRECT_INTERACTIVE_SELECTOR) !== null ||
    target.closest(TYPING_FOCUS_REDIRECT_OVERLAY_SELECTOR) !== null
  );
}

/**
 * keydown fallback: for a printable character without modifier keys whose target is neither
 * editable nor interactive, focus should synchronously move into the focused pane's composer
 * (the caller only focuses, without preventDefault).
 */
export function shouldRedirectKeydownToComposer(event: TypingFocusRedirectKeyEvent): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }
  if (event.key.length !== 1) {
    return false;
  }
  const target = event.target as TargetLike;
  if (isTypingFocusRedirectEditableTarget(target)) {
    return false;
  }
  if (isInteractiveOrOverlayTarget(target)) {
    return false;
  }
  return true;
}
