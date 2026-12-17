/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SessionListRow, type SessionListRowProps } from "./thread-sidebar-primitives.js";

const TEST_LABELS = {
  running: "Running",
  blocked: "Blocked",
  completed: "Completed",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function renderRow(overrides: Partial<SessionListRowProps> = {}) {
  act(() => {
    root.render(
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
  });
}

describe("SessionListRow status indicator accessibility", () => {
  it("announces the current status alongside the session name", () => {
    for (const [props, label] of [
      [{ isBusy: true }, TEST_LABELS.running],
      [{ isBlocked: true }, TEST_LABELS.blocked],
      [{ showCompletedUnseen: true }, TEST_LABELS.completed],
    ] as const) {
      renderRow(props);
      const button = container.querySelector("button")!;
      expect(button.getAttribute("aria-label")).toBe(`Thread Alpha, ${label}`);
      const status = button.querySelector('[role="status"]');
      expect(status?.getAttribute("aria-label")).toBe(label);
      expect(status?.closest('[aria-hidden="true"]')).toBeNull();
    }

    renderRow({ nested: true, selected: true, isBlocked: true });
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBeNull();
  });
});
