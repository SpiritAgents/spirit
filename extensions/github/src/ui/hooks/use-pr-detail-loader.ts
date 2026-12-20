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

export type PrDetailTab = "conversations" | "commits" | "checks" | "changes";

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

function commitsSnapshotFromConversation(
  conversation: GitHubPullRequestConversationSnapshot,
): GitHubPullRequestCommitsSnapshot {
  return {
    commits: conversation.commits,
    hasMore: conversation.nextCommitsPage != null,
  };
}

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
  getGitHubPullRequestCommits?: (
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
  const filesSnapshotRef = useRef<GitHubPullRequestFilesSnapshot | null>(null);
  const checksSnapshotRef = useRef<GitHubPullRequestChecksSnapshot | null>(null);
  const activeTabRef = useRef<PrDetailTab>("conversations");
  const filesLoadedGenerationRef = useRef(-1);
  const checksLoadedGenerationRef = useRef(-1);
  const changesLoadInFlightRef = useRef(false);
  const checksLoadInFlightRef = useRef(false);
  const checksLoadMoreInFlightRef = useRef(false);
  const conversationLoadMoreInFlightRef = useRef(false);
  const bundleGenerationRef = useRef(0);

  useLayoutEffect(() => {
    detailRef.current = bundle.detail;
    filesSnapshotRef.current = bundle.filesSnapshot;
    checksSnapshotRef.current = bundle.checksSnapshot;
  });

  const resetPaginationState = useCallback(() => {
    changesLoadInFlightRef.current = false;
    checksLoadInFlightRef.current = false;
    checksLoadMoreInFlightRef.current = false;
    conversationLoadMoreInFlightRef.current = false;
    setLoadingMoreChecks(false);
    setLoadingMoreConversation(false);
  }, []);

  const clearBundle = useCallback(() => {
    bundleGenerationRef.current += 1;
    activeTabRef.current = "conversations";
    filesLoadedGenerationRef.current = -1;
    checksLoadedGenerationRef.current = -1;
    detailRef.current = null;
    filesSnapshotRef.current = null;
    checksSnapshotRef.current = null;
    setBundle(EMPTY_BUNDLE);
    setLoading(IDLE_LOADING);
    resetPaginationState();
  }, [resetPaginationState]);

  const ensureTabLoaded = useCallback(
    async (tab: PrDetailTab, request: GetGitHubPullRequestDetailRequest | null) => {
      activeTabRef.current = tab;
      if (!request) {
        return;
      }
      if (tab === "changes") {
        if (filesSnapshotRef.current !== null || changesLoadInFlightRef.current) {
          return;
        }
        const generation = bundleGenerationRef.current;
        changesLoadInFlightRef.current = true;
        setLoading((prev) => (prev.changes ? prev : { ...prev, changes: true }));
        onError(null);
        try {
          const nextFiles = await getGitHubPullRequestFiles(request);
          if (generation !== bundleGenerationRef.current) {
            return;
          }
          filesLoadedGenerationRef.current = generation;
          filesSnapshotRef.current = nextFiles;
          setBundle((prev) => ({ ...prev, filesSnapshot: nextFiles }));
        } catch (loadError) {
          if (generation === bundleGenerationRef.current) {
            onError(describeError(loadError));
            await refreshAuthStatus();
          }
        } finally {
          if (generation === bundleGenerationRef.current) {
            changesLoadInFlightRef.current = false;
            setLoading((prev) => (prev.changes ? { ...prev, changes: false } : prev));
          }
        }
        return;
      }

      if (tab === "checks") {
        if (checksSnapshotRef.current !== null || checksLoadInFlightRef.current) {
          return;
        }
        const generation = bundleGenerationRef.current;
        checksLoadInFlightRef.current = true;
        setLoading((prev) => (prev.checks ? prev : { ...prev, checks: true }));
        onError(null);
        try {
          const nextChecks = await getGitHubPullRequestChecks(request);
          if (generation !== bundleGenerationRef.current) {
            return;
          }
          checksLoadedGenerationRef.current = generation;
          checksSnapshotRef.current = nextChecks;
          setBundle((prev) => ({ ...prev, checksSnapshot: nextChecks }));
        } catch (loadError) {
          if (generation === bundleGenerationRef.current) {
            onError(describeError(loadError));
            await refreshAuthStatus();
          }
        } finally {
          if (generation === bundleGenerationRef.current) {
            checksLoadInFlightRef.current = false;
            setLoading((prev) => (prev.checks ? { ...prev, checks: false } : prev));
          }
        }
      }
    },
    [getGitHubPullRequestChecks, getGitHubPullRequestFiles, onError, refreshAuthStatus],
  );

  const loadPullRequestBundle = useCallback(
    async (
      request: GetGitHubPullRequestDetailRequest,
      options?: { background?: boolean; activeTab?: PrDetailTab },
    ) => {
      const background = options?.background ?? false;
      const tab = options?.activeTab ?? (background ? activeTabRef.current : "conversations");
      activeTabRef.current = tab;
      const generation = ++bundleGenerationRef.current;
      resetPaginationState();
      const loadFilesEagerly = tab === "changes";
      const loadChecksEagerly = tab === "checks";
      if (!background) {
        filesLoadedGenerationRef.current = -1;
        checksLoadedGenerationRef.current = -1;
        detailRef.current = null;
        filesSnapshotRef.current = null;
        checksSnapshotRef.current = null;
        setBundle(EMPTY_BUNDLE);
        setLoading({
          detail: true,
          conversation: true,
          changes: loadFilesEagerly,
          commits: true,
          checks: loadChecksEagerly,
        });
      }
      onError(null);
      let shouldReloadActiveChanges = false;
      let shouldReloadActiveChecks = false;
      try {
        const [nextDetail, nextConversation, nextFiles, nextChecks] = await Promise.all([
          getGitHubPullRequestDetail(request),
          getGitHubPullRequestConversation(request),
          loadFilesEagerly ? getGitHubPullRequestFiles(request) : Promise.resolve(null),
          loadChecksEagerly ? getGitHubPullRequestChecks(request) : Promise.resolve(null),
        ]);
        if (generation !== bundleGenerationRef.current) {
          return;
        }
        const nextCommits = commitsSnapshotFromConversation(nextConversation);
        const sameHeadSha =
          background &&
          detailRef.current?.number === nextDetail.number &&
          detailRef.current.headSha === nextDetail.headSha;
        const filesLoadedMidPoll = filesLoadedGenerationRef.current === generation;
        const checksLoadedMidPoll = checksLoadedGenerationRef.current === generation;
        const preservedFiles = loadFilesEagerly
          ? nextFiles
          : sameHeadSha || filesLoadedMidPoll
            ? filesSnapshotRef.current
            : null;
        const preservedChecks = loadChecksEagerly
          ? nextChecks
          : checksLoadedMidPoll ||
              (sameHeadSha && (nextDetail.merged || nextDetail.state === "closed"))
            ? checksSnapshotRef.current
            : null;
        if (loadFilesEagerly) {
          filesLoadedGenerationRef.current = generation;
        }
        if (loadChecksEagerly) {
          checksLoadedGenerationRef.current = generation;
        }
        detailRef.current = nextDetail;
        filesSnapshotRef.current = preservedFiles;
        checksSnapshotRef.current = preservedChecks;
        shouldReloadActiveChanges =
          preservedFiles === null &&
          activeTabRef.current === "changes" &&
          !changesLoadInFlightRef.current;
        shouldReloadActiveChecks =
          preservedChecks === null &&
          activeTabRef.current === "checks" &&
          !checksLoadInFlightRef.current;
        setBundle({
          detail: nextDetail,
          conversation: nextConversation,
          filesSnapshot: preservedFiles,
          commitsSnapshot: nextCommits,
          checksSnapshot: preservedChecks,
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
          filesLoadedGenerationRef.current = -1;
          checksLoadedGenerationRef.current = -1;
          detailRef.current = null;
          filesSnapshotRef.current = null;
          checksSnapshotRef.current = null;
          setBundle(EMPTY_BUNDLE);
        }
        onError(describeError(loadError));
        await refreshAuthStatus();
      } finally {
        if (generation === bundleGenerationRef.current) {
          setLoading({
            ...IDLE_LOADING,
            changes: changesLoadInFlightRef.current,
            checks: checksLoadInFlightRef.current,
          });
          if (shouldReloadActiveChanges) {
            void ensureTabLoaded("changes", request);
          }
          if (shouldReloadActiveChecks) {
            void ensureTabLoaded("checks", request);
          }
        }
      }
    },
    [
      ensureTabLoaded,
      getGitHubPullRequestChecks,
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
          commitsSnapshot: commitsSnapshotFromConversation(nextPage),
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
    ensureTabLoaded,
    loadPullRequestBundle,
    loadPullRequestData,
    loadMoreChecks,
    loadMoreConversation,
  };
}
