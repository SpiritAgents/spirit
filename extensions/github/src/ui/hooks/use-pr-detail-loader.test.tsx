/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { act, renderHook } from "@testing-library/react";
import { test, vi } from "vitest";

import type {
  GitHubPullRequestChecksSnapshot,
  GitHubPullRequestCommitsSnapshot,
  GitHubPullRequestConversationSnapshot,
  GitHubPullRequestDetail,
  GitHubPullRequestFilesSnapshot,
} from "../types.js";
import { usePrDetailLoader } from "./use-pr-detail-loader.js";

function makeDetail(overrides: Partial<GitHubPullRequestDetail> = {}): GitHubPullRequestDetail {
  return {
    number: 42,
    title: "Improve pull request loading",
    state: "open",
    url: "https://example.invalid/example/project/pull/42",
    authorLogin: "fixture-account",
    headRef: "feature/pr-loader",
    headSha: "abc123",
    baseRef: "main",
    draft: false,
    labels: [],
    mergeable: true,
    merged: false,
    nodeId: "PR_node_42",
    viewerCanMerge: true,
    mergeableState: "clean",
    ...overrides,
  };
}

function makeConversation(
  overrides: Partial<GitHubPullRequestConversationSnapshot> = {},
): GitHubPullRequestConversationSnapshot {
  return {
    items: [
      {
        kind: "issueComment",
        id: "comment-1",
        createdAt: "2026-01-01T00:00:00Z",
        authorLogin: "fixture-account",
        avatarUrl: "",
        body: "First comment",
        url: "https://example.invalid/comment/1",
      },
    ],
    hasMore: false,
    commits: [],
    ...overrides,
  };
}

function makeFiles(): GitHubPullRequestFilesSnapshot {
  return { files: [], hasMore: false };
}

function makeCommits(): GitHubPullRequestCommitsSnapshot {
  return { commits: [], hasMore: false };
}

function makeChecks(
  overrides: Partial<GitHubPullRequestChecksSnapshot> = {},
): GitHubPullRequestChecksSnapshot {
  return {
    checks: [
      {
        id: "check-1",
        name: "build",
        state: "success",
        startedAt: "2026-01-01T00:00:00Z",
      },
    ],
    hasMore: false,
    headSha: "abc123",
    ...overrides,
  };
}

test("usePrDetailLoader loads full bundle and updates branch summary", async () => {
  const detail = makeDetail();
  const onBranchResultChange = vi.fn();
  const onError = vi.fn();
  const refreshAuthStatus = vi.fn(async () => {});

  const { result } = renderHook(() =>
    usePrDetailLoader({
      getGitHubPullRequestDetail: vi.fn(async () => detail),
      getGitHubPullRequestConversation: vi.fn(async () => makeConversation()),
      getGitHubPullRequestFiles: vi.fn(async () => makeFiles()),
      getGitHubPullRequestCommits: vi.fn(async () => makeCommits()),
      getGitHubPullRequestChecks: vi.fn(async () => makeChecks()),
      onBranchResultChange,
      onError,
      refreshAuthStatus,
    }),
  );

  await act(async () => {
    await result.current.loadPullRequestBundle({ owner: "example", repo: "project", number: 42 });
  });

  assert.equal(result.current.detail?.number, 42);
  assert.equal(result.current.getActiveDetail()?.number, 42);
  assert.equal(result.current.loadingDetail, false);
  assert.equal(result.current.checksSnapshot?.checks.length, 1);
  assert.equal(onBranchResultChange.mock.calls.length, 1);
  assert.deepEqual(onBranchResultChange.mock.calls[0]?.[0], {
    repository: { owner: "example", repo: "project" },
    branch: "feature/pr-loader",
    pullRequest: {
      number: 42,
      title: "Improve pull request loading",
      state: "open",
      url: "https://example.invalid/example/project/pull/42",
      authorLogin: "fixture-account",
      headRef: "feature/pr-loader",
      headSha: "abc123",
      baseRef: "main",
      draft: false,
    },
  });
  assert.equal(refreshAuthStatus.mock.calls.length, 0);
});

test("usePrDetailLoader preserves bundle on background error and clears on foreground error", async () => {
  const detail = makeDetail();
  const getDetail = vi
    .fn()
    .mockResolvedValueOnce(detail)
    .mockRejectedValueOnce(new Error("Background network error"))
    .mockRejectedValueOnce(new Error("Foreground failure"));
  const onError = vi.fn();
  const refreshAuthStatus = vi.fn(async () => {});

  const { result } = renderHook(() =>
    usePrDetailLoader({
      getGitHubPullRequestDetail: getDetail,
      getGitHubPullRequestConversation: vi.fn(async () => makeConversation()),
      getGitHubPullRequestFiles: vi.fn(async () => makeFiles()),
      getGitHubPullRequestCommits: vi.fn(async () => makeCommits()),
      getGitHubPullRequestChecks: vi.fn(async () => makeChecks()),
      onBranchResultChange: vi.fn(),
      onError,
      refreshAuthStatus,
    }),
  );

  const request = { owner: "example", repo: "project", number: 42 };
  await act(async () => {
    await result.current.loadPullRequestBundle(request);
  });
  assert.equal(result.current.detail?.number, 42);

  await act(async () => {
    await result.current.loadPullRequestBundle(request, { background: true });
  });
  assert.equal(result.current.detail?.number, 42);
  assert.equal(onError.mock.lastCall?.[0], "Background network error");
  assert.equal(refreshAuthStatus.mock.calls.length, 1);

  await act(async () => {
    await result.current.loadPullRequestBundle(request);
  });
  assert.equal(result.current.detail, null);
  assert.equal(onError.mock.lastCall?.[0], "Foreground failure");
  assert.equal(refreshAuthStatus.mock.calls.length, 2);
});

test("usePrDetailLoader appends paginated checks and conversation pages", async () => {
  const getChecks = vi
    .fn()
    .mockResolvedValueOnce(makeChecks({ hasMore: true, nextCursor: "cursor-2" }))
    .mockResolvedValueOnce(
      makeChecks({
        hasMore: false,
        checks: [
          {
            id: "check-2",
            name: "test",
            state: "success",
            startedAt: "2026-01-01T00:01:00Z",
          },
        ],
      }),
    );
  const getConversation = vi
    .fn()
    .mockResolvedValueOnce(makeConversation({ hasMore: true, nextTimelinePage: 2 }))
    .mockResolvedValueOnce(
      makeConversation({
        hasMore: false,
        items: [
          {
            kind: "issueComment",
            id: "comment-2",
            createdAt: "2026-01-01T00:02:00Z",
            authorLogin: "fixture-account",
            avatarUrl: "",
            body: "Second comment",
            url: "https://example.invalid/comment/2",
          },
        ],
      }),
    );

  const { result } = renderHook(() =>
    usePrDetailLoader({
      getGitHubPullRequestDetail: vi.fn(async () => makeDetail()),
      getGitHubPullRequestConversation: getConversation,
      getGitHubPullRequestFiles: vi.fn(async () => makeFiles()),
      getGitHubPullRequestCommits: vi.fn(async () => makeCommits()),
      getGitHubPullRequestChecks: getChecks,
      onBranchResultChange: vi.fn(),
      onError: vi.fn(),
      refreshAuthStatus: vi.fn(async () => {}),
    }),
  );

  const request = { owner: "example", repo: "project", number: 42 };
  await act(async () => {
    await result.current.loadPullRequestBundle(request);
  });

  await act(async () => {
    await result.current.loadMoreChecks(request);
    await result.current.loadMoreConversation(request);
  });

  assert.deepEqual(
    result.current.checksSnapshot?.checks.map((c) => c.id),
    ["check-1", "check-2"],
  );
  assert.equal(result.current.checksSnapshot?.hasMore, false);
  assert.deepEqual(
    result.current.conversation?.items.map((item) => item.id),
    ["comment-1", "comment-2"],
  );
  assert.equal(result.current.conversation?.hasMore, false);
  assert.equal(getChecks.mock.calls[1]?.[0]?.checksAfter, "cursor-2");
  assert.equal(getConversation.mock.calls[1]?.[0]?.conversationTimelinePage, 2);
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("usePrDetailLoader clears loading flags when clearBundle cancels an in-flight foreground load", async () => {
  const firstDetail = createDeferred<GitHubPullRequestDetail>();
  const getDetail = vi.fn().mockReturnValueOnce(firstDetail.promise);

  const { result } = renderHook(() =>
    usePrDetailLoader({
      getGitHubPullRequestDetail: getDetail,
      getGitHubPullRequestConversation: vi.fn(async () => makeConversation()),
      getGitHubPullRequestFiles: vi.fn(async () => makeFiles()),
      getGitHubPullRequestCommits: vi.fn(async () => makeCommits()),
      getGitHubPullRequestChecks: vi.fn(async () => makeChecks()),
      onBranchResultChange: vi.fn(),
      onError: vi.fn(),
      refreshAuthStatus: vi.fn(async () => {}),
    }),
  );

  const req = { owner: "example", repo: "project", number: 42 };
  let firstPromise!: Promise<void>;
  act(() => {
    firstPromise = result.current.loadPullRequestBundle(req);
  });
  assert.equal(result.current.loadingDetail, true);
  assert.equal(result.current.loadingChecks, true);

  act(() => {
    result.current.clearBundle();
  });
  assert.equal(result.current.loadingDetail, false);
  assert.equal(result.current.loadingConversation, false);
  assert.equal(result.current.loadingChanges, false);
  assert.equal(result.current.loadingCommits, false);
  assert.equal(result.current.loadingChecks, false);

  await act(async () => {
    firstDetail.resolve(makeDetail({ number: 42 }));
    await firstPromise;
  });
  assert.equal(result.current.detail, null);
  assert.equal(result.current.loadingDetail, false);
});

test("usePrDetailLoader clears loading flags when a background refresh supersedes an in-flight foreground load", async () => {
  const foregroundDetail = createDeferred<GitHubPullRequestDetail>();
  const backgroundDetail = createDeferred<GitHubPullRequestDetail>();
  const getDetail = vi
    .fn()
    .mockReturnValueOnce(foregroundDetail.promise)
    .mockReturnValueOnce(backgroundDetail.promise);

  const { result } = renderHook(() =>
    usePrDetailLoader({
      getGitHubPullRequestDetail: getDetail,
      getGitHubPullRequestConversation: vi.fn(async () => makeConversation()),
      getGitHubPullRequestFiles: vi.fn(async () => makeFiles()),
      getGitHubPullRequestCommits: vi.fn(async () => makeCommits()),
      getGitHubPullRequestChecks: vi.fn(async () => makeChecks()),
      onBranchResultChange: vi.fn(),
      onError: vi.fn(),
      refreshAuthStatus: vi.fn(async () => {}),
    }),
  );

  const req = { owner: "example", repo: "project", number: 42 };
  let foregroundPromise!: Promise<void>;
  act(() => {
    foregroundPromise = result.current.loadPullRequestBundle(req);
  });
  assert.equal(result.current.loadingDetail, true);

  let backgroundPromise!: Promise<void>;
  act(() => {
    backgroundPromise = result.current.loadPullRequestBundle(req, { background: true });
  });

  await act(async () => {
    backgroundDetail.resolve(makeDetail({ number: 99 }));
    await backgroundPromise;
  });
  assert.equal(result.current.detail?.number, 99);
  assert.equal(result.current.loadingDetail, false);
  assert.equal(result.current.loadingConversation, false);
  assert.equal(result.current.loadingChanges, false);
  assert.equal(result.current.loadingCommits, false);
  assert.equal(result.current.loadingChecks, false);

  await act(async () => {
    foregroundDetail.resolve(makeDetail({ number: 42 }));
    await foregroundPromise;
  });
  assert.equal(result.current.detail?.number, 99);
  assert.equal(result.current.loadingDetail, false);
});

test("usePrDetailLoader resets pagination guards on generation bumps and isolates stale pagination finally blocks", async () => {
  const staleChecksPage = createDeferred<GitHubPullRequestChecksSnapshot>();
  const freshChecksPage = createDeferred<GitHubPullRequestChecksSnapshot>();
  const staleConversationPage = createDeferred<GitHubPullRequestConversationSnapshot>();
  const freshConversationPage = createDeferred<GitHubPullRequestConversationSnapshot>();

  const getChecks = vi
    .fn()
    .mockResolvedValueOnce(makeChecks({ hasMore: true, nextCursor: "cursor-pr1" }))
    .mockReturnValueOnce(staleChecksPage.promise)
    .mockResolvedValueOnce(makeChecks({ hasMore: true, nextCursor: "cursor-pr2" }))
    .mockReturnValueOnce(freshChecksPage.promise);

  const getConversation = vi
    .fn()
    .mockResolvedValueOnce(makeConversation({ hasMore: true, nextTimelinePage: 2 }))
    .mockReturnValueOnce(staleConversationPage.promise)
    .mockResolvedValueOnce(makeConversation({ hasMore: true, nextTimelinePage: 3 }))
    .mockReturnValueOnce(freshConversationPage.promise);

  const { result } = renderHook(() =>
    usePrDetailLoader({
      getGitHubPullRequestDetail: vi.fn(async (req) => makeDetail({ number: req.number })),
      getGitHubPullRequestConversation: getConversation,
      getGitHubPullRequestFiles: vi.fn(async () => makeFiles()),
      getGitHubPullRequestCommits: vi.fn(async () => makeCommits()),
      getGitHubPullRequestChecks: getChecks,
      onBranchResultChange: vi.fn(),
      onError: vi.fn(),
      refreshAuthStatus: vi.fn(async () => {}),
    }),
  );

  const req1 = { owner: "example", repo: "project", number: 1 };
  const req2 = { owner: "example", repo: "project", number: 2 };

  await act(async () => {
    await result.current.loadPullRequestBundle(req1);
  });

  // Start pagination on PR #1 and leave both requests pending.
  let staleChecksPromise!: Promise<void>;
  let staleConversationPromise!: Promise<void>;
  act(() => {
    staleChecksPromise = result.current.loadMoreChecks(req1);
    staleConversationPromise = result.current.loadMoreConversation(req1);
  });
  assert.equal(result.current.loadingMoreChecks, true);
  assert.equal(result.current.loadingMoreConversation, true);

  // A background refresh bumps generation and must immediately clear pagination guards/spinners.
  await act(async () => {
    await result.current.loadPullRequestBundle(req2, { background: true });
  });
  assert.equal(result.current.loadingMoreChecks, false);
  assert.equal(result.current.loadingMoreConversation, false);

  // Start pagination on the new generation while PR #1's pagination promises are still pending.
  let freshChecksPromise!: Promise<void>;
  let freshConversationPromise!: Promise<void>;
  act(() => {
    freshChecksPromise = result.current.loadMoreChecks(req2);
    freshConversationPromise = result.current.loadMoreConversation(req2);
  });
  assert.equal(result.current.loadingMoreChecks, true);
  assert.equal(result.current.loadingMoreConversation, true);

  // Settling the stale PR #1 pagination must NOT clear the active PR #2 pagination guards/spinners.
  await act(async () => {
    staleChecksPage.resolve(makeChecks({ hasMore: false, checks: [] }));
    staleConversationPage.resolve(makeConversation({ hasMore: false, items: [] }));
    await staleChecksPromise;
    await staleConversationPromise;
  });
  assert.equal(result.current.loadingMoreChecks, true);
  assert.equal(result.current.loadingMoreConversation, true);

  // Settling the active PR #2 pagination appends cleanly and clears the spinners.
  await act(async () => {
    freshChecksPage.resolve(
      makeChecks({
        hasMore: false,
        checks: [
          {
            id: "check-fresh",
            name: "lint",
            state: "success",
            startedAt: "2026-01-01T00:05:00Z",
          },
        ],
      }),
    );
    freshConversationPage.resolve(
      makeConversation({
        hasMore: false,
        items: [
          {
            kind: "issueComment",
            id: "comment-fresh",
            createdAt: "2026-01-01T00:05:00Z",
            authorLogin: "fixture-account",
            avatarUrl: "",
            body: "Fresh comment",
            url: "https://example.invalid/comment/fresh",
          },
        ],
      }),
    );
    await freshChecksPromise;
    await freshConversationPromise;
  });
  assert.equal(result.current.loadingMoreChecks, false);
  assert.equal(result.current.loadingMoreConversation, false);
  assert.deepEqual(
    result.current.checksSnapshot?.checks.map((c) => c.id),
    ["check-1", "check-fresh"],
  );
  assert.deepEqual(
    result.current.conversation?.items.map((item) => item.id),
    ["comment-1", "comment-fresh"],
  );
});
