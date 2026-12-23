import { PullRequest } from "@spiritagent/icons/pull-request";
import { Search } from "@spiritagent/icons/search";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { EmptyCard } from "@spiritagent/ui/empty";
import { DetailPageTabs } from "@spiritagent/ui/rendering/detail-page-tabs";
import { Input } from "@spiritagent/ui/input";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { useInfiniteScrollSentinel } from "../hooks/use-infinite-scroll.js";
import { WorkspacePrListRow } from "./workspace-pr-list-row.js";
import { PR_LIST_ROW_RULES_CLASS } from "../lib/pr-list-row-rules.js";
import { useWorkspaceToolsShellHorizontalDivider } from "@spiritagent/ui/rendering/use-workspace-tools-shell-horizontal-divider";
import { PR_LIST_SEARCH_SHELL_DIVIDER_ATTR } from "@spiritagent/ui/rendering/workspace-tools-panel-edge";
import { cn } from "@spiritagent/ui/cn";
import type {
  GetGitHubPullRequestTabCountsRequest,
  GitHubPullRequestListItem,
  GitHubPullRequestListSnapshot,
  GitHubPullRequestTabCounts,
  GitHubRepositoryRef,
  ListGitHubPullRequestsRequest,
} from "../types.js";

const SEARCH_DEBOUNCE_MS = 300;

type PrListTab = "open" | "closed";

type TabListCacheEntry = {
  items: GitHubPullRequestListItem[];
  hasMore: boolean;
  nextPage?: number;
};

type PrListViewState = {
  key: string;
  items: GitHubPullRequestListItem[];
  hasMore: boolean;
  nextPage?: number;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
};

function buildListCacheKey(owner: string, repo: string, tab: PrListTab, query: string): string {
  return `${owner}/${repo}\0${tab}\0${query}`;
}

function buildTabCountsCacheKey(owner: string, repo: string, query: string): string {
  return `${owner}/${repo}\0counts\0${query}`;
}

export type WorkspacePrListViewHandle = {
  refreshInBackground(options?: { skipIfInitialLoading?: boolean }): void;
  invalidateCacheAndRefreshInBackground(): void;
};

export type WorkspacePrListViewProps = {
  ref?: Ref<WorkspacePrListViewHandle>;
  repository: GitHubRepositoryRef;
  active?: boolean;
  listGitHubPullRequests: (
    request: ListGitHubPullRequestsRequest,
  ) => Promise<GitHubPullRequestListSnapshot>;
  getGitHubPullRequestTabCounts: (
    request: GetGitHubPullRequestTabCountsRequest,
  ) => Promise<GitHubPullRequestTabCounts>;
  onSelectPullRequest?: (item: GitHubPullRequestListItem) => void;
  onInitialLoadSettled?: () => void;
  className?: string;
};

export function WorkspacePrListView({
  ref,
  repository,
  active = true,
  listGitHubPullRequests,
  getGitHubPullRequestTabCounts,
  onSelectPullRequest,
  onInitialLoadSettled,
  className,
}: WorkspacePrListViewProps) {
  const { t } = useTranslation();
  const { owner, repo } = repository;
  const [activeTab, setActiveTab] = useState<PrListTab>("open");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [tabCounts, setTabCounts] = useState<GitHubPullRequestTabCounts>({ open: 0, closed: 0 });
  const [listCache, setListCache] = useState<ReadonlyMap<string, TabListCacheEntry>>(
    () => new Map(),
  );
  const [tabCountsCache, setTabCountsCache] = useState<
    ReadonlyMap<string, GitHubPullRequestTabCounts>
  >(() => new Map());
  const [listState, setListState] = useState<PrListViewState | null>(null);

  const searchBarRef = useRef<HTMLDivElement>(null);
  const scrollAreaRef = useRef<ComponentRef<typeof ScrollArea>>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreInFlightRef = useRef(false);
  const fetchGenerationRef = useRef(0);
  const tabCountsGenerationRef = useRef(0);
  const listCacheRef = useRef(new Map<string, TabListCacheEntry>());
  const tabCountsCacheRef = useRef(new Map<string, GitHubPullRequestTabCounts>());
  const tabCountsRef = useRef<GitHubPullRequestTabCounts>(tabCounts);
  const initialLoadSettledRef = useRef(false);
  const initialListFetchInFlightRef = useRef(false);
  const initialCountsFetchInFlightRef = useRef(false);
  const activeTabRef = useRef(activeTab);
  const debouncedQueryRef = useRef(debouncedQuery);

  useLayoutEffect(() => {
    activeTabRef.current = activeTab;
    debouncedQueryRef.current = debouncedQuery;
  }, [activeTab, debouncedQuery]);

  const listCacheKey = buildListCacheKey(owner, repo, activeTab, debouncedQuery);
  const [prevListCacheKey, setPrevListCacheKey] = useState(listCacheKey);
  if (prevListCacheKey !== listCacheKey) {
    setPrevListCacheKey(listCacheKey);
    setListState(null);
  }
  const tabCountsCacheKey = buildTabCountsCacheKey(owner, repo, debouncedQuery);
  const cachedList = listCache.get(listCacheKey);
  const activeListState = listState?.key === listCacheKey ? listState : null;
  const items = activeListState?.items ?? cachedList?.items ?? [];
  const hasMore = activeListState?.hasMore ?? cachedList?.hasMore ?? false;
  const nextPage = activeListState ? activeListState.nextPage : cachedList?.nextPage;
  const loading = activeListState ? activeListState.loading : cachedList === undefined;
  const loadingMore = activeListState?.loadingMore ?? false;
  const error = activeListState?.error ?? null;
  const effectiveTabCounts = tabCountsCache.get(tabCountsCacheKey) ?? tabCounts;

  useWorkspaceToolsShellHorizontalDivider(
    searchBarRef,
    {
      enabled: true,
      edge: "bottom",
      dividerAttr: PR_LIST_SEARCH_SHELL_DIVIDER_ATTR,
    },
    [],
  );

  const notifyInitialLoadSettled = useCallback(() => {
    if (initialLoadSettledRef.current) {
      return;
    }
    initialLoadSettledRef.current = true;
    onInitialLoadSettled?.();
  }, [onInitialLoadSettled]);

  useEffect(() => {
    const timerId = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timerId);
  }, [searchInput]);

  const updateTabCounts = useCallback((counts: GitHubPullRequestTabCounts) => {
    tabCountsRef.current = counts;
    setTabCounts(counts);
  }, []);

  const writeTabCountsCache = useCallback(
    (query: string, counts: GitHubPullRequestTabCounts) => {
      const cacheKey = buildTabCountsCacheKey(owner, repo, query);
      tabCountsCacheRef.current.set(cacheKey, counts);
      setTabCountsCache((prev) => {
        const next = new Map(prev);
        next.set(cacheKey, counts);
        return next;
      });
    },
    [owner, repo],
  );

  const refreshTabCountsInBackground = useCallback(async () => {
    const generation = ++tabCountsGenerationRef.current;
    try {
      const counts = await getGitHubPullRequestTabCounts({
        owner,
        repo,
      });
      if (generation !== tabCountsGenerationRef.current) {
        return;
      }
      writeTabCountsCache("", counts);
      if (!debouncedQueryRef.current) {
        updateTabCounts(counts);
      }
    } catch {
      // Keep stale counts on background refresh failure.
    }
  }, [getGitHubPullRequestTabCounts, owner, repo, updateTabCounts, writeTabCountsCache]);

  useEffect(() => {
    const generation = ++tabCountsGenerationRef.current;
    initialCountsFetchInFlightRef.current = true;
    void getGitHubPullRequestTabCounts({
      owner,
      repo,
    }).then(
      (counts) => {
        if (generation !== tabCountsGenerationRef.current) {
          return;
        }
        initialCountsFetchInFlightRef.current = false;
        writeTabCountsCache("", counts);
        if (!debouncedQueryRef.current) {
          updateTabCounts(counts);
        }
      },
      () => {
        if (generation === tabCountsGenerationRef.current) {
          initialCountsFetchInFlightRef.current = false;
        }
        // Keep stale counts on background refresh failure.
      },
    );
    return () => {
      tabCountsGenerationRef.current += 1;
      initialCountsFetchInFlightRef.current = false;
    };
  }, [getGitHubPullRequestTabCounts, owner, repo, updateTabCounts, writeTabCountsCache]);

  const writeListCache = useCallback(
    (tab: PrListTab, query: string, entry: TabListCacheEntry) => {
      const cacheKey = buildListCacheKey(owner, repo, tab, query);
      listCacheRef.current.set(cacheKey, entry);
      setListCache((prev) => {
        const next = new Map(prev);
        next.set(cacheKey, entry);
        return next;
      });
    },
    [owner, repo],
  );

  const commitPageSnapshot = useCallback(
    (
      tab: PrListTab,
      query: string,
      page: number,
      append: boolean,
      snapshot: GitHubPullRequestListSnapshot,
    ) => {
      const cacheKey = buildListCacheKey(owner, repo, tab, query);
      const previousItems = append ? (listCacheRef.current.get(cacheKey)?.items ?? []) : [];
      const nextItems = append ? [...previousItems, ...snapshot.items] : snapshot.items;
      writeListCache(tab, query, {
        items: nextItems,
        hasMore: snapshot.hasMore,
        ...(snapshot.nextPage != null ? { nextPage: snapshot.nextPage } : {}),
      });
      setListState({
        key: cacheKey,
        items: nextItems,
        hasMore: snapshot.hasMore,
        ...(snapshot.nextPage != null ? { nextPage: snapshot.nextPage } : {}),
        loading: false,
        loadingMore: false,
        error: null,
      });

      if (query && page === 1) {
        const base =
          tabCountsCacheRef.current.get(buildTabCountsCacheKey(owner, repo, query)) ??
          tabCountsRef.current;
        const next: GitHubPullRequestTabCounts = {
          ...base,
          [tab]: snapshot.totalCount,
        };
        writeTabCountsCache(query, next);
        updateTabCounts(next);
      }
    },
    [owner, repo, updateTabCounts, writeListCache, writeTabCountsCache],
  );

  const fetchPage = useCallback(
    async (tab: PrListTab, query: string, page: number, append: boolean) => {
      const generation = fetchGenerationRef.current;
      const cacheKey = buildListCacheKey(owner, repo, tab, query);
      if (append) {
        setListState((current) => {
          const base =
            current?.key === cacheKey
              ? current
              : (() => {
                  const cached = listCacheRef.current.get(cacheKey);
                  return {
                    key: cacheKey,
                    items: cached?.items ?? [],
                    hasMore: cached?.hasMore ?? false,
                    ...(cached?.nextPage != null ? { nextPage: cached.nextPage } : {}),
                    loading: false,
                    loadingMore: false,
                    error: null,
                  };
                })();
          return { ...base, loadingMore: true };
        });
      }

      try {
        const snapshot = await listGitHubPullRequests({
          owner,
          repo,
          state: tab,
          page,
          ...(query ? { query } : {}),
        });

        if (generation !== fetchGenerationRef.current) {
          return;
        }

        commitPageSnapshot(tab, query, page, append, snapshot);
      } catch (loadError) {
        if (generation !== fetchGenerationRef.current) {
          return;
        }
        const message = loadError instanceof Error ? loadError.message : String(loadError);
        setListState((current) => {
          const base =
            current?.key === cacheKey
              ? current
              : (() => {
                  const cached = listCacheRef.current.get(cacheKey);
                  return {
                    key: cacheKey,
                    items: cached?.items ?? [],
                    hasMore: cached?.hasMore ?? false,
                    ...(cached?.nextPage != null ? { nextPage: cached.nextPage } : {}),
                    loading: false,
                    loadingMore: false,
                    error: null,
                  };
                })();
          return {
            ...base,
            loading: false,
            loadingMore: false,
            error: message,
          };
        });
      } finally {
        if (generation === fetchGenerationRef.current) {
          loadMoreInFlightRef.current = false;
          if (page === 1 && !append) {
            notifyInitialLoadSettled();
          }
        }
      }
    },
    [commitPageSnapshot, listGitHubPullRequests, notifyInitialLoadSettled, owner, repo],
  );

  const refreshInBackground = useCallback(
    (options?: { skipIfInitialLoading?: boolean }) => {
      const skipInitial = options?.skipIfInitialLoading === true;
      const query = debouncedQueryRef.current;
      if (!skipInitial || !initialListFetchInFlightRef.current) {
        fetchGenerationRef.current += 1;
        loadMoreInFlightRef.current = false;
        setListState((current) =>
          current?.loadingMore ? { ...current, loadingMore: false } : current,
        );
        void fetchPage(activeTabRef.current, query, 1, false);
      }
      if (!query && (!skipInitial || !initialCountsFetchInFlightRef.current)) {
        void refreshTabCountsInBackground();
      }
    },
    [fetchPage, refreshTabCountsInBackground],
  );

  const invalidateCacheAndRefreshInBackground = useCallback(() => {
    const query = debouncedQueryRef.current;
    const currentKey = buildListCacheKey(owner, repo, activeTabRef.current, query);
    const currentCached = listCacheRef.current.get(currentKey);
    if (currentCached) {
      setListState((current) =>
        current?.key === currentKey
          ? current
          : {
              key: currentKey,
              items: currentCached.items,
              hasMore: currentCached.hasMore,
              ...(currentCached.nextPage != null ? { nextPage: currentCached.nextPage } : {}),
              loading: false,
              loadingMore: false,
              error: null,
            },
      );
    }
    const currentCountsKey = buildTabCountsCacheKey(owner, repo, query);
    const currentCachedCounts = tabCountsCacheRef.current.get(currentCountsKey);
    if (currentCachedCounts) {
      updateTabCounts(currentCachedCounts);
    }
    listCacheRef.current.clear();
    tabCountsCacheRef.current.clear();
    setListCache(new Map());
    setTabCountsCache(new Map());
    refreshInBackground();
  }, [owner, refreshInBackground, repo, updateTabCounts]);

  useImperativeHandle(
    ref,
    () => ({
      refreshInBackground,
      invalidateCacheAndRefreshInBackground,
    }),
    [invalidateCacheAndRefreshInBackground, refreshInBackground],
  );

  useEffect(() => {
    fetchGenerationRef.current += 1;

    const query = debouncedQuery;
    const cacheKey = buildListCacheKey(owner, repo, activeTab, query);
    if (listCacheRef.current.has(cacheKey)) {
      initialListFetchInFlightRef.current = false;
      notifyInitialLoadSettled();
    } else {
      const generation = fetchGenerationRef.current;
      initialListFetchInFlightRef.current = true;
      void listGitHubPullRequests({
        owner,
        repo,
        state: activeTab,
        page: 1,
        ...(query ? { query } : {}),
      }).then(
        (snapshot) => {
          if (generation !== fetchGenerationRef.current) {
            return;
          }
          initialListFetchInFlightRef.current = false;
          commitPageSnapshot(activeTab, query, 1, false, snapshot);
          loadMoreInFlightRef.current = false;
          notifyInitialLoadSettled();
        },
        (loadError) => {
          if (generation !== fetchGenerationRef.current) {
            return;
          }
          initialListFetchInFlightRef.current = false;
          setListState({
            key: cacheKey,
            items: [],
            hasMore: false,
            loading: false,
            loadingMore: false,
            error: loadError instanceof Error ? loadError.message : String(loadError),
          });
          loadMoreInFlightRef.current = false;
          notifyInitialLoadSettled();
        },
      );
    }

    return () => {
      fetchGenerationRef.current += 1;
      initialListFetchInFlightRef.current = false;
      if (loadMoreInFlightRef.current) {
        loadMoreInFlightRef.current = false;
        setListState((current) =>
          current?.loadingMore ? { ...current, loadingMore: false } : current,
        );
      }
    };
  }, [
    activeTab,
    commitPageSnapshot,
    debouncedQuery,
    listGitHubPullRequests,
    notifyInitialLoadSettled,
    owner,
    repo,
  ]);

  const handleLoadMore = useCallback(() => {
    if (!hasMore || loadingMore || loading || !nextPage || loadMoreInFlightRef.current) {
      return;
    }
    loadMoreInFlightRef.current = true;
    void fetchPage(activeTab, debouncedQuery, nextPage, true);
  }, [activeTab, debouncedQuery, fetchPage, hasMore, loading, loadingMore, nextPage]);

  useInfiniteScrollSentinel({
    enabled: active && hasMore && !loadingMore && !loading,
    itemCount: items.length,
    scrollAreaRef,
    sentinelRef: loadMoreSentinelRef,
    onLoadMore: handleLoadMore,
  });

  const tabs = [
    {
      id: "open" as const,
      label: t("workspace.prListTabOpen", { count: effectiveTabCounts.open }),
    },
    {
      id: "closed" as const,
      label: t("workspace.prListTabClosed", { count: effectiveTabCounts.closed }),
    },
  ];

  const listBody =
    loading && items.length === 0 ? (
      <div className="px-3 py-3 text-xs text-muted-foreground">{t("workspace.prListLoading")}</div>
    ) : !loading && items.length === 0 && debouncedQuery ? (
      <EmptyCard
        className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
        icon={<Search strokeWidth={1.75} />}
        title={t("workspace.prListSearchEmpty", { query: debouncedQuery })}
        description={t("workspace.prListSearchEmptyDescription")}
      />
    ) : !loading && items.length === 0 ? (
      <EmptyCard
        className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
        icon={<PullRequest strokeWidth={1.75} />}
        title={t("workspace.prListEmpty")}
        description={t("workspace.prListEmptyDescription", {
          state: t(activeTab === "open" ? "workspace.prStateOpen" : "workspace.prStateClosed"),
        })}
      />
    ) : (
      <ScrollArea ref={scrollAreaRef} className="min-h-0 flex-1" type="auto">
        <div
          className={PR_LIST_ROW_RULES_CLASS}
          data-trailing-rule={hasMore || loadingMore ? undefined : ""}
        >
          {items.map((item) => (
            <WorkspacePrListRow key={item.number} item={item} onSelect={onSelectPullRequest} />
          ))}
          {hasMore || loadingMore ? (
            <div
              ref={loadMoreSentinelRef}
              className="flex min-h-10 items-center justify-center gap-2 py-2 text-xs text-muted-foreground"
            >
              {loadingMore ? (
                <>
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden strokeWidth={1.75} />
                  {t("workspace.prListLoadingMore")}
                </>
              ) : hasMore ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={handleLoadMore}
                >
                  {t("workspace.prListLoadMore")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </ScrollArea>
    );

  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)}>
      <div ref={searchBarRef} className="electron-no-drag shrink-0 px-1.5 py-1.5">
        <div className="relative min-w-0">
          <Search
            className="pointer-events-none absolute top-1/2 start-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
            strokeWidth={1.75}
          />
          <Input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder={t("workspace.prListSearchPlaceholder")}
            aria-label={t("workspace.prListSearchPlaceholder")}
            className={cn(
              "h-7 min-w-0 w-full border-0 bg-transparent py-0 ps-7 pe-2 text-xs shadow-none",
              "focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent",
            )}
          />
        </div>
      </div>

      <DetailPageTabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        ariaLabel={t("workspace.prListTabsAria")}
        size="compact"
        edgeToPanelDivider
        tabListClassName="pt-3"
        className="min-h-0 flex-1"
        contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {listBody}
      </DetailPageTabs>

      {error ? <p className="shrink-0 px-3 pb-3 text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
