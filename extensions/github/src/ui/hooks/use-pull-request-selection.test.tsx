/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, test, vi } from "vitest";

import type { PullRequestChipStatus } from "@spiritagent/ui/composer";
import type {
  GitHubAuthStatus,
  GitHubPullRequestDetail,
  GitHubPullRequestForBranchResult,
  GitHubPullRequestListItem,
  GitHubWorkspaceSnapshot,
} from "../types.js";
import { usePullRequestSelection } from "./use-pull-request-selection.js";

function makeDetail(number = 42): GitHubPullRequestDetail {
  return {
    number,
    title: `PR #${number}`,
    state: "open",
    url: `https://example.invalid/example/project/pull/${number}`,
    authorLogin: "fixture-account",
    headRef: "feature/selection",
    headSha: "abc123",
    baseRef: "main",
    draft: false,
    labels: [],
    mergeable: true,
    merged: false,
    nodeId: `PR_node_${number}`,
    viewerCanMerge: true,
    mergeableState: "clean",
  };
}

function makeListItem(number = 42): GitHubPullRequestListItem {
  return {
    number,
    title: `PR #${number}`,
    state: "open",
    url: `https://example.invalid/example/project/pull/${number}`,
    authorLogin: "fixture-account",
    headRef: "feature/selection",
    headSha: "abc123",
    baseRef: "main",
    draft: false,
    merged: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    taskListProgress: null,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("usePullRequestSelection selects a PR, syncs tab chrome, and returns to list", async () => {
  const branchResult: GitHubPullRequestForBranchResult = {
    repository: { owner: "example", repo: "project" },
    branch: "main",
    pullRequest: null,
  };
  const branchResultRef = { current: branchResult };
  const detailRef: { current: GitHubPullRequestDetail | null } = { current: null };
  const clearBundle = vi.fn();
  const loadPullRequestBundle = vi.fn(async (_request: unknown, _options?: unknown) => {});
  const onTitleChange = vi.fn<(title: string | undefined) => void>();
  const onPrStatusChange = vi.fn<(status: PullRequestChipStatus | undefined) => void>();

  const { result, rerender } = renderHook(
    ({ detail }: { detail: GitHubPullRequestDetail | null }) =>
      usePullRequestSelection({
        gitSnapshot: { isRepository: true, branch: "main" },
        isActive: false,
        prTabEnabled: true,
        prRevealEnabled: false,
        prRevealNonce: 0,
        prRevealRequest: null,
        authStatus: { connected: true, login: "fixture-account" },
        setAuthStatus: vi.fn(),
        setAuthCheckPending: vi.fn(),
        getBranchResult: () => branchResultRef.current,
        setBranchResult: vi.fn(),
        setLoadingBranch: vi.fn(),
        setError: vi.fn(),
        getGitHubAuthStatus: vi.fn(async (): Promise<GitHubAuthStatus> => ({ connected: true })),
        getGitHubPullRequestForCurrentBranch: vi.fn(async () => branchResult),
        fetchRepositoryInfo: vi.fn(async () => {}),
        refreshRepositoryInfo: vi.fn(async () => {}),
        detail,
        getActiveDetail: () => detailRef.current,
        clearBundle,
        loadPullRequestBundle,
        loadPullRequestData: vi.fn(async () => {}),
        fallbackTabTitle: "Pull Requests",
        onTitleChange,
        onPrStatusChange,
      }),
    { initialProps: { detail: null as GitHubPullRequestDetail | null } },
  );

  assert.equal(result.current.viewMode, "list");
  assert.equal(onTitleChange.mock.lastCall?.[0], undefined);

  await act(async () => {
    await result.current.handleSelectPullRequest(makeListItem(42));
  });

  assert.equal(result.current.viewMode, "detail");
  assert.deepEqual(loadPullRequestBundle.mock.calls[0]?.[0], {
    owner: "example",
    repo: "project",
    number: 42,
  });
  assert.equal(onTitleChange.mock.lastCall?.[0], "Pull Requests");
  assert.deepEqual(result.current.resolveActiveRequest(), {
    owner: "example",
    repo: "project",
    number: 42,
  });

  const loadedDetail = makeDetail(42);
  detailRef.current = loadedDetail;
  rerender({ detail: loadedDetail });
  assert.equal(onTitleChange.mock.lastCall?.[0], "PR #42");
  assert.equal(onPrStatusChange.mock.lastCall?.[0], "open");

  act(() => {
    result.current.handleBackToList();
  });
  detailRef.current = null;
  rerender({ detail: null });

  assert.equal(result.current.viewMode, "list");
  assert.equal(clearBundle.mock.calls.length, 1);
  assert.equal(onTitleChange.mock.lastCall?.[0], undefined);
  assert.equal(onPrStatusChange.mock.lastCall?.[0], undefined);
});

test("usePullRequestSelection reveals a target PR and resets to list on branch change", async () => {
  const branchResult: GitHubPullRequestForBranchResult = {
    repository: { owner: "example", repo: "project" },
    branch: "main",
    pullRequest: null,
  };
  const branchResultRef = { current: branchResult };
  const detailRef: { current: GitHubPullRequestDetail | null } = { current: null };
  const loadPullRequestBundle = vi.fn(async (_request: unknown, _options?: unknown) => {});
  const refreshRepositoryInfo = vi.fn(async () => {});

  const { result, rerender } = renderHook(
    ({
      gitSnapshot,
      prRevealEnabled,
      prRevealNonce,
      prRevealRequest,
    }: {
      gitSnapshot: GitHubWorkspaceSnapshot;
      prRevealEnabled: boolean;
      prRevealNonce: number;
      prRevealRequest: { owner: string; repo: string; number: number } | null;
    }) =>
      usePullRequestSelection({
        gitSnapshot,
        isActive: true,
        prTabEnabled: true,
        prRevealEnabled,
        prRevealNonce,
        prRevealRequest,
        authStatus: { connected: true, login: "fixture-account" },
        setAuthStatus: vi.fn(),
        setAuthCheckPending: vi.fn(),
        getBranchResult: () => branchResultRef.current,
        setBranchResult: vi.fn(),
        setLoadingBranch: vi.fn(),
        setError: vi.fn(),
        getGitHubAuthStatus: vi.fn(async (): Promise<GitHubAuthStatus> => ({ connected: true })),
        getGitHubPullRequestForCurrentBranch: vi.fn(async () => branchResult),
        fetchRepositoryInfo: vi.fn(async () => {}),
        refreshRepositoryInfo,
        detail: null,
        getActiveDetail: () => detailRef.current,
        clearBundle: vi.fn(),
        loadPullRequestBundle,
        loadPullRequestData: vi.fn(async () => {}),
        fallbackTabTitle: "Pull Requests",
      }),
    {
      initialProps: {
        gitSnapshot: { isRepository: true, branch: "main" },
        prRevealEnabled: true,
        prRevealNonce: 1,
        prRevealRequest: { owner: "example", repo: "project", number: 99 } as {
          owner: string;
          repo: string;
          number: number;
        } | null,
      },
    },
  );

  await act(async () => {
    await Promise.resolve();
  });

  assert.equal(result.current.viewMode, "detail");
  assert.deepEqual(loadPullRequestBundle.mock.calls[0]?.[0], {
    owner: "example",
    repo: "project",
    number: 99,
  });

  rerender({
    gitSnapshot: { isRepository: true, branch: "feature/next" },
    prRevealEnabled: false,
    prRevealNonce: 0,
    prRevealRequest: null,
  });

  await act(async () => {
    await Promise.resolve();
  });

  assert.equal(result.current.viewMode, "list");
  assert.equal(refreshRepositoryInfo.mock.calls.length, 1);
  assert.equal(result.current.resolveActiveRequest(), null);
});

test("usePullRequestSelection serializes polling without overlap, skips stale writes after deactivation, handles hidden branch changes, and avoids redundant chrome sync", async () => {
  const branchResult: GitHubPullRequestForBranchResult = {
    repository: { owner: "example", repo: "project" },
    branch: "main",
    pullRequest: null,
  };
  const branchResultRef = { current: branchResult };
  const detailRef: { current: GitHubPullRequestDetail | null } = { current: null };
  const authResolvers: Array<(status: GitHubAuthStatus) => void> = [];
  const getGitHubAuthStatus = vi.fn(
    () =>
      new Promise<GitHubAuthStatus>((resolve) => {
        authResolvers.push(resolve);
      }),
  );
  const setAuthStatus = vi.fn();
  const fetchRepositoryInfo = vi.fn(async () => {});
  const refreshRepositoryInfo = vi.fn(async () => {});
  const onTitleChange = vi.fn<(title: string | undefined) => void>();
  const onPrStatusChange = vi.fn<(status: PullRequestChipStatus | undefined) => void>();

  const { result, rerender } = renderHook(
    ({
      isActive,
      gitSnapshot,
      detail,
    }: {
      isActive: boolean;
      gitSnapshot: GitHubWorkspaceSnapshot;
      detail: GitHubPullRequestDetail | null;
    }) =>
      usePullRequestSelection({
        gitSnapshot,
        isActive,
        prTabEnabled: true,
        prRevealEnabled: false,
        prRevealNonce: 0,
        prRevealRequest: null,
        authStatus: { connected: true, login: "fixture-account" },
        setAuthStatus,
        setAuthCheckPending: vi.fn(),
        getBranchResult: () => branchResultRef.current,
        setBranchResult: vi.fn(),
        setLoadingBranch: vi.fn(),
        setError: vi.fn(),
        getGitHubAuthStatus,
        getGitHubPullRequestForCurrentBranch: vi.fn(async () => branchResult),
        fetchRepositoryInfo,
        refreshRepositoryInfo,
        detail,
        getActiveDetail: () => detailRef.current,
        clearBundle: vi.fn(),
        loadPullRequestBundle: vi.fn(async () => {}),
        loadPullRequestData: vi.fn(async () => {}),
        fallbackTabTitle: "Pull Requests",
        onTitleChange,
        onPrStatusChange,
      }),
    {
      initialProps: {
        isActive: true,
        gitSnapshot: { isRepository: true, branch: "main" },
        detail: null as GitHubPullRequestDetail | null,
      },
    },
  );

  // First poll started immediately; advancing 60s while it is still pending must NOT start an overlapping poll.
  assert.equal(getGitHubAuthStatus.mock.calls.length, 1);
  await act(async () => {
    vi.advanceTimersByTime(60_000);
    await Promise.resolve();
  });
  assert.equal(getGitHubAuthStatus.mock.calls.length, 1);

  // Deactivate the tab while the first poll is in flight; late resolution must NOT write stale auth status.
  rerender({
    isActive: false,
    gitSnapshot: { isRepository: true, branch: "main" },
    detail: null,
  });
  await act(async () => {
    authResolvers[0]?.({ connected: false });
    await Promise.resolve();
  });
  assert.equal(setAuthStatus.mock.calls.length, 0);

  // Select a PR detail and verify polling a new detail object with identical number & status does not re-sync chrome.
  await act(async () => {
    await result.current.handleSelectPullRequest(makeListItem(42));
  });
  const detailA = makeDetail(42);
  detailRef.current = detailA;
  rerender({
    isActive: false,
    gitSnapshot: { isRepository: true, branch: "main" },
    detail: detailA,
  });
  const titleCallsAfterDetail = onTitleChange.mock.calls.length;
  const statusCallsAfterDetail = onPrStatusChange.mock.calls.length;

  const detailB = { ...makeDetail(42) };
  detailRef.current = detailB;
  rerender({
    isActive: false,
    gitSnapshot: { isRepository: true, branch: "main" },
    detail: detailB,
  });
  assert.equal(onTitleChange.mock.calls.length, titleCallsAfterDetail);
  assert.equal(onPrStatusChange.mock.calls.length, statusCallsAfterDetail);

  // Switch branches while the tab is hidden (isActive: false): viewMode must reset to list and pinned PR must clear.
  rerender({
    isActive: false,
    gitSnapshot: { isRepository: true, branch: "feature/hidden-switch" },
    detail: detailB,
  });
  assert.equal(result.current.viewMode, "list");
  assert.equal(refreshRepositoryInfo.mock.calls.length, 0);
  // Same-branch snapshot updates must not spuriously trigger refreshRepositoryInfo.
  rerender({
    isActive: true,
    gitSnapshot: { isRepository: true, branch: "feature/hidden-switch" },
    detail: null,
  });
  assert.equal(refreshRepositoryInfo.mock.calls.length, 0);
});

test("usePullRequestSelection resets loadingBranch on polling cleanup when cancelled mid-flight", async () => {
  const branchResult: GitHubPullRequestForBranchResult = {
    repository: { owner: "example", repo: "project" },
    branch: "feature/in-flight",
    pullRequest: null,
  };
  const branchResultRef = { current: branchResult };
  const detailRef: { current: GitHubPullRequestDetail | null } = { current: null };
  const authResolvers: Array<(status: GitHubAuthStatus) => void> = [];
  const branchResolvers: Array<(result: GitHubPullRequestForBranchResult) => void> = [];
  const setLoadingBranch = vi.fn<(loading: boolean) => void>();

  const { result, rerender } = renderHook(
    ({ isActive }: { isActive: boolean }) =>
      usePullRequestSelection({
        gitSnapshot: { isRepository: true, branch: "feature/in-flight" },
        isActive,
        prTabEnabled: true,
        prRevealEnabled: false,
        prRevealNonce: 0,
        prRevealRequest: null,
        authStatus: { connected: true, login: "fixture-account" },
        setAuthStatus: vi.fn(),
        setAuthCheckPending: vi.fn(),
        getBranchResult: () => branchResultRef.current,
        setBranchResult: vi.fn(),
        setLoadingBranch,
        setError: vi.fn(),
        getGitHubAuthStatus: vi.fn(
          () =>
            new Promise<GitHubAuthStatus>((resolve) => {
              authResolvers.push(resolve);
            }),
        ),
        getGitHubPullRequestForCurrentBranch: vi.fn(
          () =>
            new Promise<GitHubPullRequestForBranchResult>((resolve) => {
              branchResolvers.push(resolve);
            }),
        ),
        fetchRepositoryInfo: vi.fn(async () => {}),
        refreshRepositoryInfo: vi.fn(async () => {}),
        detail: null,
        getActiveDetail: () => detailRef.current,
        clearBundle: vi.fn(),
        loadPullRequestBundle: vi.fn(async () => {}),
        loadPullRequestData: vi.fn(async () => {}),
        fallbackTabTitle: "Pull Requests",
      }),
    { initialProps: { isActive: false } },
  );

  // Enter detail view while inactive, then activate polling so refreshGitHubPanel captures viewMode="detail".
  await act(async () => {
    await result.current.handleSelectPullRequest(makeListItem(42));
  });
  rerender({ isActive: true });
  assert.equal(authResolvers.length, 1);

  // Clear pinned request while auth is in flight so resolving auth enters getGitHubPullRequestForCurrentBranch.
  act(() => {
    result.current.handleBackToList();
  });
  await act(async () => {
    authResolvers[0]?.({ connected: true, login: "fixture-account" });
    await Promise.resolve();
  });

  assert.equal(branchResolvers.length, 1);
  assert.deepEqual(setLoadingBranch.mock.calls, [[true]]);

  // Deactivating the tab mid-flight must immediately clear loadingBranch via effect cleanup.
  rerender({ isActive: false });
  assert.deepEqual(setLoadingBranch.mock.calls, [[true], [false]]);

  // Late resolution of the cancelled request must not write loadingBranch again.
  await act(async () => {
    branchResolvers[0]?.(branchResult);
    await Promise.resolve();
  });
  assert.deepEqual(setLoadingBranch.mock.calls, [[true], [false]]);
});

test("usePullRequestSelection preserves pinned PR when branch change and prReveal commit together", async () => {
  const branchResult: GitHubPullRequestForBranchResult = {
    repository: { owner: "example", repo: "project" },
    branch: "main",
    pullRequest: null,
  };
  const branchResultRef = { current: branchResult };
  const detailRef: { current: GitHubPullRequestDetail | null } = { current: null };
  const loadPullRequestBundle = vi.fn(async (_request: unknown, _options?: unknown) => {});
  const refreshRepositoryInfo = vi.fn(async () => {});

  const { result, rerender } = renderHook(
    ({
      gitSnapshot,
      prRevealEnabled,
      prRevealNonce,
      prRevealRequest,
    }: {
      gitSnapshot: GitHubWorkspaceSnapshot;
      prRevealEnabled: boolean;
      prRevealNonce: number;
      prRevealRequest: { owner: string; repo: string; number: number } | null;
    }) =>
      usePullRequestSelection({
        gitSnapshot,
        isActive: true,
        prTabEnabled: true,
        prRevealEnabled,
        prRevealNonce,
        prRevealRequest,
        authStatus: { connected: true, login: "fixture-account" },
        setAuthStatus: vi.fn(),
        setAuthCheckPending: vi.fn(),
        getBranchResult: () => branchResultRef.current,
        setBranchResult: vi.fn(),
        setLoadingBranch: vi.fn(),
        setError: vi.fn(),
        getGitHubAuthStatus: vi.fn(async (): Promise<GitHubAuthStatus> => ({ connected: true })),
        getGitHubPullRequestForCurrentBranch: vi.fn(async () => branchResult),
        fetchRepositoryInfo: vi.fn(async () => {}),
        refreshRepositoryInfo,
        detail: null,
        getActiveDetail: () => detailRef.current,
        clearBundle: vi.fn(),
        loadPullRequestBundle,
        loadPullRequestData: vi.fn(async () => {}),
        fallbackTabTitle: "Pull Requests",
      }),
    {
      initialProps: {
        gitSnapshot: { isRepository: true, branch: "main" },
        prRevealEnabled: false,
        prRevealNonce: 0,
        prRevealRequest: null as { owner: string; repo: string; number: number } | null,
      },
    },
  );

  // Select an initial PR so the previous branch had a pinned request.
  await act(async () => {
    await result.current.handleSelectPullRequest(makeListItem(10));
  });
  assert.deepEqual(result.current.resolveActiveRequest(), {
    owner: "example",
    repo: "project",
    number: 10,
  });

  // Commit a branch switch AND a new prReveal in the same render.
  rerender({
    gitSnapshot: { isRepository: true, branch: "feature/reveal-on-switch" },
    prRevealEnabled: true,
    prRevealNonce: 1,
    prRevealRequest: { owner: "example", repo: "project", number: 77 },
  });

  await act(async () => {
    await Promise.resolve();
  });

  assert.equal(result.current.viewMode, "detail");
  assert.deepEqual(result.current.resolveActiveRequest(), {
    owner: "example",
    repo: "project",
    number: 77,
  });
  assert.deepEqual(loadPullRequestBundle.mock.lastCall?.[0], {
    owner: "example",
    repo: "project",
    number: 77,
  });
  assert.equal(refreshRepositoryInfo.mock.calls.length, 1);
});
