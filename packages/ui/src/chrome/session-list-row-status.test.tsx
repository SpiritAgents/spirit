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
  it("exposes running spinner to assistive technology without an aria-hidden ancestor", () => {
    renderRow({ isBusy: true, isBlocked: false });

    const button = container.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("Thread Alpha, Running");
    const indicator = container.querySelector<Element>('[aria-label="Running"]');
    expect(indicator).toBeTruthy();
    expect(indicator?.getAttribute("role")).toBe("status");
    expect(indicator?.getAttribute("aria-hidden")).toBeNull();
    expect(indicator?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it("exposes blocked and completed status dots without an aria-hidden ancestor", () => {
    renderRow({ isBlocked: true, selected: false });
    expect(container.querySelector<HTMLButtonElement>("button")?.getAttribute("aria-label")).toBe(
      "Thread Alpha, Blocked",
    );
    const blockedDot = container.querySelector<HTMLElement>(
      '[role="status"][aria-label="Blocked"]',
    );
    expect(blockedDot).toBeTruthy();
    expect(blockedDot?.closest('[aria-hidden="true"]')).toBeNull();

    renderRow({ showCompletedUnseen: true, selected: false });
    expect(container.querySelector<HTMLButtonElement>("button")?.getAttribute("aria-label")).toBe(
      "Thread Alpha, Completed",
    );
    const completedDot = container.querySelector<HTMLElement>(
      '[role="status"][aria-label="Completed"]',
    );
    expect(completedDot).toBeTruthy();
    expect(completedDot?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it("keeps aria-hidden on empty leading spacers for nested rows without a visible status indicator", () => {
    renderRow({ nested: true, isBusy: false, isBlocked: false, showCompletedUnseen: false });

    const button = container.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBeNull();
    const spacer = button.firstElementChild;
    expect(spacer?.tagName).toBe("SPAN");
    expect(spacer?.getAttribute("aria-hidden")).toBe("true");
    expect(spacer?.childElementCount).toBe(0);

    // Selected blocked row hides the dot, so its nested spacer remains aria-hidden.
    renderRow({ nested: true, selected: true, isBlocked: true });
    const selectedButton = container.querySelector<HTMLButtonElement>("button")!;
    expect(selectedButton.getAttribute("aria-label")).toBeNull();
    const selectedSpacer = selectedButton.firstElementChild;
    expect(selectedSpacer?.getAttribute("aria-hidden")).toBe("true");
    expect(selectedSpacer?.childElementCount).toBe(0);
  });
});
