/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { WorkspaceFilePickerDialog } from "@/components/workspace-file-picker-dialog";
import { UiTestProviders } from "./ui-test-providers";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("WorkspaceFilePickerDialog effect lifecycle regressions", () => {
  beforeEach(() => {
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
    vi.unstubAllGlobals();
  });

  test("ignores stale statHostTextFile response after clearing the absolute path or closing", async () => {
    const firstStat = createDeferred<{ exists: boolean; isFile: boolean }>();
    const secondStat = createDeferred<{ exists: boolean; isFile: boolean }>();
    const statHostTextFile = vi
      .fn<(absolutePath: string) => Promise<{ exists: boolean; isFile: boolean }>>()
      .mockReturnValueOnce(firstStat.promise)
      .mockReturnValueOnce(secondStat.promise);

    render(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot=""
          workspaceBinding="none"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={statHostTextFile}
        />
      </UiTestProviders>,
    );

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/notes/report.txt" } });
    expect(statHostTextFile).toHaveBeenCalledTimes(1);

    // Clear the input while the first stat is still in flight.
    fireEvent.change(input, { target: { value: "" } });

    // Resolve the stale first stat as non-existent after the input was already cleared.
    await act(async () => {
      firstStat.resolve({ exists: false, isFile: false });
      await Promise.resolve();
    });

    // Re-entering the same path starts a fresh stat and must NOT show the stale "not found" result.
    fireEvent.change(input, { target: { value: "/notes/report.txt" } });
    expect(statHostTextFile).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("No file exists at that path")).toBeNull();

    // Resolving the fresh stat updates the UI cleanly.
    await act(async () => {
      secondStat.resolve({ exists: true, isFile: true });
      await Promise.resolve();
    });
    expect(screen.getByText(/\/notes\/report\.txt/)).toBeTruthy();
  });

  test("cancels in-flight statHostTextFile when the dialog closes and resets query on reopen without timers", async () => {
    const pendingStat = createDeferred<{ exists: boolean; isFile: boolean }>();
    const statHostTextFile = vi.fn(() => pendingStat.promise);
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");

    const { rerender } = render(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open={false}
          onOpenChange={() => {}}
          workspaceRoot=""
          workspaceBinding="none"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={statHostTextFile}
        />
      </UiTestProviders>,
    );

    // Closed initial mount must not schedule a close-reset timer.
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();

    rerender(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot=""
          workspaceBinding="none"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={statHostTextFile}
        />
      </UiTestProviders>,
    );

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "/tmp/example.txt" } });
    expect(statHostTextFile).toHaveBeenCalledTimes(1);

    // Close dialog while stat is pending, then resolve the old stat.
    rerender(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open={false}
          onOpenChange={() => {}}
          workspaceRoot=""
          workspaceBinding="none"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={statHostTextFile}
        />
      </UiTestProviders>,
    );

    await act(async () => {
      pendingStat.resolve({ exists: false, isFile: false });
      await Promise.resolve();
    });

    // Reopening starts with fresh empty query state.
    rerender(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot=""
          workspaceBinding="none"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          statHostTextFile={statHostTextFile}
        />
      </UiTestProviders>,
    );

    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
  });

  test("calls onValidateRecentFiles once per open even if callback reference changes while open", () => {
    const firstValidate = vi.fn();
    const secondValidate = vi.fn();

    const { rerender } = render(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot="/workspace"
          workspaceBinding="project"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          onValidateRecentFiles={firstValidate}
          statHostTextFile={async () => ({ exists: false, isFile: false })}
        />
      </UiTestProviders>,
    );

    expect(firstValidate).toHaveBeenCalledTimes(1);

    rerender(
      <UiTestProviders>
        <WorkspaceFilePickerDialog
          open
          onOpenChange={() => {}}
          workspaceRoot="/workspace"
          workspaceBinding="project"
          indexReady
          searchWorkspaceFiles={() => []}
          recentFiles={[]}
          onOpenWorkspaceFile={() => {}}
          onOpenExternalFile={() => {}}
          onValidateRecentFiles={secondValidate}
          statHostTextFile={async () => ({ exists: false, isFile: false })}
        />
      </UiTestProviders>,
    );

    expect(firstValidate).toHaveBeenCalledTimes(1);
    expect(secondValidate).not.toHaveBeenCalled();
  });
});
