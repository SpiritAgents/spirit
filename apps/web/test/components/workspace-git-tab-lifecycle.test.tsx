/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, test, vi } from "vitest";

import { WorkspaceGitTab } from "@/components/workspace-git-tab";
import type {
  DesktopGitSnapshot,
  GitCommitRecord,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  ReadGitHistoryRequest,
} from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeWorkingTree(paths: string[]): GitWorkingTreeSnapshot {
  return {
    isRepository: true,
    changes: paths.map((path) => ({
      path,
      indexStatus: "M",
      worktreeStatus: " ",
      code: "M",
    })),
  };
}

function makeHistory(subjects: string[], hasMore = false): GitHistorySnapshot {
  const commits: GitCommitRecord[] = subjects.map((subject, index) => ({
    oid: `oid-${subject.replace(/\s+/g, "-").toLowerCase()}-${index}`,
    parents: [],
    subject,
    author: "Test Author",
    authoredAt: "2026-01-01T00:00:00Z",
    refs: [],
  }));
  return {
    isRepository: true,
    commits,
    logCommits: commits,
    hasMore,
    rows: commits.map((commit) => ({
      commit,
      lane: 0,
      laneCount: 1,
      passingLanes: [],
      mergeLanes: [],
    })),
  };
}

function makeGitSnapshot(overrides: Partial<DesktopGitSnapshot> = {}): DesktopGitSnapshot {
  return {
    isRepository: true,
    branch: "main",
    hasChanges: true,
    revision: 1,
    needsPush: false,
    ...overrides,
  } as DesktopGitSnapshot;
}

const noopReadCommitMessage = vi.fn(async () => ({
  isRepository: true,
  oid: "",
  subject: "",
  author: "",
  authoredAt: "",
  fullMessage: "",
}));
const noopSubmitGitChip = vi.fn(async () => true);

// Mock GitCommitGraph with a lightweight inspector so virtualizer viewport sizing in jsdom does not hide rows.
vi.mock("@/components/git-commit-graph", () => ({
  GitCommitGraph: ({
    history,
    loading,
    loadingMore,
    hasMore,
    onLoadMore,
    error,
  }: {
    history: GitHistorySnapshot | null;
    loading: boolean;
    loadingMore?: boolean;
    hasMore?: boolean;
    onLoadMore?: () => void;
    error?: string;
  }) => (
    <div
      data-testid="mock-commit-graph"
      data-loading={String(loading)}
      data-loading-more={String(Boolean(loadingMore))}
    >
      {error ? <div data-testid="history-error">{error}</div> : null}
      {history?.rows.map((row) => (
        <div key={row.commit.oid} data-testid="history-commit">
          {row.commit.subject}
        </div>
      ))}
      {hasMore && onLoadMore ? (
        <button type="button" data-testid="load-more-history" onClick={onLoadMore}>
          Load More
        </button>
      ) : null}
    </div>
  ),
}));

describe("WorkspaceGitTab async fetch lifecycle", () => {
  test("ignores stale out-of-order working tree responses when revision advances", async () => {
    const first = createDeferred<GitWorkingTreeSnapshot>();
    const second = createDeferred<GitWorkingTreeSnapshot>();
    const readGitWorkingTree = vi
      .fn<() => Promise<GitWorkingTreeSnapshot>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const readGitHistory = vi.fn(async () => makeHistory(["Initial commit"]));

    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <WorkspaceGitTab
            gitSnapshot={makeGitSnapshot({ revision: 1 })}
            isActive
            gitChipBusy={false}
            readGitWorkingTree={readGitWorkingTree}
            readGitHistory={readGitHistory}
            readGitCommitMessage={noopReadCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(readGitWorkingTree).toHaveBeenCalledTimes(1);

    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <WorkspaceGitTab
            gitSnapshot={makeGitSnapshot({ revision: 2 })}
            isActive
            gitChipBusy={false}
            readGitWorkingTree={readGitWorkingTree}
            readGitHistory={readGitHistory}
            readGitCommitMessage={noopReadCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(readGitWorkingTree).toHaveBeenCalledTimes(2);

    // Resolve the newer revision first, then resolve the stale first request late.
    await act(async () => {
      second.resolve(makeWorkingTree(["src/newest-file.ts"]));
      await second.promise;
    });
    expect(screen.getByText("newest-file.ts")).toBeTruthy();

    await act(async () => {
      first.resolve(makeWorkingTree(["src/stale-file.ts"]));
      await first.promise;
    });

    expect(screen.getByText("newest-file.ts")).toBeTruthy();
    expect(screen.queryByText("stale-file.ts")).toBeNull();
  });

  test("refreshes working tree and history on workspace reader switch even when revision and branch match", async () => {
    const readTreeA = vi.fn(async () => makeWorkingTree(["src/workspace-a.ts"]));
    const readTreeB = vi.fn(async () => makeWorkingTree(["src/workspace-b.ts"]));
    const readHistoryA = vi.fn(async () => makeHistory(["Workspace A commit"]));
    const readHistoryB = vi.fn(async () => makeHistory(["Workspace B commit"]));
    const snapshot = makeGitSnapshot({ revision: 1, branch: "main", hasChanges: false });

    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <WorkspaceGitTab
            gitSnapshot={snapshot}
            isActive
            gitChipBusy={false}
            readGitWorkingTree={readTreeA}
            readGitHistory={readHistoryA}
            readGitCommitMessage={noopReadCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("workspace-a.ts")).toBeTruthy();
      expect(screen.getByText("Workspace A commit")).toBeTruthy();
    });

    // Switch workspace readers while keeping identical revision, branch, and hasChanges.
    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <WorkspaceGitTab
            gitSnapshot={snapshot}
            isActive
            gitChipBusy={false}
            readGitWorkingTree={readTreeB}
            readGitHistory={readHistoryB}
            readGitCommitMessage={noopReadCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(readTreeB).toHaveBeenCalledTimes(1);
      expect(readHistoryB).toHaveBeenCalledTimes(1);
      expect(screen.getByText("workspace-b.ts")).toBeTruthy();
      expect(screen.getByText("Workspace B commit")).toBeTruthy();
    });
  });

  test("loads working tree and history cleanly under StrictMode double-mount replay", async () => {
    const tree1 = createDeferred<GitWorkingTreeSnapshot>();
    const tree2 = createDeferred<GitWorkingTreeSnapshot>();
    const history1 = createDeferred<GitHistorySnapshot>();
    const history2 = createDeferred<GitHistorySnapshot>();

    const readGitWorkingTree = vi
      .fn<() => Promise<GitWorkingTreeSnapshot>>()
      .mockReturnValueOnce(tree1.promise)
      .mockReturnValueOnce(tree2.promise);
    const readGitHistory = vi
      .fn<(req?: ReadGitHistoryRequest) => Promise<GitHistorySnapshot>>()
      .mockReturnValueOnce(history1.promise)
      .mockReturnValueOnce(history2.promise);

    render(
      <StrictMode>
        <TooltipProvider>
          <UiTestProviders>
            <WorkspaceGitTab
              gitSnapshot={makeGitSnapshot({ revision: 3, branch: "main" })}
              isActive
              gitChipBusy={false}
              readGitWorkingTree={readGitWorkingTree}
              readGitHistory={readGitHistory}
              readGitCommitMessage={noopReadCommitMessage}
              submitGitChip={noopSubmitGitChip}
            />
          </UiTestProviders>
        </TooltipProvider>
      </StrictMode>,
    );

    // StrictMode mounts, runs cleanup (cancelling first attempt), and replays the effects.
    expect(readGitWorkingTree).toHaveBeenCalledTimes(2);
    expect(readGitHistory).toHaveBeenCalledTimes(2);

    await act(async () => {
      tree2.resolve(makeWorkingTree(["src/strict-fresh.ts"]));
      history2.resolve(makeHistory(["StrictMode fresh commit"]));
      await Promise.all([tree2.promise, history2.promise]);
    });

    expect(screen.getByText("strict-fresh.ts")).toBeTruthy();
    expect(screen.getByText("StrictMode fresh commit")).toBeTruthy();

    // First cancelled StrictMode attempt resolving later must not overwrite the fresh state.
    await act(async () => {
      tree1.resolve(makeWorkingTree(["src/strict-stale.ts"]));
      history1.resolve(makeHistory(["StrictMode stale commit"]));
      await Promise.all([tree1.promise, history1.promise]);
    });

    expect(screen.getByText("strict-fresh.ts")).toBeTruthy();
    expect(screen.queryByText("strict-stale.ts")).toBeNull();
    expect(screen.getByText("StrictMode fresh commit")).toBeTruthy();
    expect(screen.queryByText("StrictMode stale commit")).toBeNull();
  });

  test("discards stale loadMoreHistory response when branch switches while pagination is in flight", async () => {
    const loadMoreDeferred = createDeferred<GitHistorySnapshot>();
    const featureBranchDeferred = createDeferred<GitHistorySnapshot>();
    const readGitWorkingTree = vi.fn(async () => makeWorkingTree([]));
    const readGitHistory = vi
      .fn<(req?: ReadGitHistoryRequest) => Promise<GitHistorySnapshot>>()
      .mockResolvedValueOnce(makeHistory(["Main page 1"], true))
      .mockReturnValueOnce(loadMoreDeferred.promise)
      .mockReturnValueOnce(featureBranchDeferred.promise);

    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <WorkspaceGitTab
            gitSnapshot={makeGitSnapshot({ branch: "main", revision: 1 })}
            isActive
            gitChipBusy={false}
            readGitWorkingTree={readGitWorkingTree}
            readGitHistory={readGitHistory}
            readGitCommitMessage={noopReadCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Main page 1")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("load-more-history"));
    expect(readGitHistory).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("mock-commit-graph").getAttribute("data-loading-more")).toBe("true");

    // Switch branch while loadMoreHistory is still in flight.
    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <WorkspaceGitTab
            gitSnapshot={makeGitSnapshot({ branch: "feature", revision: 2 })}
            isActive
            gitChipBusy={false}
            readGitWorkingTree={readGitWorkingTree}
            readGitHistory={readGitHistory}
            readGitCommitMessage={noopReadCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(readGitHistory).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("mock-commit-graph").getAttribute("data-loading-more")).toBe("false");

    await act(async () => {
      featureBranchDeferred.resolve(makeHistory(["Feature head commit"], false));
      await featureBranchDeferred.promise;
    });
    expect(screen.getByText("Feature head commit")).toBeTruthy();

    // Late-arriving pagination response from main branch must not overwrite feature branch history.
    await act(async () => {
      loadMoreDeferred.resolve(makeHistory(["Main page 1", "Main page 2"], false));
      await loadMoreDeferred.promise;
    });

    expect(screen.getByText("Feature head commit")).toBeTruthy();
    expect(screen.queryByText("Main page 2")).toBeNull();
  });
});
