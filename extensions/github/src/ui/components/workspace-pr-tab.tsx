import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { PullRequest } from "@spiritagent/icons/pull-request";

import { Button } from "@spiritagent/ui/button";
import { EmptyCard } from "@spiritagent/ui/empty";
import { instantHoverMotionClass } from "@spiritagent/ui/chrome";
import { cn } from "@spiritagent/ui/cn";
import type { PrDiffAttachment, PullRequestChipStatus } from "@spiritagent/ui/composer";
import { useGitHubWorkspaceRepository } from "../hooks/use-github-workspace-repository.js";
import { usePrActions } from "../hooks/use-pr-actions.js";
import { usePrDetailLoader } from "../hooks/use-pr-detail-loader.js";
import { usePullRequestSelection } from "../hooks/use-pull-request-selection.js";
import type { GitHubPullRequestRevealRequest } from "../lib/workspace-pr-navigation.js";
import type {
  GetGitHubPullRequestDetailRequest,
  GetGitHubPullRequestTabCountsRequest,
  GitHubAuthStatus,
  GitHubPullRequestChecksSnapshot,
  GitHubPullRequestCommitsSnapshot,
  GitHubPullRequestConversationSnapshot,
  GitHubPullRequestDetail,
  GitHubPullRequestFilesSnapshot,
  GitHubPullRequestForBranchResult,
  GitHubPullRequestListItem,
  GitHubPullRequestListSnapshot,
  GitHubPullRequestMergeResult,
  GitHubPullRequestTabCounts,
  GitHubWorkspaceSnapshot,
  ListGitHubPullRequestsRequest,
  MergeGitHubPullRequestRequest,
} from "../types.js";
import { WorkspacePrDetailSkeleton } from "./workspace-pr-detail-skeleton.js";
import { WorkspacePrDetailView, type WorkspacePrDetailTab } from "./workspace-pr-detail-view.js";
import { WorkspacePrListView } from "./workspace-pr-list-view.js";

export type WorkspacePrTabProps = {
  gitSnapshot?: GitHubWorkspaceSnapshot;
  isActive: boolean;
  prTabEnabled: boolean;
  onAuthorize?: () => void;
  onOpenExternal: (url: string) => void;
  getGitHubAuthStatus: () => Promise<GitHubAuthStatus>;
  getGitHubPullRequestForCurrentBranch: () => Promise<GitHubPullRequestForBranchResult>;
  listGitHubPullRequests: (
    request: ListGitHubPullRequestsRequest,
  ) => Promise<GitHubPullRequestListSnapshot>;
  getGitHubPullRequestTabCounts: (
    request: GetGitHubPullRequestTabCountsRequest,
  ) => Promise<GitHubPullRequestTabCounts>;
  getGitHubPullRequestDetail: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestDetail>;
  getGitHubPullRequestConversation: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestConversationSnapshot>;
  getGitHubPullRequestFiles: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestFilesSnapshot>;
  getGitHubPullRequestCommits: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestCommitsSnapshot>;
  getGitHubPullRequestChecks: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestChecksSnapshot>;
  mergeGitHubPullRequest: (
    request: MergeGitHubPullRequestRequest,
  ) => Promise<GitHubPullRequestMergeResult>;
  markGitHubPullRequestReady: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestDetail>;
  prRevealEnabled?: boolean;
  prRevealNonce?: number;
  prRevealRequest?: GitHubPullRequestRevealRequest | null;
  onPrDiffAddToThread?: (attachment: PrDiffAttachment) => void;
  /** Called when the current PR detail title changes ("PR #XXX" in detail view, undefined when back to the list or on load failure) */
  onTitleChange?: (title: string | undefined) => void;
  /** Called when the current PR detail state changes (undefined when back to the list or on load failure) */
  onPrStatusChange?: (status: PullRequestChipStatus | undefined) => void;
  className?: string;
};

export function WorkspacePrTab({
  gitSnapshot,
  isActive,
  prTabEnabled,
  onAuthorize,
  onOpenExternal,
  getGitHubAuthStatus,
  getGitHubPullRequestForCurrentBranch,
  listGitHubPullRequests,
  getGitHubPullRequestTabCounts,
  getGitHubPullRequestDetail,
  getGitHubPullRequestConversation,
  getGitHubPullRequestFiles,
  getGitHubPullRequestCommits,
  getGitHubPullRequestChecks,
  mergeGitHubPullRequest,
  markGitHubPullRequestReady,
  prRevealEnabled = false,
  prRevealNonce = 0,
  prRevealRequest = null,
  onPrDiffAddToThread,
  onTitleChange,
  onPrStatusChange,
  className,
}: WorkspacePrTabProps) {
  const { t } = useTranslation();

  const workspace = useGitHubWorkspaceRepository({
    prTabEnabled,
    getGitHubAuthStatus,
    getGitHubPullRequestForCurrentBranch,
  });

  const {
    detail,
    conversation,
    filesSnapshot,
    commitsSnapshot,
    checksSnapshot,
    getActiveDetail,
    loadingDetail,
    loadingConversation,
    loadingChanges,
    loadingCommits,
    loadingChecks,
    loadingMoreChecks,
    loadingMoreConversation,
    clearBundle,
    ensureTabLoaded,
    loadPullRequestBundle,
    loadPullRequestData,
    loadMoreChecks,
    loadMoreConversation,
  } = usePrDetailLoader({
    getGitHubPullRequestDetail,
    getGitHubPullRequestConversation,
    getGitHubPullRequestFiles,
    getGitHubPullRequestCommits,
    getGitHubPullRequestChecks,
    onBranchResultChange: workspace.setBranchResult,
    onError: workspace.setError,
    refreshAuthStatus: workspace.refreshAuthStatus,
  });

  const {
    viewMode,
    prListViewRef,
    resolveActiveRequest,
    invalidateListCache,
    handleSelectPullRequest,
    handleBackToList,
  } = usePullRequestSelection({
    gitSnapshot,
    isActive,
    prTabEnabled,
    prRevealEnabled,
    prRevealNonce,
    prRevealRequest,
    authStatus: workspace.authStatus,
    setAuthStatus: workspace.setAuthStatus,
    setAuthCheckPending: workspace.setAuthCheckPending,
    getBranchResult: workspace.getBranchResult,
    setBranchResult: workspace.setBranchResult,
    setLoadingBranch: workspace.setLoadingBranch,
    setError: workspace.setError,
    getGitHubAuthStatus,
    getGitHubPullRequestForCurrentBranch,
    fetchRepositoryInfo: workspace.fetchRepositoryInfo,
    refreshRepositoryInfo: workspace.refreshRepositoryInfo,
    detail,
    getActiveDetail,
    clearBundle,
    loadPullRequestBundle,
    loadPullRequestData,
    fallbackTabTitle: t("workspace.prTab"),
    onTitleChange,
    onPrStatusChange,
  });

  const actions = usePrActions({
    resolveActiveRequest,
    getActiveDetail,
    mergeGitHubPullRequest,
    markGitHubPullRequestReady,
    loadPullRequestBundle,
    invalidateListCache,
    onError: workspace.setError,
    refreshAuthStatus: workspace.refreshAuthStatus,
  });

  const [hasVisitedList, setHasVisitedList] = useState(viewMode === "list");
  if (viewMode === "list" && !hasVisitedList) {
    setHasVisitedList(true);
  }

  const handleLoadMoreChecks = useCallback(
    () => loadMoreChecks(resolveActiveRequest()),
    [loadMoreChecks, resolveActiveRequest],
  );

  const handleLoadMoreConversation = useCallback(
    () => loadMoreConversation(resolveActiveRequest()),
    [loadMoreConversation, resolveActiveRequest],
  );

  const handleDetailTabChange = useCallback(
    (tab: WorkspacePrDetailTab) => {
      void ensureTabLoaded(tab, resolveActiveRequest());
    },
    [ensureTabLoaded, resolveActiveRequest],
  );

  const handleSelectPullRequestClick = useCallback(
    (item: GitHubPullRequestListItem) => {
      void handleSelectPullRequest(item);
    },
    [handleSelectPullRequest],
  );

  const isInitialPrLoad =
    viewMode === "detail" && (workspace.loadingBranch || loadingDetail) && !detail;
  const isInitialListLoad =
    viewMode === "list" &&
    ((workspace.loadingBranch && workspace.branchResult == null) ||
      (workspace.listInitialLoadPending && workspace.branchResult?.repository != null));
  const showListSkeleton = isInitialPrLoad || isInitialListLoad;

  if (!prTabEnabled) {
    return (
      <div className={cn("flex min-h-0 flex-1 flex-col p-3 text-muted-foreground", className)}>
        <p>{t("workspace.prElectronOnly")}</p>
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}>
      {!workspace.authStatus.connected && workspace.authCheckPending ? (
        <WorkspacePrDetailSkeleton
          className="min-h-0 flex-1"
          loadingLabel={t("workspace.prLoading")}
        />
      ) : null}

      {!workspace.authStatus.connected && !workspace.authCheckPending ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyCard
            className="w-full"
            icon={<PullRequest strokeWidth={1.75} />}
            title={t("workspace.prUnauthorized")}
            description={t("workspace.prAuthorizationDescription")}
            action={{ label: t("workspace.prAuthorize"), onClick: () => onAuthorize?.() }}
          />
        </div>
      ) : null}

      {workspace.authStatus.connected ? (
        <>
          {showListSkeleton ? (
            <WorkspacePrDetailSkeleton
              className="min-h-0 flex-1"
              loadingLabel={t("workspace.prLoading")}
            />
          ) : viewMode === "detail" && detail ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 items-center px-3 pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    "h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-chrome-emphasis",
                    instantHoverMotionClass,
                  )}
                  onClick={handleBackToList}
                >
                  <ChevronLeft
                    className="size-3.5 rtl:scale-x-[-1]"
                    aria-hidden
                    strokeWidth={1.75}
                  />
                  {t("common.back")}
                </Button>
              </div>
              <WorkspacePrDetailView
                detail={detail}
                conversationItems={conversation?.items ?? []}
                loadingConversation={loadingConversation}
                loadingMoreConversation={loadingMoreConversation}
                conversationHasMore={conversation?.hasMore ?? false}
                onLoadMoreConversation={handleLoadMoreConversation}
                changedFiles={filesSnapshot?.files ?? []}
                loadingChanges={loadingChanges}
                changesHasMore={filesSnapshot?.hasMore ?? false}
                commits={commitsSnapshot?.commits ?? []}
                loadingCommits={loadingCommits}
                commitsHasMore={commitsSnapshot?.hasMore ?? false}
                checks={checksSnapshot?.checks ?? []}
                loadingChecks={loadingChecks}
                loadingMoreChecks={loadingMoreChecks}
                checksHasMore={checksSnapshot?.hasMore ?? false}
                onLoadMoreChecks={handleLoadMoreChecks}
                actionBusy={actions.prActionBusy}
                onOpenExternal={onOpenExternal}
                onMerge={actions.handleMergePullRequest}
                onMarkReady={actions.handleMarkPullRequestReady}
                onPrDiffAddToThread={onPrDiffAddToThread}
                onActiveTabChange={handleDetailTabChange}
                className="min-h-0 flex-1"
              />
            </div>
          ) : viewMode === "detail" ? (
            <p className="px-3 pt-3 text-muted-foreground">{t("workspace.prDetailUnavailable")}</p>
          ) : !gitSnapshot?.isRepository ? (
            <p className="px-3 pt-3 text-muted-foreground">{t("workspace.prNoRepo")}</p>
          ) : workspace.repositoryLoadError && workspace.branchResult == null ? (
            <p className="px-3 pt-3 text-destructive">{workspace.repositoryLoadError}</p>
          ) : workspace.branchResult?.repository == null ? (
            <p className="px-3 pt-3 text-muted-foreground">{t("workspace.prNoGitHubOrigin")}</p>
          ) : null}

          {workspace.branchResult?.repository &&
          gitSnapshot?.isRepository &&
          (viewMode === "list" || hasVisitedList) ? (
            <div
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
                (viewMode !== "list" || showListSkeleton) && "hidden",
              )}
              aria-hidden={viewMode !== "list" || undefined}
            >
              <WorkspacePrListView
                key={`${workspace.branchResult.repository.owner}/${workspace.branchResult.repository.repo}`}
                ref={prListViewRef}
                repository={workspace.branchResult.repository}
                active={viewMode === "list"}
                listGitHubPullRequests={listGitHubPullRequests}
                getGitHubPullRequestTabCounts={getGitHubPullRequestTabCounts}
                onInitialLoadSettled={workspace.handleListInitialLoadSettled}
                onSelectPullRequest={handleSelectPullRequestClick}
                className="min-h-0 flex-1"
              />
            </div>
          ) : null}
        </>
      ) : null}

      {workspace.error ? <p className="px-3 pb-3 text-destructive">{workspace.error}</p> : null}
    </div>
  );
}
