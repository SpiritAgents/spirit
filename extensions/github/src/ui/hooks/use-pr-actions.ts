import { useCallback, useState } from "react";

import type {
  GetGitHubPullRequestDetailRequest,
  GitHubPullRequestDetail,
  GitHubPullRequestMergeMethod,
  GitHubPullRequestMergeResult,
  MergeGitHubPullRequestRequest,
} from "../types.js";
import { describeError } from "./workspace-pr-utils.js";

export type UsePrActionsOptions = {
  resolveActiveRequest: () => GetGitHubPullRequestDetailRequest | null;
  getActiveDetail: () => GitHubPullRequestDetail | null;
  mergeGitHubPullRequest: (
    request: MergeGitHubPullRequestRequest,
  ) => Promise<GitHubPullRequestMergeResult>;
  markGitHubPullRequestReady: (
    request: GetGitHubPullRequestDetailRequest,
  ) => Promise<GitHubPullRequestDetail>;
  loadPullRequestBundle: (
    request: GetGitHubPullRequestDetailRequest,
    options?: { background?: boolean },
  ) => Promise<void>;
  invalidateListCache: () => void;
  onError: (message: string | null) => void;
  refreshAuthStatus: () => Promise<void>;
};

export function usePrActions({
  resolveActiveRequest,
  getActiveDetail,
  mergeGitHubPullRequest,
  markGitHubPullRequestReady,
  loadPullRequestBundle,
  invalidateListCache,
  onError,
  refreshAuthStatus,
}: UsePrActionsOptions) {
  const [prActionBusy, setPrActionBusy] = useState(false);

  const runAction = useCallback(
    async (execute: (request: GetGitHubPullRequestDetailRequest) => Promise<unknown>) => {
      const request = resolveActiveRequest();
      if (!request) {
        return;
      }

      setPrActionBusy(true);
      onError(null);
      try {
        await execute(request);
        await loadPullRequestBundle(request, { background: true });
        invalidateListCache();
      } catch (actionError) {
        onError(describeError(actionError));
        await refreshAuthStatus();
      } finally {
        setPrActionBusy(false);
      }
    },
    [invalidateListCache, loadPullRequestBundle, onError, refreshAuthStatus, resolveActiveRequest],
  );

  const handleMergePullRequest = useCallback(
    (mergeMethod: GitHubPullRequestMergeMethod) =>
      runAction((request) => mergeGitHubPullRequest({ ...request, mergeMethod })),
    [mergeGitHubPullRequest, runAction],
  );

  const handleMarkPullRequestReady = useCallback(
    () =>
      runAction((request) =>
        markGitHubPullRequestReady({
          ...request,
          nodeId: getActiveDetail()?.nodeId,
        }),
      ),
    [getActiveDetail, markGitHubPullRequestReady, runAction],
  );

  return {
    prActionBusy,
    handleMergePullRequest,
    handleMarkPullRequestReady,
  };
}
