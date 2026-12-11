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
