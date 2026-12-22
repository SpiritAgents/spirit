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
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

    rerender(<Harness prime={primeB} get={getB} />);
    expect(primeA).toHaveBeenCalledTimes(1);
    expect(primeB).not.toHaveBeenCalled();

    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("deduplicates polling across multiple panes with exponential backoff and cleans up when the last pane unmounts", async () => {
    let ready = false;
    const files = ["src/a.ts", "src/b.ts"];
    const prime = vi.fn(async () => undefined);
    const get = vi.fn(async (): Promise<WorkspaceFileReferenceIndexSnapshot> => ({
      ready,
      files: ready ? files : [],
    }));

    function MultiPaneHarness({ count }: { count: number }) {
      return (
        <>
          {Array.from({ length: count }, (_, idx) => (
            <Pane key={idx} idx={idx} />
          ))}
        </>
      );
    }

    function Pane({ idx }: { idx: number }) {
      const index = useWorkspaceFileIndex({
        workspaceRoot: "/shared-workspace",
        workspaceBinding: "project",
        primeWorkspaceFileReferenceIndex: prime,
        getWorkspaceFileReferenceIndex: get,
      });
      return <span data-testid={`pane-${idx}`}>{index.ready ? index.fileCount : "pending"}</span>;
    }

    const { rerender, unmount } = render(<MultiPaneHarness count={3} />);
    await act(async () => {
      await Promise.resolve();
    });

    // 3 panes share 1 prime and 1 initial poll.
    expect(prime).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);

    // Exponential backoff: 50ms, 100ms, 200ms, 400ms (total 750ms -> 4 additional polls = 5 total).
    for (const step of [50, 100, 200, 400]) {
      await act(async () => {
        vi.advanceTimersByTime(step);
        await Promise.resolve();
      });
    }
    expect(get).toHaveBeenCalledTimes(5);

    // Unmounting 2 of 3 panes keeps the shared poll alive.
    rerender(<MultiPaneHarness count={1} />);
    expect(vi.getTimerCount()).toBe(1);

    // Next interval is capped at 500ms; index resolves and notifies remaining pane.
    ready = true;
    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });
    expect(get).toHaveBeenCalledTimes(6);
    expect(screen.getByTestId("pane-0").textContent).toBe("2");
    expect(vi.getTimerCount()).toBe(0);

    // Mounting a 4th pane reuses the cached snapshot without re-polling.
    rerender(<MultiPaneHarness count={2} />);
    expect(screen.getByTestId("pane-1").textContent).toBe("2");
    expect(get).toHaveBeenCalledTimes(6);

    // Unmounting the last pane clears the store entry cleanly.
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

    expect(searchWorkspaceContent).not.toHaveBeenCalled();
    expect(sessionA).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "alpha" } });

    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
    });
    expect(searchWorkspaceContent).toHaveBeenCalledTimes(1);
    expect(sessionA).toHaveBeenCalledTimes(1);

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

    fireEvent.change(input, { target: { value: "" } });
    expect(sessionB).toHaveBeenCalledWith(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(searchWorkspaceContent).toHaveBeenCalledTimes(1);
    expect(sessionB).toHaveBeenCalledOnce();
  });
});
