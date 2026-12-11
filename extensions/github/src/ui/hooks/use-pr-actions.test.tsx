/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { act, renderHook } from "@testing-library/react";
import { test, vi } from "vitest";

import type { GitHubPullRequestDetail } from "../types.js";
import { usePrActions } from "./use-pr-actions.js";

function makeDetail(overrides: Partial<GitHubPullRequestDetail> = {}): GitHubPullRequestDetail {
  return {
    number: 17,
    title: "Add feature",
    state: "open",
    url: "https://example.invalid/example/project/pull/17",
    authorLogin: "fixture-account",
    headRef: "feature/actions",
    headSha: "deadbeef",
    baseRef: "main",
    draft: true,
    labels: [],
    mergeable: true,
    merged: false,
    nodeId: "PR_node_17",
    viewerCanMerge: true,
    mergeableState: "clean",
    ...overrides,
  };
}

test("usePrActions merges PR, refreshes bundle in background, and invalidates list cache", async () => {
  const mergeGitHubPullRequest = vi.fn(async (_request: unknown) => ({
    sha: "merged-sha",
    merged: true,
  }));
  const markGitHubPullRequestReady = vi.fn(async (_request: unknown) =>
    makeDetail({ draft: false }),
  );
  const loadPullRequestBundle = vi.fn(async (_request: unknown, _options?: unknown) => {});
  const invalidateListCache = vi.fn();
  const onError = vi.fn();
  const refreshAuthStatus = vi.fn(async () => {});
  const request = { owner: "example", repo: "project", number: 17 };

  const { result } = renderHook(() =>
    usePrActions({
      resolveActiveRequest: () => request,
      getActiveDetail: () => makeDetail(),
      mergeGitHubPullRequest,
      markGitHubPullRequestReady,
      loadPullRequestBundle,
      invalidateListCache,
      onError,
      refreshAuthStatus,
    }),
  );

  await act(async () => {
    await result.current.handleMergePullRequest("squash");
  });

  assert.equal(result.current.prActionBusy, false);
  assert.deepEqual(mergeGitHubPullRequest.mock.calls[0]?.[0], {
    ...request,
    mergeMethod: "squash",
  });
  assert.deepEqual(loadPullRequestBundle.mock.calls[0], [request, { background: true }]);
  assert.equal(invalidateListCache.mock.calls.length, 1);
  assert.equal(refreshAuthStatus.mock.calls.length, 0);
});

test("usePrActions marks draft PR ready with nodeId and reports errors with auth refresh", async () => {
  const mergeGitHubPullRequest = vi.fn(async () => ({ sha: "merged-sha", merged: true }));
  const markGitHubPullRequestReady = vi
    .fn()
    .mockResolvedValueOnce(makeDetail({ draft: false }))
    .mockRejectedValueOnce(new Error("Permission denied"));
  const loadPullRequestBundle = vi.fn(async () => {});
  const invalidateListCache = vi.fn();
  const onError = vi.fn();
  const refreshAuthStatus = vi.fn(async () => {});
  const request = { owner: "example", repo: "project", number: 17 };

  const { result } = renderHook(() =>
    usePrActions({
      resolveActiveRequest: () => request,
      getActiveDetail: () => makeDetail(),
      mergeGitHubPullRequest,
      markGitHubPullRequestReady,
      loadPullRequestBundle,
      invalidateListCache,
      onError,
      refreshAuthStatus,
    }),
  );

  await act(async () => {
    await result.current.handleMarkPullRequestReady();
  });

  assert.deepEqual(markGitHubPullRequestReady.mock.calls[0]?.[0], {
    ...request,
    nodeId: "PR_node_17",
  });
  assert.equal(invalidateListCache.mock.calls.length, 1);

  await act(async () => {
    await result.current.handleMarkPullRequestReady();
  });

  assert.equal(result.current.prActionBusy, false);
  assert.equal(onError.mock.lastCall?.[0], "Permission denied");
  assert.equal(refreshAuthStatus.mock.calls.length, 1);
});

test("usePrActions is a no-op when there is no active pull request", async () => {
  const mergeGitHubPullRequest = vi.fn(async () => ({ sha: "merged-sha", merged: true }));
  const markGitHubPullRequestReady = vi.fn(async () => makeDetail());

  const { result } = renderHook(() =>
    usePrActions({
      resolveActiveRequest: () => null,
      getActiveDetail: () => null,
      mergeGitHubPullRequest,
      markGitHubPullRequestReady,
      loadPullRequestBundle: vi.fn(async () => {}),
      invalidateListCache: vi.fn(),
      onError: vi.fn(),
      refreshAuthStatus: vi.fn(async () => {}),
    }),
  );

  await act(async () => {
    await result.current.handleMergePullRequest("merge");
    await result.current.handleMarkPullRequestReady();
  });

  assert.equal(mergeGitHubPullRequest.mock.calls.length, 0);
  assert.equal(markGitHubPullRequestReady.mock.calls.length, 0);
});
