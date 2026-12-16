import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { resolvePullRequestChipStatus, type PullRequestChipStatus } from "@spiritagent/ui/composer";

import type { WorkspacePrListViewHandle } from "../components/workspace-pr-list-view.js";
import type { GitHubPullRequestRevealRequest } from "../lib/workspace-pr-navigation.js";
import type {
  GetGitHubPullRequestDetailRequest,
  GitHubAuthStatus,
  GitHubPullRequestDetail,
  GitHubPullRequestForBranchResult,
  GitHubPullRequestListItem,
  GitHubWorkspaceSnapshot,
} from "../types.js";
import {
  describeError,
  isSamePullRequestRequest,
  resolveActivePullRequestRequest,
  resolveGitBranch,
} from "./workspace-pr-utils.js";

/** Unified refresh cadence while the PR tab stays active. */
export const GITHUB_PR_REFRESH_INTERVAL_MS = 30_000;

export type UsePullRequestSelectionOptions = {
  gitSnapshot?: GitHubWorkspaceSnapshot;
  isActive: boolean;
  prTabEnabled: boolean;
  prRevealEnabled: boolean;
  prRevealNonce: number;
  prRevealRequest: GitHubPullRequestRevealRequest | null;
  authStatus: GitHubAuthStatus;
  setAuthStatus: (status: GitHubAuthStatus) => void;
  setAuthCheckPending: (pending: boolean) => void;
  getBranchResult: () => GitHubPullRequestForBranchResult | null;
  setBranchResult: (result: GitHubPullRequestForBranchResult | null) => void;
  setLoadingBranch: (loading: boolean) => void;
  setError: (message: string | null) => void;
  getGitHubAuthStatus: () => Promise<GitHubAuthStatus>;
  getGitHubPullRequestForCurrentBranch: () => Promise<GitHubPullRequestForBranchResult>;
  fetchRepositoryInfo: () => Promise<void>;
  refreshRepositoryInfo: () => Promise<void>;
  detail: GitHubPullRequestDetail | null;
  getActiveDetail: () => GitHubPullRequestDetail | null;
  clearBundle: () => void;
  loadPullRequestBundle: (
    request: GetGitHubPullRequestDetailRequest,
    options?: { background?: boolean },
  ) => Promise<void>;
  loadPullRequestData: (
    result: GitHubPullRequestForBranchResult,
    options?: { background?: boolean },
  ) => Promise<void>;
  fallbackTabTitle: string;
  onTitleChange?: (title: string | undefined) => void;
  onPrStatusChange?: (status: PullRequestChipStatus | undefined) => void;
};

export function usePullRequestSelection({
  gitSnapshot,
  isActive,
  prTabEnabled,
  prRevealEnabled,
  prRevealNonce,
  prRevealRequest,
  authStatus,
  setAuthStatus,
  setAuthCheckPending,
  getBranchResult,
  setBranchResult,
  setLoadingBranch,
  setError,
  getGitHubAuthStatus,
  getGitHubPullRequestForCurrentBranch,
  fetchRepositoryInfo,
  refreshRepositoryInfo,
  detail,
  getActiveDetail,
  clearBundle,
  loadPullRequestBundle,
  loadPullRequestData,
  fallbackTabTitle,
  onTitleChange,
  onPrStatusChange,
}: UsePullRequestSelectionOptions) {
  const branch = resolveGitBranch(gitSnapshot);
  const [viewMode, setViewMode] = useState<"list" | "detail">("list");
  const [prevBranch, setPrevBranch] = useState(branch);

  if (branch !== prevBranch) {
    setPrevBranch(branch);
    if (prTabEnabled && authStatus.connected && viewMode !== "list") {
      setViewMode("list");
    }
  }

  const pinnedPullRequestRequestRef = useRef<GetGitHubPullRequestDetailRequest | null>(null);
  const lastLayoutBranchRef = useRef(branch);
  const lastEffectBranchRef = useRef(branch);
  const prListViewRef = useRef<WorkspacePrListViewHandle | null>(null);

  const resolveActiveRequest = useCallback(
    () =>
      resolveActivePullRequestRequest(
        getBranchResult(),
        pinnedPullRequestRequestRef.current,
        getActiveDetail(),
      ),
    [getActiveDetail, getBranchResult],
  );

  const invalidateListCache = useCallback(() => {
    prListViewRef.current?.invalidateCacheAndRefreshInBackground();
  }, []);

  const syncLoadingBranch = useEffectEvent((loading: boolean) => {
    setLoadingBranch(loading);
  });

  const refreshGitHubPanel = useEffectEvent(
    async (isCancelled: () => boolean, setRunLoadingBranch: (loading: boolean) => void) => {
      if (!prTabEnabled) {
        setAuthStatus({ connected: false });
        setAuthCheckPending(false);
        setBranchResult(null);
        clearBundle();
        return;
      }

      let status: GitHubAuthStatus;
      try {
        status = await getGitHubAuthStatus();
        if (isCancelled()) {
          return;
        }
        setAuthStatus(status);
        setAuthCheckPending(false);
      } catch (loadError) {
        if (isCancelled()) {
          return;
        }
        setAuthCheckPending(false);
        setError(describeError(loadError));
        return;
      }

      if (!status.connected) {
        setBranchResult(null);
        clearBundle();
        return;
      }

      const pinnedRequest = pinnedPullRequestRequestRef.current;
      if (pinnedRequest) {
        setError(null);
        await loadPullRequestBundle(pinnedRequest, {
          background: isSamePullRequestRequest(
            getActiveDetail(),
            getBranchResult()?.repository,
            pinnedRequest,
          ),
        });
        return;
      }

      if (viewMode === "list") {
        setError(null);
        await fetchRepositoryInfo();
        if (isCancelled()) {
          return;
        }
        prListViewRef.current?.refreshInBackground();
        clearBundle();
        return;
      }

      const background = getActiveDetail() != null;
      if (!background) {
        setRunLoadingBranch(true);
      }
      setError(null);
      try {
        const result = await getGitHubPullRequestForCurrentBranch();
        if (isCancelled()) {
          return;
        }
        setBranchResult(result);
        if (result.pullRequest && result.repository) {
          await loadPullRequestData(result, { background });
        } else {
          clearBundle();
        }
      } catch (loadError) {
        if (isCancelled()) {
          return;
        }
        if (!background) {
          setBranchResult(null);
          clearBundle();
        }
        setError(describeError(loadError));
        try {
          const nextStatus = await getGitHubAuthStatus();
          if (isCancelled()) {
            return;
          }
          setAuthStatus(nextStatus);
        } catch (authError) {
          if (isCancelled()) {
            return;
          }
          setError(describeError(authError));
        }
      } finally {
        if (!background && !isCancelled()) {
          setRunLoadingBranch(false);
        }
      }
    },
  );

  const handleSelectPullRequest = useCallback(
    async (item: GitHubPullRequestListItem) => {
      const repository = getBranchResult()?.repository;
      if (!repository) {
        return;
      }

      const request: GetGitHubPullRequestDetailRequest = {
        owner: repository.owner,
        repo: repository.repo,
        number: item.number,
      };
      pinnedPullRequestRequestRef.current = request;
      setViewMode("detail");
      await loadPullRequestBundle(request);
    },
    [getBranchResult, loadPullRequestBundle],
  );

  const handleBackToList = useCallback(() => {
    pinnedPullRequestRequestRef.current = null;
    setViewMode("list");
    clearBundle();
    prListViewRef.current?.invalidateCacheAndRefreshInBackground();
  }, [clearBundle]);

  const clearPinnedPullRequestOnBranchChange = useEffectEvent(() => {
    if (!prTabEnabled || !authStatus.connected) {
      return;
    }
    pinnedPullRequestRequestRef.current = null;
  });

  useLayoutEffect(() => {
    if (lastLayoutBranchRef.current === branch) {
      return;
    }
    lastLayoutBranchRef.current = branch;
    clearPinnedPullRequestOnBranchChange();
  }, [branch]);

  useLayoutEffect(() => {
    if (!prRevealEnabled || !prRevealRequest || prRevealNonce <= 0) {
      return;
    }

    const request: GetGitHubPullRequestDetailRequest = {
      owner: prRevealRequest.owner,
      repo: prRevealRequest.repo,
      number: prRevealRequest.number,
    };
    pinnedPullRequestRequestRef.current = request;
    queueMicrotask(() => setViewMode("detail"));

    if (!authStatus.connected) {
      return;
    }

    const background = isSamePullRequestRequest(
      getActiveDetail(),
      getBranchResult()?.repository,
      request,
    );
    void loadPullRequestBundle(request, { background });
  }, [
    authStatus.connected,
    getActiveDetail,
    getBranchResult,
    loadPullRequestBundle,
    prRevealEnabled,
    prRevealNonce,
    prRevealRequest,
  ]);

  useEffect(() => {
    if (!isActive || !prTabEnabled) {
      return;
    }

    let cancelled = false;
    let timerId: number | undefined;
    let loadingBranchActive = false;

    const setRunLoadingBranch = (loading: boolean) => {
      if (cancelled) {
        return;
      }
      loadingBranchActive = loading;
      syncLoadingBranch(loading);
    };

    const scheduleNext = () => {
      if (cancelled) {
        return;
      }
      timerId = window.setTimeout(() => {
        void runLoop();
      }, GITHUB_PR_REFRESH_INTERVAL_MS);
    };

    const runLoop = async () => {
      try {
        await refreshGitHubPanel(() => cancelled, setRunLoadingBranch);
      } finally {
        scheduleNext();
      }
    };

    void runLoop();

    return () => {
      cancelled = true;
      if (loadingBranchActive) {
        loadingBranchActive = false;
        syncLoadingBranch(false);
      }
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, [isActive, prTabEnabled]);

  const handleBranchChanged = useEffectEvent(() => {
    if (!prTabEnabled || !authStatus.connected || !isActive) {
      return;
    }
    void refreshRepositoryInfo();
  });

  useEffect(() => {
    if (lastEffectBranchRef.current === branch) {
      return;
    }
    lastEffectBranchRef.current = branch;
    handleBranchChanged();
  }, [branch]);

  const nextTitle =
    viewMode === "detail" ? (detail ? `PR #${detail.number}` : fallbackTabTitle) : undefined;
  const nextStatus =
    viewMode === "detail" && detail ? resolvePullRequestChipStatus(detail) : undefined;

  const syncTabChrome = useEffectEvent(
    (title: string | undefined, status: PullRequestChipStatus | undefined) => {
      onTitleChange?.(title);
      onPrStatusChange?.(status);
    },
  );

  useEffect(() => {
    syncTabChrome(nextTitle, nextStatus);
  }, [nextStatus, nextTitle]);

  return {
    viewMode,
    prListViewRef,
    resolveActiveRequest,
    invalidateListCache,
    handleSelectPullRequest,
    handleBackToList,
  };
}
