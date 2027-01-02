/** @vitest-environment jsdom */

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { TooltipProvider } from "../tooltip.js";
import { WorkLocationMenu, type WorkLocationMenuLabels } from "./work-location-menu.js";

const LABELS: WorkLocationMenuLabels = {
  selectWorkLocation: "Select work location",
  local: "Local",
  newWorktree: "New Worktree",
  worktrees: "Worktrees",
  searchWorktrees: "Search worktrees",
  noMatches: "No matching worktrees",
};

function createWorktrees(count: number) {
  return [
    { path: "/workspace/repo", isCurrent: true, isMain: true },
    ...Array.from({ length: count }, (_, index) => ({
      path: `/workspace/worktrees/branch-${String(index + 1).padStart(2, "0")}`,
      isCurrent: false,
      isMain: false,
    })),
  ];
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WorkLocationMenu worktree list wheel hover", () => {
  it("keeps the highlighted worktree synced under a stationary pointer during wheel scroll", async () => {
    vi.useFakeTimers();
    const onSelectWorktree = vi.fn();
    render(
      <TooltipProvider>
        <WorkLocationMenu
          workLocation="local"
          labels={LABELS}
          worktrees={createWorktrees(20)}
          onSelectWorktree={onSelectWorktree}
          onWorkLocationChange={vi.fn()}
        />
      </TooltipProvider>,
    );

    const trigger = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${LABELS.selectWorkLocation}"]`,
    )!;
    await act(async () => {
      trigger.click();
    });

    const subTrigger = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.includes(LABELS.worktrees),
    )!;
    await act(async () => {
      subTrigger.click();
    });

    const viewport = document.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    const options = Array.from(viewport.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.length).toBe(20);

    const point = { bubbles: true, clientX: 100, clientY: 160 };
    const originalHitTest = document.elementFromPoint;
    let hit: Element | null = options[1]!;
    document.elementFromPoint = (x, y) => (x === point.clientX && y === point.clientY ? hit : null);

    try {
      await act(async () => {
        options[1]!.dispatchEvent(
          new PointerEvent("pointermove", { ...point, pointerType: "mouse" }),
        );
      });
      expect(options[1]!.getAttribute("aria-selected")).toBe("true");
      expect(options[1]!.hasAttribute("data-highlighted")).toBe(true);

      // Scroll rows past the stationary pointer without firing a native pointermove.
      await act(async () => {
        options[1]!.dispatchEvent(new WheelEvent("wheel", { ...point, deltaY: 120 }));
        viewport.scrollTop = 120;
        hit = options[6]!;
        viewport.dispatchEvent(new Event("scroll"));
        vi.advanceTimersToNextFrame();
      });

      expect(options[6]!.getAttribute("aria-selected")).toBe("true");
      expect(options[6]!.hasAttribute("data-highlighted")).toBe(true);
      expect(options[1]!.hasAttribute("data-highlighted")).toBe(false);
      expect(viewport.scrollTop).toBe(120);

      // Continued momentum scrolling before the previous hover frame clears must not snap scrollTop back.
      await act(async () => {
        viewport.scrollTop = 200;
        hit = options[9]!;
        viewport.dispatchEvent(new Event("scroll"));
        vi.advanceTimersToNextFrame();
      });

      expect(options[9]!.getAttribute("aria-selected")).toBe("true");
      expect(viewport.scrollTop).toBe(200);
    } finally {
      document.elementFromPoint = originalHitTest;
    }
  });
});
