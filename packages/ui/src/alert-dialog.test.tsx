/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "./test/render.js";
import { AlertDialog } from "./alert-dialog.js";

describe("AlertDialog", () => {
  it("blocks dismissal and repeated submission while an action is pending", () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    const view = (busy: boolean) => (
      <AlertDialog
        open
        busy={busy}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
        variant="default"
        title="Apply Changes"
        confirmLabel="Apply"
        cancelLabel="Cancel"
      />
    );
    render(view(true));
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    const pressKey = (key: string) => {
      act(() => {
        dialog.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      });
    };
    pressKey("Enter");
    pressKey("Escape");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    render(view(false));
    pressKey("Escape");
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("focuses the Cancel button by default for destructive dialogs and refuses bare Enter confirmation", async () => {
    const onConfirm = vi.fn();
    render(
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
    await vi.waitFor(() => expect(document.activeElement).toBe(cancelButton));

    act(() => {
      content?.focus();
      content?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => {
      confirmButton?.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("focuses the confirm button for non-destructive dialogs and guards content Enter against modifier keys", async () => {
    const onConfirm = vi.fn();
    render(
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
    await vi.waitFor(() => expect(document.activeElement).toBe(confirmButton));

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

    act(() => {
      content?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
