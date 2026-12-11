import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { GitHubAuthStatus, GitHubPullRequestForBranchResult } from "../types.js";
import { describeError } from "./workspace-pr-utils.js";

export type UseGitHubWorkspaceRepositoryOptions = {
  prTabEnabled: boolean;
  getGitHubAuthStatus: () => Promise<GitHubAuthStatus>;
  getGitHubPullRequestForCurrentBranch: () => Promise<GitHubPullRequestForBranchResult>;
};

export function useGitHubWorkspaceRepository({
  prTabEnabled,
  getGitHubAuthStatus,
  getGitHubPullRequestForCurrentBranch,
}: UseGitHubWorkspaceRepositoryOptions) {
  const [authStatus, setAuthStatus] = useState<GitHubAuthStatus>({ connected: false });
  const [authCheckPending, setAuthCheckPending] = useState(true);
  const [branchResult, setBranchResult] = useState<GitHubPullRequestForBranchResult | null>(null);
  const [loadingBranch, setLoadingBranch] = useState(false);
  const [repositoryLoadError, setRepositoryLoadError] = useState<string | null>(null);
  const [listInitialLoadPending, setListInitialLoadPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const branchResultRef = useRef<GitHubPullRequestForBranchResult | null>(null);
  useLayoutEffect(() => {
    branchResultRef.current = branchResult;
  });

  const refreshAuthStatus = useCallback(async () => {
    if (!prTabEnabled) {
      setAuthStatus({ connected: false });
      return;
    }
    try {
      setAuthStatus(await getGitHubAuthStatus());
      setAuthCheckPending(false);
    } catch (loadError) {
      setAuthCheckPending(false);
      setError(describeError(loadError));
    }
  }, [getGitHubAuthStatus, prTabEnabled]);

  const fetchRepositoryInfo = useCallback(async () => {
    const background = branchResultRef.current != null;
    if (!background) {
      setLoadingBranch(true);
      setListInitialLoadPending(true);
    }
    setError(null);
    setRepositoryLoadError(null);
    try {
      const result = await getGitHubPullRequestForCurrentBranch();
      setBranchResult(result);
      if (!result.repository) {
        setListInitialLoadPending(false);
      }
    } catch (loadError) {
      setBranchResult(null);
      setListInitialLoadPending(false);
      const message = describeError(loadError);
      setRepositoryLoadError(message);
      setError(message);
      await refreshAuthStatus();
    } finally {
      if (!background) {
        setLoadingBranch(false);
      }
    }
  }, [getGitHubPullRequestForCurrentBranch, refreshAuthStatus]);

  const refreshRepositoryInfo = useCallback(async () => {
    if (!prTabEnabled || !authStatus.connected) {
      setBranchResult(null);
      setListInitialLoadPending(false);
      return;
    }

    await fetchRepositoryInfo();
  }, [authStatus.connected, fetchRepositoryInfo, prTabEnabled]);

  const handleListInitialLoadSettled = useCallback(() => {
    setListInitialLoadPending(false);
  }, []);

  const getBranchResult = useCallback(() => branchResultRef.current, []);

  return {
    authStatus,
    setAuthStatus,
    authCheckPending,
    setAuthCheckPending,
    branchResult,
    getBranchResult,
    setBranchResult,
    loadingBranch,
    setLoadingBranch,
    repositoryLoadError,
    listInitialLoadPending,
    error,
    setError,
    refreshAuthStatus,
    fetchRepositoryInfo,
    refreshRepositoryInfo,
    handleListInitialLoadSettled,
  };
}
