/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { HooksSettingsPanel } from "@/components/settings/panels/hooks-settings-panel";
import i18n from "@/lib/i18n";
import type { DesktopSnapshot } from "@spiritagent/api/types";

function makeSnapshot(): DesktopSnapshot {
  return {
    hooksList: [],
    workspaceBinding: "project",
  } as unknown as DesktopSnapshot;
}

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
});

afterEach(() => {
  cleanup();
});

test("marks timeout invalid with role=alert and clears stale createError when dialog closes and reopens", () => {
  const onSaveHookEntry = vi.fn();
  const onDeleteHookEntry = vi.fn();

  render(
    <HooksSettingsPanel
      snapshot={makeSnapshot()}
      workspaceBinding="project"
      apiReady
      onSaveHookEntry={onSaveHookEntry}
      onDeleteHookEntry={onDeleteHookEntry}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Add hook" }));

  const timeoutInput = screen.getByLabelText("Timeout (seconds)");
  fireEvent.change(timeoutInput, { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  const alert = screen.getByRole("alert");
  expect(alert.id).toBe("hook-create-error");
  expect(timeoutInput.getAttribute("aria-invalid")).toBe("true");
  expect(timeoutInput.getAttribute("aria-describedby")).toBe("hook-create-error");
  expect(onSaveHookEntry).not.toHaveBeenCalled();

  // Close and reopen the dialog; stale validation error must be cleared.
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Add hook" }));

  expect(screen.queryByRole("alert")).toBeNull();
  const reopenedTimeout = screen.getByLabelText("Timeout (seconds)");
  expect(reopenedTimeout.getAttribute("aria-invalid")).toBeNull();
  expect(reopenedTimeout.getAttribute("aria-describedby")).toBeNull();
});

test("disables Cancel and blocks dismissing Add Hook dialog while hooksBusy is true", () => {
  const onSaveHookEntry = vi.fn();
  const onDeleteHookEntry = vi.fn();

  const { rerender } = render(
    <HooksSettingsPanel
      snapshot={makeSnapshot()}
      workspaceBinding="project"
      apiReady
      hooksBusy={false}
      onSaveHookEntry={onSaveHookEntry}
      onDeleteHookEntry={onDeleteHookEntry}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Add hook" }));
  expect(screen.getByRole("dialog")).toBeTruthy();

  rerender(
    <HooksSettingsPanel
      snapshot={makeSnapshot()}
      workspaceBinding="project"
      apiReady
      hooksBusy
      onSaveHookEntry={onSaveHookEntry}
      onDeleteHookEntry={onDeleteHookEntry}
    />,
  );

  const cancelBtn = screen.getByRole("button", { name: "Cancel" });
  expect((cancelBtn as HTMLButtonElement).disabled).toBe(true);

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();
});
