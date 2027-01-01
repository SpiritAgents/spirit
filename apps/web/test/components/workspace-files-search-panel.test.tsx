/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceFilesSearchPanel } from "@/components/workspace-files-search-panel";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { WorkspaceContentSearchResult } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class MockResizeObserver {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        const height = target.hasAttribute("data-index") ? 26 : 400;
        this.callback(
          [
            {
              target,
              contentRect: {
                x: 0,
                y: 0,
                top: 0,
                left: 0,
                bottom: height,
                right: 300,
                width: 300,
                height,
                toJSON: () => ({}),
              },
              borderBoxSize: [{ inlineSize: 300, blockSize: height }],
              contentBoxSize: [{ inlineSize: 300, blockSize: height }],
              devicePixelContentBoxSize: [{ inlineSize: 300, blockSize: height }],
            } as unknown as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.getBoundingClientRect = function mockRect() {
    const height = this.hasAttribute("data-index") ? 26 : 400;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: height,
      right: 300,
      width: 300,
      height,
      toJSON: () => ({}),
    };
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

describe("WorkspaceFilesSearchPanel", () => {
  it("normalizes Windows paths and announces truncated results and expansion state", async () => {
    const searchWorkspaceContent = vi.fn(async (): Promise<WorkspaceContentSearchResult> => ({
      matches: [
        {
          relativePath: "src\\nested\\example.ts",
          lineNumber: 12,
          lineText: "  /* 🌿 */ export const greeting = 'hello world';",
          submatches: [{ start: 26, end: 34 }],
        },
      ],
      truncated: true,
    }));
    const onOpenSearchMatch = vi.fn();

    render(
      <UiTestProviders>
        <TooltipProvider>
          <WorkspaceFilesSearchPanel
            searchWorkspaceContent={searchWorkspaceContent}
            onOpenSearchMatch={onOpenSearchMatch}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    const searchInput = screen.getByRole("textbox");
    fireEvent.change(searchInput, { target: { value: "greeting" } });

    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });

    expect(searchWorkspaceContent).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("status")).toBeTruthy();
    const headerButton = screen.getByRole("button", { name: /example\.ts/ });
    expect(headerButton.getAttribute("aria-expanded")).toBe("true");
    expect(headerButton.getAttribute("title")).toBe("src/nested/example.ts");

    const matchButton = screen.getByRole("button", { name: /greeting/ });
    expect(matchButton.getAttribute("title")).toBe(
      "/* 🌿 */ export const greeting = 'hello world';",
    );

    expect(matchButton.querySelector("mark")?.textContent).toBe("greeting");
    fireEvent.click(matchButton);
    expect(onOpenSearchMatch).toHaveBeenCalledWith("src\\nested\\example.ts", {
      line: 12,
      column: 25,
    });

    fireEvent.click(headerButton);
    expect(headerButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /greeting/ })).toBeNull();
  });

  it("keeps panel rows in line order when the editor consumes its own normalized lists", async () => {
    const matches = [
      { relativePath: "src\\sample.ts", lineNumber: 8, lineText: "item B" },
      { relativePath: "src/sample.ts", lineNumber: 2, lineText: "item A" },
    ].map((match) => ({ ...match, submatches: [{ start: 0, end: 4 }] }));
    const onOpenSearchMatch = vi.fn();
    const received: number[] = [];
    render(
      <UiTestProviders>
        <TooltipProvider>
          <WorkspaceFilesSearchPanel
            searchWorkspaceContent={async () => ({ matches })}
            onOpenSearchMatch={onOpenSearchMatch}
            onSearchSessionChange={(session) => {
              const file = session?.matchesByPath.get("src/sample.ts");
              if (file) {
                received.push(...file.map((match) => match.lineNumber));
                file.reverse();
              }
            }}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "item" } });
    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });

    expect(received).toEqual([2, 8]);
    const rows = screen.getAllByRole("button", { name: /item/ });
    expect(rows.map((row) => row.title)).toEqual(["item A", "item B"]);
    fireEvent.click(rows[1]!);
    expect(onOpenSearchMatch).toHaveBeenCalledWith("src\\sample.ts", { line: 8, column: 1 });
  });

  it("announces search errors with role=alert", async () => {
    const searchWorkspaceContent = vi.fn(async () => {
      throw new Error("Invalid regular expression");
    });

    render(
      <UiTestProviders>
        <TooltipProvider>
          <WorkspaceFilesSearchPanel
            searchWorkspaceContent={searchWorkspaceContent}
            onOpenSearchMatch={vi.fn()}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "[" } });

    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Invalid regular expression");
  });
});
