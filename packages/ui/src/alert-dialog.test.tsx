/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AlertDialog } from "./alert-dialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

function renderAlertDialog(element: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
}

describe("AlertDialog", () => {
  it("focuses the Cancel button by default for destructive dialogs and refuses bare Enter confirmation", () => {
    const onConfirm = vi.fn();
    renderAlertDialog(
      <AlertDialog
        open
        onOpenChange={() => {}}
        title="Delete Item"
        description="This action cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={onConfirm}
      />,
    );

    const content = document.querySelector<HTMLElement>('[data-slot="alert-dialog-content"]');
    const cancelButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "Cancel",
    );
    const confirmButton = document.querySelector<HTMLButtonElement>(
      '[data-slot="alert-dialog-action"]',
    );

    expect(content).not.toBeNull();
    expect(cancelButton).not.toBeNull();
    expect(confirmButton).not.toBeNull();
    expect(document.activeElement).toBe(cancelButton);
    expect(content?.className.split(/\s+/)).toContain("focus-visible:ring-2");
    expect(content?.className.split(/\s+/)).toContain("focus-visible:ring-ring/50");

    // Even if focus moves to the dialog container, bare Enter must not confirm a destructive dialog.
    act(() => {
      content?.focus();
      content?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();

    // Explicit click on the destructive confirm button still works.
    act(() => {
      confirmButton?.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("focuses the confirm button for non-destructive dialogs and guards content Enter against modifier keys", () => {
    const onConfirm = vi.fn();
    renderAlertDialog(
      <AlertDialog
        open
        onOpenChange={() => {}}
        variant="default"
        title="Apply Changes"
        confirmLabel="Apply"
        cancelLabel="Cancel"
        onConfirm={onConfirm}
      />,
    );

    const content = document.querySelector<HTMLElement>('[data-slot="alert-dialog-content"]');
    const confirmButton = document.querySelector<HTMLButtonElement>(
      '[data-slot="alert-dialog-action"]',
    );

    expect(confirmButton).not.toBeNull();
    expect(document.activeElement).toBe(confirmButton);

    // Move focus to the non-interactive dialog surface and verify modified Enter keys are ignored.
    act(() => {
      content?.focus();
      for (const modifier of [
        { metaKey: true },
        { ctrlKey: true },
        { altKey: true },
        { shiftKey: true },
      ]) {
        content?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...modifier }),
        );
      }
    });
    expect(onConfirm).not.toHaveBeenCalled();

    // Plain Enter on non-interactive content confirms non-destructive dialogs.
    act(() => {
      content?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
