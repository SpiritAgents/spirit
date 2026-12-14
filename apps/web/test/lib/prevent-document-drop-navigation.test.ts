import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  installDocumentDropNavigationGuard,
  shouldPreventUnhandledDropNavigation,
} from "@/lib/prevent-document-drop-navigation";

function createFakeWindow() {
  const listeners = new Map<string, Set<(event: DragEvent) => void>>();
  return {
    addEventListener(type: "dragover" | "drop", listener: (event: DragEvent) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: "dragover" | "drop", listener: (event: DragEvent) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: "dragover" | "drop", event: DragEvent) {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
  };
}

function createFakeDragEvent(options: {
  types: string[];
  target?: EventTarget | null;
  defaultPrevented?: boolean;
  dropEffect?: DataTransfer["dropEffect"];
}) {
  let defaultPrevented = options.defaultPrevented ?? false;
  const dataTransfer = {
    types: options.types,
    dropEffect: options.dropEffect ?? ("copy" as DataTransfer["dropEffect"]),
  };
  return {
    target: options.target ?? ({ tagName: "DIV" } as unknown as EventTarget),
    dataTransfer: dataTransfer as unknown as DataTransfer,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
  } as unknown as DragEvent;
}

describe("prevent-document-drop-navigation", () => {
  test("classifies external file and non-editable URL drops as navigation hazards", () => {
    const divTarget = { tagName: "DIV" } as unknown as EventTarget;
    const textareaTarget = { tagName: "TEXTAREA" } as unknown as EventTarget;
    const textInputTarget = { tagName: "INPUT", type: "text" } as unknown as EventTarget;
    const checkboxTarget = { tagName: "INPUT", type: "checkbox" } as unknown as EventTarget;
    const editableTarget = {
      tagName: "DIV",
      isContentEditable: true,
    } as unknown as EventTarget;

    assert.equal(shouldPreventUnhandledDropNavigation({ types: ["Files"] }, divTarget), true);
    assert.equal(shouldPreventUnhandledDropNavigation({ types: ["Files"] }, textareaTarget), true);
    assert.equal(
      shouldPreventUnhandledDropNavigation({ types: ["text/uri-list"] }, divTarget),
      true,
    );
    assert.equal(shouldPreventUnhandledDropNavigation({ types: ["URL"] }, checkboxTarget), true);

    // Allow dragging URL text into editable text controls and plain text anywhere.
    assert.equal(
      shouldPreventUnhandledDropNavigation({ types: ["text/uri-list"] }, textareaTarget),
      false,
    );
    assert.equal(
      shouldPreventUnhandledDropNavigation({ types: ["text/uri-list"] }, textInputTarget),
      false,
    );
    assert.equal(shouldPreventUnhandledDropNavigation({ types: ["URL"] }, editableTarget), false);
    assert.equal(shouldPreventUnhandledDropNavigation({ types: ["text/plain"] }, divTarget), false);
    assert.equal(shouldPreventUnhandledDropNavigation(null, divTarget), false);
  });

  test("prevents unhandled external file/URL dragover and drop without breaking handled drop zones", () => {
    const fakeWindow = createFakeWindow();
    const dispose = installDocumentDropNavigationGuard(fakeWindow);

    // Unhandled file dragover outside composer is prevented and marked dropEffect=none.
    const unhandledDragOver = createFakeDragEvent({ types: ["Files"], dropEffect: "copy" });
    fakeWindow.dispatch("dragover", unhandledDragOver);
    assert.equal(unhandledDragOver.defaultPrevented, true);
    assert.equal(unhandledDragOver.dataTransfer?.dropEffect, "none");

    // Unhandled file drop outside composer is prevented.
    const unhandledDrop = createFakeDragEvent({ types: ["Files"] });
    fakeWindow.dispatch("drop", unhandledDrop);
    assert.equal(unhandledDrop.defaultPrevented, true);

    // Unhandled URL drop outside editable controls is prevented.
    const unhandledUrlDrop = createFakeDragEvent({ types: ["text/uri-list"] });
    fakeWindow.dispatch("drop", unhandledUrlDrop);
    assert.equal(unhandledUrlDrop.defaultPrevented, true);

    // Already-handled composer dragover preserves its dropEffect.
    const handledComposerDragOver = createFakeDragEvent({
      types: ["Files"],
      defaultPrevented: true,
      dropEffect: "copy",
    });
    fakeWindow.dispatch("dragover", handledComposerDragOver);
    assert.equal(handledComposerDragOver.dataTransfer?.dropEffect, "copy");

    // Plain text dragover is left untouched.
    const textDragOver = createFakeDragEvent({ types: ["text/plain"], dropEffect: "move" });
    fakeWindow.dispatch("dragover", textDragOver);
    assert.equal(textDragOver.defaultPrevented, false);
    assert.equal(textDragOver.dataTransfer?.dropEffect, "move");

    // Dispose unregisters listeners.
    dispose();
    const afterDisposeDrop = createFakeDragEvent({ types: ["Files"] });
    fakeWindow.dispatch("drop", afterDisposeDrop);
    assert.equal(afterDisposeDrop.defaultPrevented, false);
  });
});
