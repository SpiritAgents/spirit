/** @vitest-environment jsdom */

import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { SessionListRow, type SessionListRowProps } from "./thread-sidebar-primitives.js";

const TEST_LABELS = {
  running: "Running",
  blocked: "Blocked",
  completed: "Completed",
};

function renderRow(overrides: Partial<SessionListRowProps> = {}) {
  return render(
    <SessionListRow
      sessionKey="session-1"
      displayName="Thread Alpha"
      nested={false}
      selected={false}
      labels={TEST_LABELS}
      onSelect={vi.fn()}
      {...overrides}
    />,
  );
}

describe("SessionListRow status indicator accessibility", () => {
  it("announces the current status alongside the session name", () => {
    for (const [props, label] of [
      [{ isBusy: true }, TEST_LABELS.running],
      [{ isBlocked: true }, TEST_LABELS.blocked],
      [{ showCompletedUnseen: true }, TEST_LABELS.completed],
    ] as const) {
      const container = renderRow(props);
      const button = container.querySelector("button")!;
      expect(button.getAttribute("aria-label")).toBe(`Thread Alpha, ${label}`);
      const status = button.querySelector('[role="status"]');
      expect(status?.getAttribute("aria-label")).toBe(label);
      expect(status?.closest('[aria-hidden="true"]')).toBeNull();
    }

    const container = renderRow({ nested: true, selected: true, isBlocked: true });
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBeNull();
  });
});
