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
  it.each([
    { label: "common.running", props: { isBusy: true } },
    { label: "threadSidebar.threadBlocked", props: { isBlocked: true } },
    { label: "threadSidebar.threadCompleted", props: { showCompletedUnseen: true } },
  ] as const)("announces $label with the session name", ({ label, props }) => {
    renderRow(props);
    const name = i18n.t(label);
    const status = screen.getByRole("status", { name });
    const button = screen.getByRole("button", { name: `Release Notes, ${name}` });
    expect(button.contains(status)).toBe(true);
  });

  it("suppresses blocked and completed announcements for the selected session", () => {
    renderRow({ isBlocked: true, showCompletedUnseen: true, selected: true });
    screen.getByRole("button", { name: "Release Notes" });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
