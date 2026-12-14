const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isEditableDropTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const maybeNode = target as {
    nodeType?: number;
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
    parentElement?: EventTarget | null;
    closest?: (selector: string) => unknown;
  };
  const element = maybeNode.nodeType === 3 ? (maybeNode.parentElement ?? null) : maybeNode;
  if (!element || typeof element !== "object") {
    return false;
  }
  const el = element as typeof maybeNode;
  const tagName = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tagName === "TEXTAREA") {
    return true;
  }
  if (tagName === "INPUT") {
    const inputType = typeof el.type === "string" ? el.type.toLowerCase() : "text";
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.closest === "function") {
    return Boolean(el.closest('[contenteditable="true"], [contenteditable=""]'));
  }
  return false;
}

export function shouldPreventUnhandledDropNavigation(
  dataTransfer: Pick<DataTransfer, "types"> | null | undefined,
  target: EventTarget | null,
): boolean {
  if (!dataTransfer) {
    return false;
  }
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes("Files")) {
    return true;
  }
  if (types.includes("text/uri-list") || types.includes("URL")) {
    return !isEditableDropTarget(target);
  }
  return false;
}

export interface DropNavigationEventTarget {
  addEventListener(type: "dragover" | "drop", listener: (event: DragEvent) => void): void;
  removeEventListener(type: "dragover" | "drop", listener: (event: DragEvent) => void): void;
}

/**
 * Installs a bubble-phase fallback guard on window so unhandled file or URL drops
 * outside dedicated drop zones (e.g. composer attachments) never navigate the page.
 */
export function installDocumentDropNavigationGuard(
  target: DropNavigationEventTarget = window,
): () => void {
  const handleDragOver = (event: DragEvent) => {
    if (event.defaultPrevented) {
      return;
    }
    if (!shouldPreventUnhandledDropNavigation(event.dataTransfer, event.target)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "none";
    }
  };

  const handleDrop = (event: DragEvent) => {
    if (event.defaultPrevented) {
      return;
    }
    if (!shouldPreventUnhandledDropNavigation(event.dataTransfer, event.target)) {
      return;
    }
    event.preventDefault();
  };

  target.addEventListener("dragover", handleDragOver);
  target.addEventListener("drop", handleDrop);

  return () => {
    target.removeEventListener("dragover", handleDragOver);
    target.removeEventListener("drop", handleDrop);
  };
}
