import { Direction } from "radix-ui";

/**
 * Reads the resolved document writing direction from `<html dir>`.
 * Safe in SSR / headless test environments where `document` may be absent.
 */
export function isDocumentRtl(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): boolean {
  const root = doc?.documentElement;
  if (!root) {
    return false;
  }
  const attr = root.dir?.toLowerCase();
  if (attr === "rtl") {
    return true;
  }
  if (attr === "ltr") {
    return false;
  }
  const view = doc.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    return view.getComputedStyle(root).direction === "rtl";
  }
  return false;
}

/**
 * Reads the computed writing direction of a specific element (falling back to document direction).
 */
export function isElementRtl(element: Element | null | undefined): boolean {
  if (!element) {
    return isDocumentRtl();
  }
  const dirAttr = element.getAttribute("dir")?.toLowerCase();
  if (dirAttr === "rtl") {
    return true;
  }
  if (dirAttr === "ltr") {
    return false;
  }
  const ownerDoc = element.ownerDocument;
  const view = ownerDoc?.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    const computed = view.getComputedStyle(element).direction;
    if (computed === "rtl") {
      return true;
    }
    if (computed === "ltr") {
      return false;
    }
  }
  return isDocumentRtl(ownerDoc ?? undefined);
}

/** Reactive boolean for whether the active UI direction is RTL. */
export function useIsRtl(): boolean {
  return Direction.useDirection() === "rtl";
}
