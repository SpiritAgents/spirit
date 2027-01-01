/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  useExplorerTreeState,
  type UseExplorerTreeStateParams,
} from "@/components/workspace-files-panel/use-explorer-tree-state";
import type { WorkspaceExplorerEntry, WorkspaceExplorerListResult } from "@spiritagent/api/types";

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
    const wsARoot = Promise.withResolvers<WorkspaceExplorerListResult>();
    const wsAA = Promise.withResolvers<WorkspaceExplorerListResult>();
    const wsAAB = Promise.withResolvers<WorkspaceExplorerListResult>();
    const wsBRoot = Promise.withResolvers<WorkspaceExplorerListResult>();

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
    const wsARoot = Promise.withResolvers<WorkspaceExplorerListResult>();
    const wsBRoot = Promise.withResolvers<WorkspaceExplorerListResult>();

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

    await act(async () => {
      wsARoot.resolve({ entries: [{ kind: "file", name: "ws-a-stale.ts" }] });
      await Promise.resolve();
    });

    expect(latest.current!.cache[""]).toEqual({
      status: "ready",
      entries: [{ kind: "file", name: "ws-b.ts" }],
    });
  });

  test("retains unchanged listings on Git refresh and publishes changes in display order", async () => {
    const file: WorkspaceExplorerEntry = { kind: "file", name: "a.ts" };
    const sibling: WorkspaceExplorerEntry = { kind: "file", name: "b.ts" };
    let entries = [file, sibling];
    const listExplorerChildren = vi.fn(async () => ({
      entries: entries.map((entry) => ({ ...entry })),
    }));
    const { Harness, latest } = makeHarness();
    const tree = (revision: number) => (
      <Harness
        workspaceRoot="/workspace"
        listExplorerChildren={listExplorerChildren}
        selectedEntryKey={null}
        expandDirectoryPath=""
        expandDirectoryNonce={0}
        gitRevision={revision}
      />
    );
    const { rerender } = render(tree(1));
    await act(async () => {});
    const initial = latest.current!.cache;
    expect(initial[""]).toEqual({ status: "ready", entries });

    await act(async () => rerender(tree(2)));
    expect(listExplorerChildren).toHaveBeenCalledTimes(2);
    expect(latest.current!.cache).toBe(initial);

    const ignored = { ...file, ignored: true };
    const renamed = { ...ignored, name: "c.ts" };
    const directory = { ...renamed, kind: "dir" as const };
    let revision = 2;
    for (const updated of [
      [ignored, sibling],
      [renamed, sibling],
      [directory, sibling],
      [sibling, directory],
      [sibling],
    ]) {
      entries = updated;
      await act(async () => rerender(tree(++revision)));
      expect(latest.current!.cache[""]).toEqual({ status: "ready", entries });
    }
  });

  test("applies concurrent Git listings without reviving an evicted directory", async () => {
    const paths = ["src", "docs", "removed"];
    const initial = (rel: string): WorkspaceExplorerEntry[] =>
      rel ? [{ kind: "file", name: "item" }] : paths.map((name) => ({ name, kind: "dir" }));
    const listExplorerChildren = vi.fn(async (rel: string) => ({ entries: initial(rel) }));
    const { Harness, latest } = makeHarness();
    const tree = (revision: number) => (
      <Harness
        workspaceRoot="/workspace"
        listExplorerChildren={listExplorerChildren}
        selectedEntryKey={null}
        expandDirectoryPath=""
        expandDirectoryNonce={0}
        gitRevision={revision}
      />
    );
    const { rerender } = render(tree(1));
    await act(async () => {
      await Promise.all(paths.map((path) => latest.current!.loadDir(path)));
    });
    const pending = Promise.withResolvers<void>();
    listExplorerChildren.mockImplementation(async (rel) => {
      await pending.promise;
      return { entries: initial(rel).map((entry) => ({ ...entry, ignored: true })) };
    });
    rerender(tree(2));
    act(() => latest.current!.evictExplorerPathPrefix("removed"));
    await act(async () => pending.resolve());
    expect(latest.current!.getExplorerDirEntries("src")?.[0]?.ignored).toBe(true);
    expect(latest.current!.getExplorerDirEntries("docs")?.[0]?.ignored).toBe(true);
    expect(latest.current!.getExplorerDirEntries("removed")).toBeUndefined();
  });

  test("cancels stale gitRevision refresh across workspace switch and revision updates without StrictMode short-circuit", async () => {
    const wsAGitRefresh = Promise.withResolvers<WorkspaceExplorerListResult>();
    const wsBRoot = Promise.withResolvers<WorkspaceExplorerListResult>();
    const wsAGitRefreshV3 = Promise.withResolvers<WorkspaceExplorerListResult>();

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

    await act(async () => {
      wsAGitRefresh.resolve({ entries: [{ kind: "file", name: "a.ts", ignored: false }] });
      await Promise.resolve();
    });

    expect(latest.current!.cache[""]).toEqual({
      status: "ready",
      entries: [{ kind: "file", name: "a.ts", ignored: true }],
    });

    // Now start another git refresh and switch workspace while it is in flight.
    const wsAGitRefreshV4 = Promise.withResolvers<WorkspaceExplorerListResult>();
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
