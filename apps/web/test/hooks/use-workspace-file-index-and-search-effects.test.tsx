/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { WorkspaceFilesSearchPanel } from "@/components/workspace-files-search-panel";
import { useWorkspaceFileIndex } from "@/hooks/use-workspace-file-index";
import type {
  WorkspaceContentSearchResult,
  WorkspaceFileReferenceIndexSnapshot,
} from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "../components/ui-test-providers";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useWorkspaceFileIndex effect cleanup and callback stability", () => {
  test("clears pending poll timer on unmount and ignores unstable callback prop references", async () => {
    const primeA = vi.fn(async () => undefined);
    const primeB = vi.fn(async () => undefined);
    const getA = vi.fn(async (): Promise<WorkspaceFileReferenceIndexSnapshot> => ({
      ready: false,
      files: [],
    }));
    const getB = vi.fn(async (): Promise<WorkspaceFileReferenceIndexSnapshot> => ({
      ready: false,
      files: [],
    }));

    function Harness(props: {
      prime: () => Promise<void>;
      get: () => Promise<WorkspaceFileReferenceIndexSnapshot>;
    }) {
      useWorkspaceFileIndex({
        workspaceRoot: "/workspace",
        workspaceBinding: "project",
        primeWorkspaceFileReferenceIndex: props.prime,
        getWorkspaceFileReferenceIndex: props.get,
      });
      return null;
    }

    const { rerender, unmount } = render(<Harness prime={primeA} get={getA} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(primeA).toHaveBeenCalledTimes(1);
    expect(getA).toHaveBeenCalledTimes(1);

    // Passing fresh callback references must NOT restart polling or re-prime.
    rerender(<Harness prime={primeB} get={getB} />);
    expect(primeA).toHaveBeenCalledTimes(1);
    expect(primeB).not.toHaveBeenCalled();

    // Unmounting must cancel the pending 50ms sleep timer cleanly.
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("WorkspaceFilesSearchPanel merged debounce and callback stability", () => {
  test("clears results immediately without 300ms delay and ignores unstable onSearchSessionChange", async () => {
    const searchWorkspaceContent = vi.fn(async (): Promise<WorkspaceContentSearchResult> => ({
      matches: [
        {
          relativePath: "src/sample.ts",
          lineNumber: 1,
          lineText: "const alpha = 1;",
          submatches: [{ start: 6, end: 11 }],
        },
      ],
      truncated: false,
    }));
    const sessionA = vi.fn();
    const sessionB = vi.fn();

    const { rerender } = render(
      <UiTestProviders>
        <TooltipProvider>
          <WorkspaceFilesSearchPanel
            searchWorkspaceContent={searchWorkspaceContent}
            onOpenSearchMatch={vi.fn()}
            onSearchSessionChange={sessionA}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    // Initial empty mount must not schedule debounce timers or fire session null.
    expect(vi.getTimerCount()).toBe(0);
    expect(sessionA).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "alpha" } });

    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });
    expect(searchWorkspaceContent).toHaveBeenCalledTimes(1);
    expect(sessionA).toHaveBeenCalledTimes(1);

    // Changing onSearchSessionChange identity must NOT re-run searchWorkspaceContent.
    rerender(
      <UiTestProviders>
        <TooltipProvider>
          <WorkspaceFilesSearchPanel
            searchWorkspaceContent={searchWorkspaceContent}
            onOpenSearchMatch={vi.fn()}
            onSearchSessionChange={sessionB}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );
    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });
    expect(searchWorkspaceContent).toHaveBeenCalledTimes(1);

    // Clearing the query resets session immediately (0ms, no debounce delay).
    fireEvent.change(input, { target: { value: "" } });
    expect(sessionB).toHaveBeenCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
  });
});
