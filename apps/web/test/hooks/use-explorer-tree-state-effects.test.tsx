/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  useExplorerTreeState,
  type UseExplorerTreeStateParams,
} from "@/components/workspace-files-panel/use-explorer-tree-state";
import type { WorkspaceExplorerEntry, WorkspaceExplorerListResult } from "@spiritagent/api/types";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeHarness() {
  const latest: { current: ReturnType<typeof useExplorerTreeState> | null } = { current: null };
  function Harness(props: UseExplorerTreeStateParams) {
    latest.current = useExplorerTreeState(props);
    return null;
  }
  return { Harness, latest };
}

afterEach(() => {
  cleanup();
});

describe("useExplorerTreeState effect regressions", () => {
  test("deduplicates initial root load and single-child dir collapse prefetch in StrictMode and drops stale responses after workspace switch", async () => {
    const wsARoot = createDeferred<WorkspaceExplorerListResult>();
    const wsAA = createDeferred<WorkspaceExplorerListResult>();
    const wsAAB = createDeferred<WorkspaceExplorerListResult>();
    const wsBRoot = createDeferred<WorkspaceExplorerListResult>();

    let currentRoot = "/ws-a";
    const listExplorerChildren = vi.fn((rel: string): Promise<WorkspaceExplorerListResult> => {
      if (currentRoot === "/ws-a") {
        if (rel === "") return wsARoot.promise;
        if (rel === "a") return wsAA.promise;
        if (rel === "a/b") return wsAAB.promise;
      }
      if (currentRoot === "/ws-b" && rel === "") {
        return wsBRoot.promise;
      }
      return Promise.resolve({ entries: [] });
    });

    const { Harness, latest } = makeHarness();
    const { rerender } = render(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-a"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
        />
      </StrictMode>,
    );

    // StrictMode must only fire one initial root request.
    expect(listExplorerChildren).toHaveBeenCalledTimes(1);
    expect(listExplorerChildren).toHaveBeenCalledWith("");

    await act(async () => {
      wsARoot.resolve({ entries: [{ kind: "dir", name: "a" }] });
      await Promise.resolve();
    });

    // User opens "a"; loading "a" discovers single-child dir "a/b" and prefetches it once.
    act(() => {
      latest.current!.onToggleDir("a", ["a"]);
    });
    expect(listExplorerChildren).toHaveBeenCalledWith("a");

    await act(async () => {
      wsAA.resolve({ entries: [{ kind: "dir", name: "b" }] });
      await Promise.resolve();
    });
    expect(listExplorerChildren).toHaveBeenCalledWith("a/b");

    // Switch workspace while "a/b" prefetch from /ws-a is still in flight.
    currentRoot = "/ws-b";
    rerender(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-b"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
        />
      </StrictMode>,
    );

    await act(async () => {
      wsBRoot.resolve({ entries: [{ kind: "file", name: "b-root.txt" }] });
      await Promise.resolve();
    });

    // Late resolution of /ws-a's "a/b" prefetch must NOT pollute /ws-b's cache.
    await act(async () => {
      wsAAB.resolve({ entries: [{ kind: "file", name: "stale.txt" }] });
      await Promise.resolve();
    });

    expect(latest.current!.cache["a/b"]).toBeUndefined();
    expect(latest.current!.cache[""]).toEqual({
      status: "ready",
      entries: [{ kind: "file", name: "b-root.txt" }],
    });
  });

  test("discards late root listing from previous workspace on rapid workspaceRoot switch", async () => {
    const wsARoot = createDeferred<WorkspaceExplorerListResult>();
    const wsBRoot = createDeferred<WorkspaceExplorerListResult>();

    let activeWorkspace = "/ws-a";
    const listExplorerChildren = vi.fn((rel: string) => {
      if (rel === "" && activeWorkspace === "/ws-a") {
        return wsARoot.promise;
      }
      return wsBRoot.promise;
    });

    const { Harness, latest } = makeHarness();
    const { rerender } = render(
      <Harness
        workspaceRoot="/ws-a"
        listExplorerChildren={listExplorerChildren}
        selectedEntryKey={null}
        expandDirectoryPath=""
        expandDirectoryNonce={0}
      />,
    );

    activeWorkspace = "/ws-b";
    rerender(
      <Harness
        workspaceRoot="/ws-b"
        listExplorerChildren={listExplorerChildren}
        selectedEntryKey={null}
        expandDirectoryPath=""
        expandDirectoryNonce={0}
      />,
    );

    await act(async () => {
      wsBRoot.resolve({ entries: [{ kind: "file", name: "ws-b.ts" }] });
      await Promise.resolve();
    });

    // Resolve /ws-a AFTER /ws-b has already populated cache[""].
    await act(async () => {
      wsARoot.resolve({ entries: [{ kind: "file", name: "ws-a-stale.ts" }] });
      await Promise.resolve();
    });

    expect(latest.current!.cache[""]).toEqual({
      status: "ready",
      entries: [{ kind: "file", name: "ws-b.ts" }],
    });
  });

  test("cancels stale gitRevision refresh across workspace switch and revision updates without StrictMode short-circuit", async () => {
    const wsAGitRefresh = createDeferred<WorkspaceExplorerListResult>();
    const wsBRoot = createDeferred<WorkspaceExplorerListResult>();
    const wsAGitRefreshV3 = createDeferred<WorkspaceExplorerListResult>();

    let phase: "init-a" | "git-a-2" | "git-a-3" | "init-b" = "init-a";
    const listExplorerChildren = vi.fn((): Promise<WorkspaceExplorerListResult> => {
      if (phase === "init-a") {
        return Promise.resolve({ entries: [{ kind: "file", name: "a.ts", ignored: false }] });
      }
      if (phase === "git-a-2") {
        return wsAGitRefresh.promise;
      }
      if (phase === "git-a-3") {
        return wsAGitRefreshV3.promise;
      }
      return wsBRoot.promise;
    });

    const { Harness, latest } = makeHarness();
    const { rerender } = render(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-a"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
          gitRevision={1}
        />
      </StrictMode>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.current!.cache[""]?.status).toBe("ready");

    // Bump gitRevision 1 -> 2, leaving refresh in flight.
    phase = "git-a-2";
    rerender(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-a"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
          gitRevision={2}
        />
      </StrictMode>,
    );

    // Bump gitRevision 2 -> 3 before 2 settles.
    phase = "git-a-3";
    rerender(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-a"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
          gitRevision={3}
        />
      </StrictMode>,
    );

    await act(async () => {
      wsAGitRefreshV3.resolve({ entries: [{ kind: "file", name: "a.ts", ignored: true }] });
      await Promise.resolve();
    });

    // Late rev-2 response must NOT overwrite rev-3 ignore flags.
    await act(async () => {
      wsAGitRefresh.resolve({ entries: [{ kind: "file", name: "a.ts", ignored: false }] });
      await Promise.resolve();
    });

    expect(latest.current!.cache[""]).toEqual({
      status: "ready",
      entries: [{ kind: "file", name: "a.ts", ignored: true }],
    });

    // Now start another git refresh and switch workspace while it is in flight.
    const wsAGitRefreshV4 = createDeferred<WorkspaceExplorerListResult>();
    listExplorerChildren.mockImplementationOnce(() => wsAGitRefreshV4.promise);
    rerender(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-a"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
          gitRevision={4}
        />
      </StrictMode>,
    );

    phase = "init-b";
    rerender(
      <StrictMode>
        <Harness
          workspaceRoot="/ws-b"
          listExplorerChildren={listExplorerChildren}
          selectedEntryKey={null}
          expandDirectoryPath=""
          expandDirectoryNonce={0}
          gitRevision={4}
        />
      </StrictMode>,
    );

    await act(async () => {
      wsBRoot.resolve({ entries: [{ kind: "file", name: "b.ts" }] });
      await Promise.resolve();
    });
    await act(async () => {
      wsAGitRefreshV4.resolve({ entries: [{ kind: "file", name: "stale-from-a.ts" }] });
      await Promise.resolve();
    });

    expect(latest.current!.cache[""]).toEqual({
      status: "ready",
      entries: [{ kind: "file", name: "b.ts" }],
    });
  });

  test("expandDirectoryNonce only loads ancestors when nonce increments, ignoring path or callback churn", async () => {
    const entriesByPath: Record<string, WorkspaceExplorerEntry[]> = {
      "": [{ kind: "dir", name: "src" }],
      src: [{ kind: "dir", name: "features" }],
      "src/features": [{ kind: "file", name: "index.ts" }],
    };

    const listExplorerChildrenA = vi.fn(async (rel: string) => ({
      entries: entriesByPath[rel] ?? [],
    }));
    const listExplorerChildrenB = vi.fn(async (rel: string) => ({
      entries: entriesByPath[rel] ?? [],
    }));

    const { Harness } = makeHarness();
    const { rerender } = render(
      <StrictMode>
        <Harness
          workspaceRoot="/ws"
          listExplorerChildren={listExplorerChildrenA}
          selectedEntryKey={null}
          expandDirectoryPath="src/features"
          expandDirectoryNonce={1}
        />
      </StrictMode>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const callsAfterFirstExpand = listExplorerChildrenA.mock.calls.length;
    expect(listExplorerChildrenA).toHaveBeenCalledWith("src");
    expect(listExplorerChildrenA).toHaveBeenCalledWith("src/features");

    // Changing expandDirectoryPath or listExplorerChildren without bumping nonce must NOT re-fetch.
    rerender(
      <StrictMode>
        <Harness
          workspaceRoot="/ws"
          listExplorerChildren={listExplorerChildrenB}
          selectedEntryKey={null}
          expandDirectoryPath="other/dir"
          expandDirectoryNonce={1}
        />
      </StrictMode>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(listExplorerChildrenA).toHaveBeenCalledTimes(callsAfterFirstExpand);
    expect(listExplorerChildrenB).not.toHaveBeenCalled();
  });
});
