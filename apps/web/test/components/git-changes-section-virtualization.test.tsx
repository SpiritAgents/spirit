/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { GitChangesSection } from "@/components/git-changes-section";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopGitSnapshot,
  GitWorkingTreeChange,
  GitWorkingTreeSnapshot,
} from "@spiritagent/api/types";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeChanges(count: number): GitWorkingTreeChange[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `src/module-${Math.floor(index / 20)}/file-${index}.ts`,
    indexStatus: index % 2 === 0 ? " " : "?",
    worktreeStatus: index % 2 === 0 ? "M" : "?",
    code: index % 2 === 0 ? "M" : "??",
  }));
}

const gitSnapshot: DesktopGitSnapshot = {
  isRepository: true,
  branch: "main",
  branches: ["main"],
  aheadCount: 0,
  behindCount: 0,
  hasChanges: true,
  needsPush: false,
  revision: 1,
};

test("GitChangesSection renders small change lists directly and virtualizes large lists (>50 files)", () => {
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("data-slot") === "scroll-area-viewport" ? 320 : 26;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("data-slot") === "scroll-area-viewport" ? 320 : 300;
    },
  });

  try {
    const smallTree: GitWorkingTreeSnapshot = {
      isRepository: true,
      changes: makeChanges(12),
    };
    const smallRender = render(
      <TooltipProvider>
        <GitChangesSection
          gitSnapshot={gitSnapshot}
          workingTree={smallTree}
          loading={false}
          hasChanges
          onGitChip={async () => true}
        />
      </TooltipProvider>,
    );
    expect(smallRender.container.querySelector('[data-git-changes-virtualized="true"]')).toBeNull();
    expect(smallRender.container.querySelectorAll("li")).toHaveLength(12);
    smallRender.unmount();

    const onOpenChangedFile = vi.fn();
    const largeTree: GitWorkingTreeSnapshot = {
      isRepository: true,
      changes: makeChanges(300),
    };
    const largeRender = render(
      <TooltipProvider>
        <GitChangesSection
          gitSnapshot={gitSnapshot}
          workingTree={largeTree}
          loading={false}
          hasChanges
          onGitChip={async () => true}
          onOpenChangedFile={onOpenChangedFile}
        />
      </TooltipProvider>,
    );

    expect(
      largeRender.container.querySelector('[data-git-changes-virtualized="true"]'),
    ).not.toBeNull();
    const renderedRows = largeRender.container.querySelectorAll('[role="listitem"]');
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(80);

    const firstButton = renderedRows[0]!.querySelector("button");
    expect(firstButton).not.toBeNull();
    fireEvent.click(firstButton!);
    expect(onOpenChangedFile).toHaveBeenCalledWith("src/module-0/file-0.ts");
  } finally {
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
    }
    if (originalOffsetWidth) {
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
    }
  }
});
