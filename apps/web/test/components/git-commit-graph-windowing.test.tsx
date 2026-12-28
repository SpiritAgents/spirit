/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { GitCommitGraph } from "@/components/git-commit-graph";
import type {
  GitCommitGraphRow,
  GitCommitRecord,
  GitHistorySnapshot,
} from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

// The virtualizer keeps a timer after a scroll, which must not outlive the test environment.
beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  if (origOffsetHeight) {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
  }
  if (origClientHeight) {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
  }
});

function makeBranchedHistory(count: number): GitHistorySnapshot {
  const commits: GitCommitRecord[] = Array.from({ length: count }, (_, i) => ({
    oid: `oid-${String(i).padStart(4, "0")}`,
    parents: i + 1 < count ? [`oid-${String(i + 1).padStart(4, "0")}`] : [],
    subject: `Commit ${i}`,
    author: "Dev",
    authoredAt: "2026-01-01T00:00:00Z",
    refs: i === 0 ? ["main"] : [],
  }));
  // Keep a long-running passing lane 2 across rows 5..990 plus periodic merges on lane 1.
  const rows: GitCommitGraphRow[] = commits.map((commit, i) => ({
    commit,
    lane: i % 6 === 2 || i % 6 === 3 ? 1 : 0,
    laneCount: 3,
    passingLanes: [
      ...(i % 6 === 2 || i % 6 === 3 ? [0] : []),
      ...(i >= 5 && i <= count - 10 ? [2] : []),
    ],
    mergeLanes: i % 6 === 1 ? [1] : [],
  }));
  return {
    isRepository: true,
    commits,
    logCommits: commits,
    hasMore: false,
    rows,
  };
}

test("GitCommitGraph windows lane SVG height and paths while preserving cross-viewport passing lanes", () => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get() {
      return this.getAttribute("data-slot") === "scroll-area-viewport" ? 480 : 32;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return this.getAttribute("data-slot") === "scroll-area-viewport" ? 480 : 32;
    },
  });

  const history = makeBranchedHistory(1000);
  const { container } = render(
    <TooltipProvider>
      <UiTestProviders>
        <GitCommitGraph history={history} loading={false} />
      </UiTestProviders>
    </TooltipProvider>,
  );

  const svg = container.querySelector("svg")!;
  expect(svg).not.toBeNull();
  const initialHeight = Number(svg.getAttribute("height"));
  expect(initialHeight).toBeGreaterThan(0);
  expect(initialHeight).toBeLessThan(3000);
  expect(svg.querySelectorAll("path").length).toBeLessThan(60);

  // Scroll deep into the middle of the 1,000-commit history.
  const viewport = container.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  viewport.scrollTop = 16000;
  fireEvent.scroll(viewport);

  const scrolledSvg = container.querySelector("svg")!;
  const scrolledHeight = Number(scrolledSvg.getAttribute("height"));
  expect(scrolledHeight).toBeGreaterThan(0);
  expect(scrolledHeight).toBeLessThan(3000);
  expect(scrolledSvg.style.transform).toMatch(/^translateY\(\d+px\)$/);
  // Long-running passing lane 2 (x = 4 + 2*16 + 8 = 44) must still be rendered in the scrolled window.
  const allPathDs = Array.from(scrolledSvg.querySelectorAll("path")).map(
    (pathEl) => pathEl.getAttribute("d") ?? "",
  );
  expect(allPathDs.some((d) => d.includes("M 44 "))).toBe(true);
});
