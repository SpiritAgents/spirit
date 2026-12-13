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
  it("uses flex-col layout for banners + ScrollArea, normalizes Windows paths, and exposes row accessibility attributes", async () => {
    const searchWorkspaceContent = vi.fn(async (): Promise<WorkspaceContentSearchResult> => ({
      matches: [
        {
          relativePath: "src\\nested\\example.ts",
          lineNumber: 12,
          lineText: "  export const greeting = 'hello world';",
          submatches: [{ start: 15, end: 23 }],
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

    // Truncation banner uses role="status" inside a flex-col results container with flex-1 ScrollArea.
    const statusBanner = screen.getByRole("status");
    expect(statusBanner.className).toContain("shrink-0");
    const resultsWrapper = statusBanner.parentElement!;
    expect(resultsWrapper.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["flex", "flex-col", "min-h-0", "flex-1", "overflow-hidden"]),
    );
    const scrollArea = resultsWrapper.querySelector<HTMLElement>('[data-slot="scroll-area"]')!;
    expect(scrollArea.className.split(/\s+/)).toContain("flex-1");
    expect(scrollArea.className.split(/\s+/)).not.toContain("h-full");

    // Windows backslash path is normalized and expanded by default with aria-expanded, title, and focus ring.
    const headerButton = screen.getByRole("button", { name: /example\.ts/ });
    expect(headerButton.getAttribute("aria-expanded")).toBe("true");
    expect(headerButton.getAttribute("title")).toBe("src/nested/example.ts");
    expect(headerButton.className).toContain("focus-visible:ring-2");

    // Match row renders while expanded and carries title + focus ring.
    const matchButton = screen.getByRole("button", { name: /greeting/ });
    expect(matchButton.getAttribute("title")).toBe("export const greeting = 'hello world';");
    expect(matchButton.className).toContain("focus-visible:ring-2");

    // Clicking the header collapses the group and updates aria-expanded.
    fireEvent.click(headerButton);
    expect(headerButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /greeting/ })).toBeNull();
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
