/** @vitest-environment jsdom */

import i18next from "i18next";
import { StrictMode, createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPageI18n } from "@spiritagent/extension-sdk";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { resources } from "../../locales.js";
import type {
  GetGitHubPullRequestTabCountsRequest,
  GitHubPullRequestListItem,
  GitHubPullRequestListSnapshot,
  GitHubPullRequestTabCounts,
  ListGitHubPullRequestsRequest,
} from "../types.js";
import { WorkspacePrChecksView } from "./workspace-pr-checks-view.js";
import { WorkspacePrListView, type WorkspacePrListViewHandle } from "./workspace-pr-list-view.js";

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type IntersectionCallback = (entries: IntersectionObserverEntry[]) => void;

const observerCallbacks: IntersectionCallback[] = [];
let observerCreations = 0;

class MockIntersectionObserver {
  private readonly callback: IntersectionCallback;

  constructor(callback: IntersectionCallback) {
    this.callback = callback;
    observerCreations += 1;
    observerCallbacks.push(callback);
  }

  observe() {}
  unobserve() {}
  disconnect() {
    const index = observerCallbacks.indexOf(this.callback);
    if (index >= 0) {
      observerCallbacks.splice(index, 1);
    }
  }
}

function createTestI18n() {
  return createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: "en-US",
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });
}

function makePullRequestItem(number: number, title: string): GitHubPullRequestListItem {
  return {
    number,
    title,
    state: "open",
    url: `https://example.invalid/example/project/pull/${number}`,
    authorLogin: "fixture-account",
    headRef: `feature/pr-${number}`,
    headSha: `sha-${number}`,
    baseRef: "main",
    draft: false,
    merged: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    taskListProgress: null,
  };
}

beforeEach(() => {
  observerCallbacks.length = 0;
  observerCreations = 0;
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("WorkspacePrListView ignores stale tab counts when repository switches or manual refresh races", async () => {
  const i18n = await createTestI18n();
  const pendingCounts: Array<{
    request: GetGitHubPullRequestTabCountsRequest;
    resolve: (counts: GitHubPullRequestTabCounts) => void;
  }> = [];

  const getGitHubPullRequestTabCounts = vi.fn(
    (request: GetGitHubPullRequestTabCountsRequest) =>
      new Promise<GitHubPullRequestTabCounts>((resolve) => {
        pendingCounts.push({ request, resolve });
      }),
  );

  const listGitHubPullRequests = vi.fn(
    async (request: ListGitHubPullRequestsRequest): Promise<GitHubPullRequestListSnapshot> => ({
      items: [makePullRequestItem(1, `${request.owner}/${request.repo} PR`)],
      hasMore: false,
      totalCount: 1,
    }),
  );

  const listRef = createRef<WorkspacePrListViewHandle>();
  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        ref={listRef}
        repository={{ owner: "org-a", repo: "repo-a" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
      />
    </I18nextProvider>,
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(pendingCounts).toHaveLength(1);
  expect(pendingCounts[0]?.request).toEqual({ owner: "org-a", repo: "repo-a" });

  // Switch repository before org-a/repo-a tab counts resolve.
  rendered.rerender(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        ref={listRef}
        repository={{ owner: "org-b", repo: "repo-b" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
      />
    </I18nextProvider>,
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(pendingCounts).toHaveLength(2);
  expect(pendingCounts[1]?.request).toEqual({ owner: "org-b", repo: "repo-b" });

  // Resolve repo-b first, then resolve stale repo-a late.
  await act(async () => {
    pendingCounts[1]?.resolve({ open: 7, closed: 12 });
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /7/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /12/ })).toBeTruthy();

  await act(async () => {
    pendingCounts[0]?.resolve({ open: 99, closed: 88 });
    await Promise.resolve();
  });
  // Stale repo-a response must NOT overwrite repo-b counts.
  expect(rendered.getByRole("tab", { name: /7/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /12/ })).toBeTruthy();
  expect(rendered.queryByRole("tab", { name: /99/ })).toBeNull();

  // Trigger a concurrent background refresh and ensure an older response cannot overwrite a newer one.
  act(() => {
    listRef.current?.refreshInBackground();
    listRef.current?.refreshInBackground();
  });
  expect(pendingCounts).toHaveLength(4);

  await act(async () => {
    pendingCounts[3]?.resolve({ open: 15, closed: 20 });
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /15/ })).toBeTruthy();

  await act(async () => {
    pendingCounts[2]?.resolve({ open: 3, closed: 4 });
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /15/ })).toBeTruthy();
  expect(rendered.queryByRole("tab", { name: /3/ })).toBeNull();
});

test("WorkspacePrListView preserves in-flight background refresh when repository object identity changes and skips onInitialLoadSettled after unmount", async () => {
  const i18n = await createTestI18n();
  const pendingLists: Array<(snapshot: GitHubPullRequestListSnapshot) => void> = [];

  const listGitHubPullRequests = vi.fn(
    () =>
      new Promise<GitHubPullRequestListSnapshot>((resolve) => {
        pendingLists.push(resolve);
      }),
  );
  const getGitHubPullRequestTabCounts = vi.fn(async () => ({ open: 2, closed: 0 }));
  const onInitialLoadSettled = vi.fn();
  const listRef = createRef<WorkspacePrListViewHandle>();

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        ref={listRef}
        repository={{ owner: "example", repo: "project" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
        onInitialLoadSettled={onInitialLoadSettled}
      />
    </I18nextProvider>,
  );

  // Resolve initial load so the list cache is populated.
  expect(pendingLists).toHaveLength(1);
  await act(async () => {
    pendingLists[0]?.({
      items: [makePullRequestItem(10, "Initial PR")],
      hasMore: false,
      totalCount: 1,
    });
    await Promise.resolve();
  });
  expect(rendered.getByText("Initial PR")).toBeTruthy();
  expect(onInitialLoadSettled).toHaveBeenCalledTimes(1);

  // Simulate 30s polling: refreshInBackground() starts AND parent re-renders with a new repository object for the same owner/repo.
  act(() => {
    listRef.current?.refreshInBackground();
  });
  expect(pendingLists).toHaveLength(2);

  rendered.rerender(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        ref={listRef}
        repository={{ owner: "example", repo: "project" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
        onInitialLoadSettled={onInitialLoadSettled}
      />
    </I18nextProvider>,
  );

  // Resolving the background refresh must NOT be dropped as stale by the repository reference change.
  await act(async () => {
    pendingLists[1]?.({
      items: [makePullRequestItem(11, "Refreshed PR")],
      hasMore: false,
      totalCount: 1,
    });
    await Promise.resolve();
  });
  expect(rendered.getByText("Refreshed PR")).toBeTruthy();

  // Verify unmounting while an initial load is in flight does NOT call onInitialLoadSettled.
  rendered.unmount();

  const onUnmountedInitialSettled = vi.fn();
  const pendingUnmounted: Array<(snapshot: GitHubPullRequestListSnapshot) => void> = [];
  const renderedSecond = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        repository={{ owner: "example", repo: "project" }}
        listGitHubPullRequests={vi.fn(
          () =>
            new Promise<GitHubPullRequestListSnapshot>((resolve) => {
              pendingUnmounted.push(resolve);
            }),
        )}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
        onInitialLoadSettled={onUnmountedInitialSettled}
      />
    </I18nextProvider>,
  );

  expect(pendingUnmounted).toHaveLength(1);
  renderedSecond.unmount();

  await act(async () => {
    pendingUnmounted[0]?.({
      items: [makePullRequestItem(12, "After Unmount PR")],
      hasMore: false,
      totalCount: 1,
    });
    await Promise.resolve();
  });
  expect(onUnmountedInitialSettled).not.toHaveBeenCalled();
});

test("WorkspacePrChecksView keeps IntersectionObserver stable across callback changes and recovers if onLoadMore does not enter loadingMore", async () => {
  const i18n = await createTestI18n();
  const onLoadMoreA = vi.fn();
  const onLoadMoreB = vi.fn();

  const checks = [
    {
      id: "chk-1",
      name: "Unit tests",
      state: "success" as const,
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:01:00Z",
    },
  ];

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrChecksView checks={checks} hasMore onLoadMore={onLoadMoreA} />
    </I18nextProvider>,
  );

  expect(observerCreations).toBe(1);
  expect(observerCallbacks).toHaveLength(1);

  // Replacing onLoadMore must not recreate IntersectionObserver.
  rendered.rerender(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrChecksView checks={checks} hasMore onLoadMore={onLoadMoreB} />
    </I18nextProvider>,
  );
  expect(observerCreations).toBe(1);

  // Intersecting calls the latest callback once while staying intersecting.
  act(() => {
    observerCallbacks[0]?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    observerCallbacks[0]?.([{ isIntersecting: true } as IntersectionObserverEntry]);
  });
  expect(onLoadMoreA).not.toHaveBeenCalled();
  expect(onLoadMoreB).toHaveBeenCalledTimes(1);

  // If onLoadMore returned early without flipping loadingMore, leaving and re-entering triggers again instead of locking up.
  act(() => {
    observerCallbacks[0]?.([{ isIntersecting: false } as IntersectionObserverEntry]);
    observerCallbacks[0]?.([{ isIntersecting: true } as IntersectionObserverEntry]);
  });
  expect(onLoadMoreB).toHaveBeenCalledTimes(2);
});

test("WorkspacePrListView loads page 2 when the infinite-scroll sentinel intersects after initial load", async () => {
  const i18n = await createTestI18n();
  const listGitHubPullRequests = vi.fn(
    async (request: ListGitHubPullRequestsRequest): Promise<GitHubPullRequestListSnapshot> => {
      if ((request.page ?? 1) === 1) {
        return {
          items: [makePullRequestItem(1, "First page PR")],
          hasMore: true,
          nextPage: 2,
          totalCount: 2,
        };
      }
      return {
        items: [makePullRequestItem(2, "Second page PR")],
        hasMore: false,
        totalCount: 2,
      };
    },
  );
  const getGitHubPullRequestTabCounts = vi.fn(async () => ({ open: 2, closed: 0 }));

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        repository={{ owner: "example", repo: "project" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
      />
    </I18nextProvider>,
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(rendered.getByText("First page PR")).toBeTruthy();
  expect(observerCallbacks).toHaveLength(1);

  await act(async () => {
    observerCallbacks[0]?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    await Promise.resolve();
  });

  expect(listGitHubPullRequests).toHaveBeenCalledWith(
    expect.objectContaining({ owner: "example", repo: "project", state: "open", page: 2 }),
  );
  expect(rendered.getByText("Second page PR")).toBeTruthy();
});

test("WorkspacePrListView resets load-more lock, loadingMore state, and errors when switching tabs or refreshing in background", async () => {
  const i18n = await createTestI18n();
  const pendingRequests: Array<{
    request: ListGitHubPullRequestsRequest;
    resolve: (snapshot: GitHubPullRequestListSnapshot) => void;
    reject: (error: Error) => void;
  }> = [];

  const listGitHubPullRequests = vi.fn(
    (request: ListGitHubPullRequestsRequest) =>
      new Promise<GitHubPullRequestListSnapshot>((resolve, reject) => {
        pendingRequests.push({ request, resolve, reject });
      }),
  );
  const getGitHubPullRequestTabCounts = vi.fn(async () => ({ open: 4, closed: 2 }));
  const listRef = createRef<WorkspacePrListViewHandle>();

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        ref={listRef}
        repository={{ owner: "example", repo: "project" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
      />
    </I18nextProvider>,
  );

  // Resolve initial page 1 on open tab with hasMore=true.
  expect(pendingRequests).toHaveLength(1);
  await act(async () => {
    pendingRequests[0]?.resolve({
      items: [makePullRequestItem(1, "Open PR 1")],
      hasMore: true,
      nextPage: 2,
      totalCount: 4,
    });
    await Promise.resolve();
  });
  expect(rendered.getByText("Open PR 1")).toBeTruthy();

  // Start loading page 2 on open tab (now loadingMore=true and loadMoreInFlightRef=true).
  act(() => {
    fireEvent.click(rendered.getByRole("button", { name: /load more/i }));
  });
  expect(pendingRequests).toHaveLength(2);
  expect(pendingRequests[1]?.request).toMatchObject({ state: "open", page: 2 });
  expect(rendered.queryByRole("button", { name: /load more/i })).toBeNull();

  // Switch to closed tab while open page 2 is still in flight.
  act(() => {
    fireEvent.click(rendered.getByRole("tab", { name: /closed/i }));
  });
  expect(pendingRequests).toHaveLength(3);
  expect(pendingRequests[2]?.request).toMatchObject({ state: "closed", page: 1 });

  await act(async () => {
    pendingRequests[2]?.resolve({
      items: [makePullRequestItem(20, "Closed PR 1")],
      hasMore: true,
      nextPage: 2,
      totalCount: 2,
    });
    await Promise.resolve();
  });
  expect(rendered.getByText("Closed PR 1")).toBeTruthy();

  // Closed tab must be able to load more (loadMoreInFlightRef was reset on tab switch).
  act(() => {
    fireEvent.click(rendered.getByRole("button", { name: /load more/i }));
  });
  expect(pendingRequests).toHaveLength(4);
  expect(pendingRequests[3]?.request).toMatchObject({ state: "closed", page: 2 });

  // Fail closed page 2 so an error appears on closed tab.
  await act(async () => {
    pendingRequests[3]?.reject(new Error("Closed page 2 failed"));
    await Promise.resolve();
  });
  expect(rendered.getByText("Closed page 2 failed")).toBeTruthy();

  // Switch back to cached open tab: must NOT be stuck in loadingMore, and Load More must work.
  act(() => {
    fireEvent.click(rendered.getByRole("tab", { name: /open/i }));
  });
  expect(rendered.getByText("Open PR 1")).toBeTruthy();
  expect(rendered.queryByText("Closed page 2 failed")).toBeNull();
  const loadMoreOpenButton = rendered.getByRole("button", { name: /load more/i });

  // Resolve the cancelled open page 2 late: must NOT overwrite state.
  await act(async () => {
    pendingRequests[1]?.resolve({
      items: [makePullRequestItem(99, "Stale Open PR 2")],
      hasMore: false,
      totalCount: 4,
    });
    await Promise.resolve();
  });
  expect(rendered.queryByText("Stale Open PR 2")).toBeNull();

  // Start another page 2 append on open tab, then cancel it via refreshInBackground().
  act(() => {
    fireEvent.click(loadMoreOpenButton);
  });
  expect(pendingRequests).toHaveLength(5);
  expect(rendered.queryByRole("button", { name: /load more/i })).toBeNull();

  act(() => {
    listRef.current?.refreshInBackground();
  });
  expect(pendingRequests).toHaveLength(6);
  // loadingMore must clear immediately when refreshInBackground cancels the in-flight append.
  expect(rendered.getByRole("button", { name: /load more/i })).toBeTruthy();

  // Switch back to cached closed tab: previous load-more error must be cleared.
  act(() => {
    fireEvent.click(rendered.getByRole("tab", { name: /closed/i }));
  });
  expect(rendered.getByText("Closed PR 1")).toBeTruthy();
  expect(rendered.queryByText("Closed page 2 failed")).toBeNull();
});

test("WorkspacePrListView updates search tab counts cleanly under StrictMode without impure state updaters", async () => {
  vi.useFakeTimers();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const i18n = await createTestI18n();
  const listGitHubPullRequests = vi.fn(
    async (request: ListGitHubPullRequestsRequest): Promise<GitHubPullRequestListSnapshot> => {
      if (request.query === "fix") {
        if (request.state === "open") {
          return {
            items: [makePullRequestItem(11, "Fix open")],
            hasMore: false,
            totalCount: 3,
          };
        }
        return {
          items: [makePullRequestItem(12, "Fix closed")],
          hasMore: false,
          totalCount: 1,
        };
      }
      return {
        items: [makePullRequestItem(1, "Default PR")],
        hasMore: false,
        totalCount: 10,
      };
    },
  );
  const getGitHubPullRequestTabCounts = vi.fn(async () => ({ open: 10, closed: 5 }));

  const rendered = render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <WorkspacePrListView
          repository={{ owner: "example", repo: "project" }}
          listGitHubPullRequests={listGitHubPullRequests}
          getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
        />
      </I18nextProvider>
    </StrictMode>,
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /10/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /5/ })).toBeTruthy();

  const searchInput = rendered.getByRole("textbox");
  act(() => {
    fireEvent.change(searchInput, { target: { value: "fix" } });
  });
  await act(async () => {
    vi.advanceTimersByTime(300);
    await Promise.resolve();
  });

  expect(rendered.getByText("Fix open")).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /3/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /5/ })).toBeTruthy();

  await act(async () => {
    fireEvent.click(rendered.getByRole("tab", { name: /closed/i }));
    await Promise.resolve();
  });

  expect(rendered.getByText("Fix closed")).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /3/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /1/ })).toBeTruthy();
  expect(errorSpy).not.toHaveBeenCalled();
  vi.useRealTimers();
});

test("WorkspacePrListView snapshots cached tab counts before invalidateCacheAndRefreshInBackground clears cache", async () => {
  vi.useFakeTimers();
  const i18n = await createTestI18n();
  const pendingCounts: Array<(counts: GitHubPullRequestTabCounts) => void> = [];
  const getGitHubPullRequestTabCounts = vi.fn(
    () =>
      new Promise<GitHubPullRequestTabCounts>((resolve) => {
        pendingCounts.push(resolve);
      }),
  );
  const listGitHubPullRequests = vi.fn(
    async (request: ListGitHubPullRequestsRequest): Promise<GitHubPullRequestListSnapshot> => ({
      items: [makePullRequestItem(request.query ? 2 : 1, request.query ? "Search PR" : "All PR")],
      hasMore: false,
      totalCount: request.query ? 2 : 10,
    }),
  );
  const listRef = createRef<WorkspacePrListViewHandle>();

  const rendered = render(
    <I18nextProvider i18n={i18n}>
      <WorkspacePrListView
        ref={listRef}
        repository={{ owner: "example", repo: "project" }}
        listGitHubPullRequests={listGitHubPullRequests}
        getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
      />
    </I18nextProvider>,
  );

  await act(async () => {
    pendingCounts[0]?.({ open: 10, closed: 5 });
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /10/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /5/ })).toBeTruthy();

  // Search to populate tabCounts state with search counts (open: 2, closed: 5).
  const searchInput = rendered.getByRole("textbox");
  act(() => {
    fireEvent.change(searchInput, { target: { value: "needle" } });
  });
  await act(async () => {
    vi.advanceTimersByTime(300);
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /2/ })).toBeTruthy();

  // Clear search: UI shows cached unfiltered counts (10 / 5).
  act(() => {
    fireEvent.change(searchInput, { target: { value: "" } });
  });
  await act(async () => {
    vi.advanceTimersByTime(300);
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /10/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /5/ })).toBeTruthy();

  // Invalidate cache while the background tab-counts refresh is still pending:
  // counts must stay at 10 / 5 instead of reverting to stale search count 2.
  act(() => {
    listRef.current?.invalidateCacheAndRefreshInBackground();
  });
  expect(pendingCounts).toHaveLength(2);
  expect(rendered.getByRole("tab", { name: /10/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /5/ })).toBeTruthy();
  expect(rendered.queryByRole("tab", { name: /2/ })).toBeNull();

  await act(async () => {
    pendingCounts[1]?.({ open: 11, closed: 6 });
    await Promise.resolve();
  });
  expect(rendered.getByRole("tab", { name: /11/ })).toBeTruthy();
  expect(rendered.getByRole("tab", { name: /6/ })).toBeTruthy();
  vi.useRealTimers();
});
