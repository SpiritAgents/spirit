import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  const [viewMode, setViewMode] = useState<"list" | "detail">("list");

  const pinnedPullRequestRequestRef = useRef<GetGitHubPullRequestDetailRequest | null>(null);
  const prevBranchRef = useRef<string | undefined>(undefined);
  const prListViewRef = useRef<WorkspacePrListViewHandle | null>(null);
  const refreshGitHubPanelRef = useRef<() => Promise<void>>(async () => {});
  const onTitleChangeRef = useRef(onTitleChange);
  const onPrStatusChangeRef = useRef(onPrStatusChange);

  useLayoutEffect(() => {
    onTitleChangeRef.current = onTitleChange;
    onPrStatusChangeRef.current = onPrStatusChange;
  });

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

  const refreshGitHubPanel = useCallback(async () => {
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
      setAuthStatus(status);
      setAuthCheckPending(false);
    } catch (loadError) {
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
      prListViewRef.current?.refreshInBackground();
      clearBundle();
      return;
    }

    const background = getActiveDetail() != null;
    if (!background) {
      setLoadingBranch(true);
    }
    setError(null);
    try {
      const result = await getGitHubPullRequestForCurrentBranch();
      setBranchResult(result);
      if (result.pullRequest && result.repository) {
        await loadPullRequestData(result, { background });
      } else {
        clearBundle();
      }
    } catch (loadError) {
      if (!background) {
        setBranchResult(null);
        clearBundle();
      }
      setError(describeError(loadError));
      try {
        setAuthStatus(await getGitHubAuthStatus());
      } catch (authError) {
        setError(describeError(authError));
      }
    } finally {
      if (!background) {
        setLoadingBranch(false);
      }
    }
  }, [
    clearBundle,
    fetchRepositoryInfo,
    getActiveDetail,
    getBranchResult,
    getGitHubAuthStatus,
    getGitHubPullRequestForCurrentBranch,
    loadPullRequestBundle,
    loadPullRequestData,
    prTabEnabled,
    setAuthCheckPending,
    setAuthStatus,
    setBranchResult,
    setError,
    setLoadingBranch,
    viewMode,
  ]);

  useLayoutEffect(() => {
    refreshGitHubPanelRef.current = refreshGitHubPanel;
  }, [refreshGitHubPanel]);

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

    const tick = () => {
      void refreshGitHubPanelRef.current();
    };

    tick();

    const intervalId = window.setInterval(tick, GITHUB_PR_REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isActive, prTabEnabled]);

  useEffect(() => {
    if (!isActive || !prTabEnabled || !authStatus.connected) {
      prevBranchRef.current = undefined;
      return;
    }

    const branch = resolveGitBranch(gitSnapshot);
    if (prevBranchRef.current === undefined) {
      prevBranchRef.current = branch;
      return;
    }

    if (prevBranchRef.current === branch) {
      return;
    }

    prevBranchRef.current = branch;
    pinnedPullRequestRequestRef.current = null;
    queueMicrotask(() => setViewMode("list"));
    void refreshRepositoryInfo();
  }, [authStatus.connected, gitSnapshot, isActive, prTabEnabled, refreshRepositoryInfo]);

  useEffect(() => {
    if (viewMode === "detail" && detail) {
      onTitleChangeRef.current?.(`PR #${detail.number}`);
      onPrStatusChangeRef.current?.(resolvePullRequestChipStatus(detail));
    } else if (viewMode === "detail") {
      // Keep the placeholder title while the detail is loading, so the tab is not left with only an icon
      onTitleChangeRef.current?.(fallbackTabTitle);
      onPrStatusChangeRef.current?.(undefined);
    } else {
      onTitleChangeRef.current?.(undefined);
      onPrStatusChangeRef.current?.(undefined);
    }
  }, [detail, fallbackTabTitle, viewMode]);

  return {
    viewMode,
    prListViewRef,
    resolveActiveRequest,
    invalidateListCache,
    handleSelectPullRequest,
    handleBackToList,
  };
}
