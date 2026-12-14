const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function getFocusableElements(container: ParentNode | null | undefined): HTMLElement[] {
  if (!container) return [];
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (el.closest("[inert], [aria-hidden='true']")) {
      return false;
    }
    return true;
  });
}

export function getNextTrappedFocusTarget<T>(
  focusables: readonly T[],
  activeElement: T | null,
  shiftKey: boolean,
): T | null {
  if (focusables.length === 0) return null;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const currentIndex = activeElement !== null ? focusables.indexOf(activeElement) : -1;

  if (shiftKey) {
    if (currentIndex <= 0) {
      return last;
    }
    return focusables[currentIndex - 1];
  }

  if (currentIndex === -1 || currentIndex >= focusables.length - 1) {
    return first;
  }
  return focusables[currentIndex + 1];
}

export function shouldCloseOnBlurOut(
  container: { contains(node: Node | null): boolean },
  relatedTarget: EventTarget | null,
): boolean {
  if (!relatedTarget) {
    return true;
  }
  if (typeof Node !== "undefined" && !(relatedTarget instanceof Node)) {
    return true;
  }
  return !container.contains(relatedTarget as Node);
}
