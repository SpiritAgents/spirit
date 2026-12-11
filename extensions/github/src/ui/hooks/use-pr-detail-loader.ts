import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { appendPullRequestChecksPages } from "../../pull-request-checks-pages.js";
import { appendPullRequestConversationPages } from "../../pull-request-conversation-pages.js";
import type {
  GetGitHubPullRequestDetailRequest,
  GitHubPullRequestChecksSnapshot,
  GitHubPullRequestCommitsSnapshot,
  GitHubPullRequestConversationSnapshot,
  GitHubPullRequestDetail,
  GitHubPullRequestFilesSnapshot,
  GitHubPullRequestForBranchResult,
} from "../types.js";
import { describeError, pullRequestSummaryFromDetail } from "./workspace-pr-utils.js";

type PrDetailBundle = {
  detail: GitHubPullRequestDetail | null;
  conversation: GitHubPullRequestConversationSnapshot | null;
  filesSnapshot: GitHubPullRequestFilesSnapshot | null;
  commitsSnapshot: GitHubPullRequestCommitsSnapshot | null;
  checksSnapshot: GitHubPullRequestChecksSnapshot | null;
};

type PrDetailLoadingState = {
  detail: boolean;
  conversation: boolean;
  changes: boolean;
  commits: boolean;
  checks: boolean;
};

const EMPTY_BUNDLE: PrDetailBundle = {
  detail: null,
  conversation: null,
  filesSnapshot: null,
  commitsSnapshot: null,
  checksSnapshot: null,
};

const IDLE_LOADING: PrDetailLoadingState = {
  detail: false,
  conversation: false,
  changes: false,
  commits: false,
  checks: false,
};

const ALL_LOADING: PrDetailLoadingState = {
  detail: true,
  conversation: true,
  changes: true,
  commits: true,
  checks: true,
};

export type UsePrDetailLoaderOptions = {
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
  onBranchResultChange: (result: GitHubPullRequestForBranchResult) => void;
  onError: (message: string | null) => void;
  refreshAuthStatus: () => Promise<void>;
};

export function usePrDetailLoader({
  getGitHubPullRequestDetail,
  getGitHubPullRequestConversation,
  getGitHubPullRequestFiles,
  getGitHubPullRequestCommits,
  getGitHubPullRequestChecks,
  onBranchResultChange,
  onError,
  refreshAuthStatus,
}: UsePrDetailLoaderOptions) {
  const [bundle, setBundle] = useState<PrDetailBundle>(EMPTY_BUNDLE);
  const [loading, setLoading] = useState<PrDetailLoadingState>(IDLE_LOADING);
  const [loadingMoreChecks, setLoadingMoreChecks] = useState(false);
  const [loadingMoreConversation, setLoadingMoreConversation] = useState(false);

  const detailRef = useRef<GitHubPullRequestDetail | null>(null);
  const checksLoadMoreInFlightRef = useRef(false);
  const conversationLoadMoreInFlightRef = useRef(false);
  const bundleGenerationRef = useRef(0);

  useLayoutEffect(() => {
    detailRef.current = bundle.detail;
  });

  const resetPaginationState = useCallback(() => {
    checksLoadMoreInFlightRef.current = false;
    conversationLoadMoreInFlightRef.current = false;
    setLoadingMoreChecks(false);
    setLoadingMoreConversation(false);
  }, []);

  const clearBundle = useCallback(() => {
    bundleGenerationRef.current += 1;
    setBundle(EMPTY_BUNDLE);
    setLoading(IDLE_LOADING);
    resetPaginationState();
  }, [resetPaginationState]);

  const loadPullRequestBundle = useCallback(
    async (request: GetGitHubPullRequestDetailRequest, options?: { background?: boolean }) => {
      const background = options?.background ?? false;
      const generation = ++bundleGenerationRef.current;
      resetPaginationState();
      if (!background) {
        setBundle(EMPTY_BUNDLE);
        setLoading(ALL_LOADING);
      }
      onError(null);
      try {
        const [nextDetail, nextConversation, nextFiles, nextCommits, nextChecks] =
          await Promise.all([
            getGitHubPullRequestDetail(request),
            getGitHubPullRequestConversation(request),
            getGitHubPullRequestFiles(request),
            getGitHubPullRequestCommits(request),
            getGitHubPullRequestChecks(request),
          ]);
        if (generation !== bundleGenerationRef.current) {
          return;
        }
        setBundle({
          detail: nextDetail,
          conversation: nextConversation,
          filesSnapshot: nextFiles,
          commitsSnapshot: nextCommits,
          checksSnapshot: nextChecks,
        });
        onBranchResultChange({
          repository: { owner: request.owner, repo: request.repo },
          branch: nextDetail.headRef,
          pullRequest: pullRequestSummaryFromDetail(nextDetail),
        });
      } catch (loadError) {
        if (generation !== bundleGenerationRef.current) {
          return;
        }
        if (!background) {
          setBundle(EMPTY_BUNDLE);
        }
        onError(describeError(loadError));
        await refreshAuthStatus();
      } finally {
        if (generation === bundleGenerationRef.current) {
          setLoading(IDLE_LOADING);
        }
      }
    },
    [
      getGitHubPullRequestChecks,
      getGitHubPullRequestCommits,
      getGitHubPullRequestConversation,
      getGitHubPullRequestDetail,
      getGitHubPullRequestFiles,
      onBranchResultChange,
      onError,
      refreshAuthStatus,
      resetPaginationState,
    ],
  );

  const loadPullRequestData = useCallback(
    async (result: GitHubPullRequestForBranchResult, options?: { background?: boolean }) => {
      const pullRequest = result.pullRequest;
      const repository = result.repository;
      if (!pullRequest || !repository) {
        clearBundle();
        return;
      }

      await loadPullRequestBundle(
        {
          owner: repository.owner,
          repo: repository.repo,
          number: pullRequest.number,
        },
        options,
      );
    },
    [clearBundle, loadPullRequestBundle],
  );

  const loadMoreChecks = useCallback(
    async (request: GetGitHubPullRequestDetailRequest | null) => {
      if (checksLoadMoreInFlightRef.current || loadingMoreChecks || loading.checks) {
        return;
      }

      const snapshot = bundle.checksSnapshot;
      const cursor = snapshot?.nextCursor;
      if (!request || !snapshot?.hasMore || !cursor) {
        return;
      }

      const generation = bundleGenerationRef.current;
      checksLoadMoreInFlightRef.current = true;
      setLoadingMoreChecks(true);
      onError(null);
      try {
        const nextPage = await getGitHubPullRequestChecks({
          ...request,
          checksAfter: cursor,
        });
        if (generation !== bundleGenerationRef.current) {
          return;
        }
        setBundle((prev) => ({
          ...prev,
          checksSnapshot: {
            ...nextPage,
            checks: appendPullRequestChecksPages(
              prev.checksSnapshot?.checks ?? snapshot.checks,
              nextPage.checks,
            ),
          },
        }));
      } catch (loadError) {
        if (generation === bundleGenerationRef.current) {
          onError(describeError(loadError));
        }
      } finally {
        if (generation === bundleGenerationRef.current) {
          checksLoadMoreInFlightRef.current = false;
          setLoadingMoreChecks(false);
        }
      }
    },
    [bundle.checksSnapshot, getGitHubPullRequestChecks, loading.checks, loadingMoreChecks, onError],
  );

  const loadMoreConversation = useCallback(
    async (request: GetGitHubPullRequestDetailRequest | null) => {
      if (
        conversationLoadMoreInFlightRef.current ||
        loadingMoreConversation ||
        loading.conversation
      ) {
        return;
      }

      const snapshot = bundle.conversation;
      if (
        !request ||
        !snapshot?.hasMore ||
        (snapshot.nextTimelinePage == null &&
          snapshot.nextReviewCommentsPage == null &&
          snapshot.nextCommitsPage == null)
      ) {
        return;
      }

      const generation = bundleGenerationRef.current;
      conversationLoadMoreInFlightRef.current = true;
      setLoadingMoreConversation(true);
      onError(null);
      try {
        const nextPage = await getGitHubPullRequestConversation({
          ...request,
          conversationTimelinePage: snapshot.nextTimelinePage,
          conversationReviewCommentsPage: snapshot.nextReviewCommentsPage,
          conversationCommitsPage: snapshot.nextCommitsPage,
          conversationKnownCommits: snapshot.commits,
          conversationPreviousNextTimelinePage: snapshot.nextTimelinePage,
          conversationPreviousNextReviewCommentsPage: snapshot.nextReviewCommentsPage,
          conversationPreviousNextCommitsPage: snapshot.nextCommitsPage,
        });
        if (generation !== bundleGenerationRef.current) {
          return;
        }
        setBundle((prev) => ({
          ...prev,
          conversation: {
            ...nextPage,
            items: appendPullRequestConversationPages(
              prev.conversation?.items ?? snapshot.items,
              nextPage.items,
            ),
          },
        }));
      } catch (loadError) {
        if (generation === bundleGenerationRef.current) {
          onError(describeError(loadError));
        }
      } finally {
        if (generation === bundleGenerationRef.current) {
          conversationLoadMoreInFlightRef.current = false;
          setLoadingMoreConversation(false);
        }
      }
    },
    [
      bundle.conversation,
      getGitHubPullRequestConversation,
      loading.conversation,
      loadingMoreConversation,
      onError,
    ],
  );

  const getActiveDetail = useCallback(() => detailRef.current, []);

  return {
    detail: bundle.detail,
    conversation: bundle.conversation,
    filesSnapshot: bundle.filesSnapshot,
    commitsSnapshot: bundle.commitsSnapshot,
    checksSnapshot: bundle.checksSnapshot,
    getActiveDetail,
    loadingDetail: loading.detail,
    loadingConversation: loading.conversation,
    loadingChanges: loading.changes,
    loadingCommits: loading.commits,
    loadingChecks: loading.checks,
    loadingMoreChecks,
    loadingMoreConversation,
    clearBundle,
    loadPullRequestBundle,
    loadPullRequestData,
    loadMoreChecks,
    loadMoreConversation,
  };
}
