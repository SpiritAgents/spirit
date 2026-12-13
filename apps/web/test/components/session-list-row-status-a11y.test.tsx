/**
 * @vitest-environment jsdom
 */
import "./setup";

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";

import { SessionListRow } from "@/components/thread-sidebar/session-list-row";
import i18n from "@/lib/i18n";

function renderRow(overrides: Partial<Parameters<typeof SessionListRow>[0]> = {}) {
  return render(
    <RovingFocusGroup orientation="vertical">
      <div>
        <SessionListRow
          sessionId="session-1"
          displayName="Release Notes"
          nested
          selected={false}
          onSelectSession={vi.fn()}
          {...overrides}
        />
      </div>
    </RovingFocusGroup>,
  );
}

describe("SessionListRow status indicator accessibility", () => {
  it("hides the empty nested alignment spacer from assistive technology when no indicator is shown", () => {
    renderRow({ nested: true, isBusy: false, isBlocked: false, showCompletedUnseen: false });

    const button = screen.getByRole("button", { name: "Release Notes" });
    expect(screen.queryByRole("status")).toBeNull();
    const spacer = button.querySelector("span[aria-hidden='true']");
    expect(spacer).not.toBeNull();
  });

  it("exposes running spinner status without an aria-hidden ancestor", () => {
    renderRow({ isBusy: true, isBlocked: false });

    const status = screen.getByRole("status", { name: i18n.t("common.running") });
    expect(status.closest("[aria-hidden='true']")).toBeNull();
    const button = screen.getByRole("button", {
      name: `Release Notes, ${i18n.t("common.running")}`,
    });
    expect(button.contains(status)).toBe(true);
  });

  it("exposes blocked status dot without an aria-hidden ancestor when unselected", () => {
    renderRow({ isBlocked: true, selected: false });

    const status = screen.getByRole("status", { name: i18n.t("threadSidebar.threadBlocked") });
    expect(status.closest("[aria-hidden='true']")).toBeNull();
    const button = screen.getByRole("button", {
      name: `Release Notes, ${i18n.t("threadSidebar.threadBlocked")}`,
    });
    expect(button.contains(status)).toBe(true);
  });

  it("exposes unseen completed status dot without an aria-hidden ancestor when unselected", () => {
    renderRow({ showCompletedUnseen: true, selected: false });

    const status = screen.getByRole("status", { name: i18n.t("threadSidebar.threadCompleted") });
    expect(status.closest("[aria-hidden='true']")).toBeNull();
    const button = screen.getByRole("button", {
      name: `Release Notes, ${i18n.t("threadSidebar.threadCompleted")}`,
    });
    expect(button.contains(status)).toBe(true);
  });

  it("hides the spacer again when selected suppresses blocked/completed dots", () => {
    renderRow({ isBlocked: true, showCompletedUnseen: true, selected: true });

    const button = screen.getByRole("button", { name: "Release Notes" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(button.querySelector("span[aria-hidden='true']")).not.toBeNull();
  });
});
