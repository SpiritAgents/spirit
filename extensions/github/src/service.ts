import { explainGitHubApiError } from "./api-error.js";
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { SpiritSearchResult } from "@spiritagent/extension-sdk";

import { assertGitHubPullRequestMergeMethod, mergePullRequest } from "./pull-request-merge.js";
import { findOpenPullRequestForHead, getPullRequestDetail } from "./pull-request.js";
import { getPullRequestConversation } from "./conversation.js";
import { getPullRequestFiles } from "./pull-request-files.js";
import { getPullRequestCommits } from "./pull-request-commits.js";
import { getPullRequestChecks } from "./pull-request-checks.js";
import { markPullRequestReadyForReview } from "./pull-request-ready.js";
import { listPullRequests, getPullRequestTabCounts } from "./pull-request-list.js";
import { listUserGitHubRepositories, searchGitHubRepositories } from "./automation-repositories.js";
import { GitHubOAuthError } from "./oauth.js";
import { searchPullRequests, type GitHubPullRequestSearchRequest } from "./pull-request-search.js";
import { parseGitHubRemoteUrl } from "./remote.js";
import type {
  GitHubAuthStatus,
  GitHubPullRequestConversationSnapshot,
  GitHubPullRequestDetail,
  GitHubPullRequestFilesSnapshot,
  GitHubPullRequestCommitsSnapshot,
  GitHubPullRequestChecksSnapshot,
  GitHubPullRequestForBranchResult,
  GitHubPullRequestListSnapshot,
  GitHubPullRequestMergeResult,
  GitHubPullRequestTabCounts,
  GitHubRepositoryRef,
} from "./types.js";

import type {
  GetGitHubPullRequestDetailRequest,
  GetGitHubPullRequestTabCountsRequest,
  GitHubAutomationRepositoriesSnapshot,
  ListGitHubAutomationRepositoriesRequest,
  ListGitHubPullRequestsRequest,
  MergeGitHubPullRequestRequest,
  SearchGitHubAutomationRepositoriesRequest,
  SearchGitHubAutomationRepositoriesSnapshot,
} from "./types.js";
const execFileAsync = promisify(execFile);
const MAX_ORIGIN_CACHE_ENTRIES = 64;

interface WatchedFileStamp {
  path: string;
  mtimeMs: number;
  size: number;
  existed: boolean;
}

interface GitOriginCacheEntry {
  url: string | null;
  watchedFiles: WatchedFileStamp[];
}

async function readFileStamp(filePath: string): Promise<WatchedFileStamp> {
  try {
    const info = await stat(filePath);
    return { path: filePath, mtimeMs: info.mtimeMs, size: info.size, existed: true };
  } catch {
    return { path: filePath, mtimeMs: 0, size: 0, existed: false };
  }
}

async function resolveGitConfigWatchedFiles(
  workspaceRoot: string,
): Promise<WatchedFileStamp[] | null> {
  if (process.env.GIT_DIR) {
    return null;
  }
  const resolvedRoot = path.resolve(workspaceRoot);
  const intermediateDotGits: WatchedFileStamp[] = [];
  let currentDir = resolvedRoot;
  while (true) {
    const dotGitPath = path.join(currentDir, ".git");
    try {
      const dotGitStat = await stat(dotGitPath);
      // Watch all intermediate `.git` paths between workspaceRoot and the discovered repo root
      // so a nested `git init` at any intermediate ancestor invalidates the inherited cache.
      const watched: WatchedFileStamp[] = [...intermediateDotGits];
      if (dotGitStat.isDirectory()) {
        const configStamp = await readFileStamp(path.join(dotGitPath, "config"));
        if (!configStamp.existed) return null;
        watched.push(configStamp);
        return watched;
      }
      if (dotGitStat.isFile()) {
        watched.push({
          path: dotGitPath,
          mtimeMs: dotGitStat.mtimeMs,
          size: dotGitStat.size,
          existed: true,
        });
        const content = await readFile(dotGitPath, "utf8");
        const match = content.match(/^gitdir:\s*(.+)$/im);
        if (!match?.[1]) return null;
        const gitDir = path.resolve(currentDir, match[1].trim());
        let commonDir = gitDir;
        const commonDirPath = path.join(gitDir, "commondir");
        const commonDirStamp = await readFileStamp(commonDirPath);
        if (commonDirStamp.existed) {
          watched.push(commonDirStamp);
          const commonDirRaw = (await readFile(commonDirPath, "utf8")).trim();
          if (commonDirRaw) {
            commonDir = path.resolve(gitDir, commonDirRaw);
          }
        }
        const configStamp = await readFileStamp(path.join(commonDir, "config"));
        if (!configStamp.existed) return null;
        watched.push(configStamp);
        if (commonDir !== gitDir) {
          watched.push(await readFileStamp(path.join(gitDir, "config.worktree")));
        }
        return watched;
      }
      return null;
    } catch {
      intermediateDotGits.push({
        path: dotGitPath,
        mtimeMs: 0,
        size: 0,
        existed: false,
      });
      const parent = path.dirname(currentDir);
      if (parent === currentDir) {
        return null;
      }
      currentDir = parent;
    }
  }
}

async function isGitOriginCacheEntryFresh(entry: GitOriginCacheEntry): Promise<boolean> {
  const current = await Promise.all(entry.watchedFiles.map((file) => readFileStamp(file.path)));
  for (let index = 0; index < entry.watchedFiles.length; index += 1) {
    const prev = entry.watchedFiles[index]!;
    const next = current[index]!;
    if (prev.existed !== next.existed || prev.mtimeMs !== next.mtimeMs || prev.size !== next.size) {
      return false;
    }
  }
  return true;
}

export interface GitHubWorkspaceContext {
  workspaceRoot: string;
  branch: string;
}
export interface GitHubCredentialReader {
  token(): Promise<string | undefined>;
  status(): Promise<GitHubAuthStatus>;
  clear(): Promise<void>;
}

export function createGitHubService(
  auth: GitHubCredentialReader,
  options: {
    readOrigin?: (root: string) => Promise<string | null>;
    onRepoMutation?: (repository: GitHubRepositoryRef) => void;
  } = {},
) {
  const loadGitHubAccessToken = () => auth.token();
  const getGitHubAuthStatusFromStorage = () => auth.status();
  const clearGitHubOAuthCredentials = () => auth.clear();
  async function getGitHubAuthStatusCommand(): Promise<GitHubAuthStatus> {
    return getGitHubAuthStatusFromStorage();
  }

  const originCache = new Map<string, GitOriginCacheEntry>();
  const originInFlight = new Map<string, Promise<string | null>>();

  async function readGitOriginRemoteUrlUncached(workspaceRoot: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
        cwd: workspaceRoot,
        windowsHide: true,
      });
      const trimmed = stdout.trim();
      return trimmed || null;
    } catch {
      return null;
    }
  }

  async function readGitOriginRemoteUrl(workspaceRoot: string): Promise<string | null> {
    const cacheKey = path.resolve(workspaceRoot);
    const cached = originCache.get(cacheKey);
    if (cached && (await isGitOriginCacheEntryFresh(cached))) {
      originCache.delete(cacheKey);
      originCache.set(cacheKey, cached);
      return cached.url;
    }

    const existing = originInFlight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const pending = (async () => {
      const watchedFiles = await resolveGitConfigWatchedFiles(workspaceRoot);
      const url = await readGitOriginRemoteUrlUncached(workspaceRoot);
      if (watchedFiles) {
        originCache.delete(cacheKey);
        if (originCache.size >= MAX_ORIGIN_CACHE_ENTRIES) {
          const oldest = originCache.keys().next().value;
          if (oldest !== undefined) originCache.delete(oldest);
        }
        originCache.set(cacheKey, { url, watchedFiles });
      } else {
        originCache.delete(cacheKey);
      }
      return url;
    })().finally(() => {
      originInFlight.delete(cacheKey);
    });

    originInFlight.set(cacheKey, pending);
    return pending;
  }

  const handleGitHubApiError = (error: unknown) =>
    explainGitHubApiError(error, clearGitHubOAuthCredentials);

  async function requireGitHubAccessToken(): Promise<string> {
    const accessToken = await loadGitHubAccessToken();
    if (!accessToken) {
      throw new Error("Connect GitHub before querying pull requests.");
    }
    return accessToken;
  }

  function parsePullRequestRepositoryRequest(
    request: GetGitHubPullRequestDetailRequest,
  ): GitHubRepositoryRef & { number: number } {
    const owner = request.owner.trim();
    const repo = request.repo.trim();
    const number = request.number;
    if (!owner || !repo || !Number.isFinite(number) || number <= 0) {
      throw new Error("Pull request owner, repository, and number are required.");
    }
    return { owner, repo, number };
  }

  async function resolveRepository(workspaceRoot: string): Promise<GitHubRepositoryRef | null> {
    if (!workspaceRoot) return null;
    const remoteUrl = await (options.readOrigin ?? readGitOriginRemoteUrl)(workspaceRoot);
    return remoteUrl ? parseGitHubRemoteUrl(remoteUrl) : null;
  }

  async function searchGitHubPullRequestsCommand({
    workspaceRoot,
    ...request
  }: Omit<GitHubPullRequestSearchRequest, "repository"> & {
    workspaceRoot: string;
  }): Promise<SpiritSearchResult> {
    try {
      const accessToken = await requireGitHubAccessToken();
      const repository = await resolveRepository(workspaceRoot);
      return await searchPullRequests(accessToken, { ...request, repository });
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestForCurrentBranchCommand(
    ctx: GitHubWorkspaceContext,
  ): Promise<GitHubPullRequestForBranchResult> {
    const branch = ctx.branch.trim() || null;
    const repository = await resolveRepository(ctx.workspaceRoot);
    if (!repository) {
      return {
        repository: null,
        branch,
        pullRequest: null,
      };
    }

    try {
      const accessToken = await requireGitHubAccessToken();
      const pullRequest = branch
        ? await findOpenPullRequestForHead(accessToken, repository, branch)
        : null;
      return {
        repository,
        branch,
        pullRequest,
      };
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestDetailCommand(
    request: GetGitHubPullRequestDetailRequest,
  ): Promise<GitHubPullRequestDetail> {
    const owner = request.owner.trim();
    const repo = request.repo.trim();
    const number = request.number;
    if (!owner || !repo || !Number.isFinite(number) || number <= 0) {
      throw new Error("Pull request owner, repository, and number are required.");
    }

    try {
      const accessToken = await requireGitHubAccessToken();
      return await getPullRequestDetail(accessToken, { owner, repo }, number);
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestConversationCommand(
    request: GetGitHubPullRequestDetailRequest,
  ): Promise<GitHubPullRequestConversationSnapshot> {
    const owner = request.owner.trim();
    const repo = request.repo.trim();
    const number = request.number;
    if (!owner || !repo || !Number.isFinite(number) || number <= 0) {
      throw new Error("Pull request owner, repository, and number are required.");
    }

    try {
      const accessToken = await requireGitHubAccessToken();
      return await getPullRequestConversation(accessToken, { owner, repo }, number, {
        timelinePage: request.conversationTimelinePage,
        reviewCommentsPage: request.conversationReviewCommentsPage,
        commitsPage: request.conversationCommitsPage,
        knownCommits: request.conversationKnownCommits,
        previousNextTimelinePage: request.conversationPreviousNextTimelinePage,
        previousNextReviewCommentsPage: request.conversationPreviousNextReviewCommentsPage,
        previousNextCommitsPage: request.conversationPreviousNextCommitsPage,
      });
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestFilesCommand(
    request: GetGitHubPullRequestDetailRequest,
  ): Promise<GitHubPullRequestFilesSnapshot> {
    const owner = request.owner.trim();
    const repo = request.repo.trim();
    const number = request.number;
    if (!owner || !repo || !Number.isFinite(number) || number <= 0) {
      throw new Error("Pull request owner, repository, and number are required.");
    }

    try {
      const accessToken = await requireGitHubAccessToken();
      return await getPullRequestFiles(accessToken, { owner, repo }, number);
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestCommitsCommand(
    request: GetGitHubPullRequestDetailRequest,
  ): Promise<GitHubPullRequestCommitsSnapshot> {
    const owner = request.owner.trim();
    const repo = request.repo.trim();
    const number = request.number;
    if (!owner || !repo || !Number.isFinite(number) || number <= 0) {
      throw new Error("Pull request owner, repository, and number are required.");
    }

    try {
      const accessToken = await requireGitHubAccessToken();
      return await getPullRequestCommits(accessToken, { owner, repo }, number);
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestChecksCommand(
    request: GetGitHubPullRequestDetailRequest,
  ): Promise<GitHubPullRequestChecksSnapshot> {
    const { owner, repo, number } = parsePullRequestRepositoryRequest(request);
    const checksAfter = request.checksAfter?.trim() || undefined;

    try {
      const accessToken = await requireGitHubAccessToken();
      return await getPullRequestChecks(
        accessToken,
        { owner, repo },
        number,
        checksAfter ? { after: checksAfter } : {},
      );
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function mergeGitHubPullRequestCommand(
    request: MergeGitHubPullRequestRequest,
  ): Promise<GitHubPullRequestMergeResult> {
    const { owner, repo, number } = parsePullRequestRepositoryRequest(request);
    const mergeMethod = assertGitHubPullRequestMergeMethod(request.mergeMethod);

    try {
      const accessToken = await requireGitHubAccessToken();
      const result = await mergePullRequest(accessToken, { owner, repo }, number, { mergeMethod });
      options.onRepoMutation?.({ owner, repo });
      return result;
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function markGitHubPullRequestReadyCommand(
    request: GetGitHubPullRequestDetailRequest,
  ): Promise<GitHubPullRequestDetail> {
    const { owner, repo, number } = parsePullRequestRepositoryRequest(request);

    try {
      const accessToken = await requireGitHubAccessToken();
      const nodeId =
        request.nodeId?.trim() ||
        (await getPullRequestDetail(accessToken, { owner, repo }, number)).nodeId;
      if (!nodeId) {
        throw new Error("Pull request node ID is unavailable.");
      }
      await markPullRequestReadyForReview(accessToken, nodeId);
      options.onRepoMutation?.({ owner, repo });
      return await getPullRequestDetail(accessToken, { owner, repo }, number);
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  function parseGitHubRepositoryRequest(
    request: GetGitHubPullRequestTabCountsRequest | ListGitHubPullRequestsRequest,
  ): GitHubRepositoryRef {
    const owner = request.owner.trim();
    const repo = request.repo.trim();
    if (!owner || !repo) {
      throw new Error("Pull request owner and repository are required.");
    }
    return { owner, repo };
  }

  async function listGitHubPullRequestsCommand(
    request: ListGitHubPullRequestsRequest,
  ): Promise<GitHubPullRequestListSnapshot> {
    const repository = parseGitHubRepositoryRequest(request);
    if (request.state !== "open" && request.state !== "closed") {
      throw new Error("Pull request list state must be open or closed.");
    }

    try {
      const accessToken = await requireGitHubAccessToken();
      return await listPullRequests(accessToken, {
        ...repository,
        state: request.state,
        ...(request.page && request.page > 0 ? { page: request.page } : {}),
        ...(request.query?.trim() ? { query: request.query.trim() } : {}),
      });
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function getGitHubPullRequestTabCountsCommand(
    request: GetGitHubPullRequestTabCountsRequest,
  ): Promise<GitHubPullRequestTabCounts> {
    const repository = parseGitHubRepositoryRequest(request);

    try {
      const accessToken = await requireGitHubAccessToken();
      return await getPullRequestTabCounts(accessToken, repository);
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function listGitHubAutomationRepositoriesCommand(
    request: ListGitHubAutomationRepositoriesRequest = {},
  ): Promise<GitHubAutomationRepositoriesSnapshot> {
    try {
      const accessToken = await requireGitHubAccessToken();
      const page = request.page && request.page > 0 ? request.page : 1;
      const result = await listUserGitHubRepositories(accessToken, { page });
      return {
        items: result.items,
        hasNextPage: result.hasNextPage,
      };
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  async function searchGitHubAutomationRepositoriesCommand(
    request: SearchGitHubAutomationRepositoriesRequest,
  ): Promise<SearchGitHubAutomationRepositoriesSnapshot> {
    try {
      const accessToken = await requireGitHubAccessToken();
      const status = await getGitHubAuthStatusFromStorage();
      const login = status.login?.trim();
      if (!login) {
        throw new GitHubOAuthError("GitHub login is unavailable.", 401);
      }
      const page = request.page && request.page > 0 ? request.page : 1;
      const result = await searchGitHubRepositories(accessToken, request.query ?? "", login, {
        page,
      });
      return {
        items: result.items,
        totalCount: result.totalCount,
      };
    } catch (error) {
      throw await handleGitHubApiError(error);
    }
  }

  return {
    getGitHubAuthStatus: getGitHubAuthStatusCommand,
    getGitHubPullRequestForCurrentBranch: getGitHubPullRequestForCurrentBranchCommand,
    getGitHubPullRequestDetail: getGitHubPullRequestDetailCommand,
    getGitHubPullRequestConversation: getGitHubPullRequestConversationCommand,
    getGitHubPullRequestFiles: getGitHubPullRequestFilesCommand,
    getGitHubPullRequestCommits: getGitHubPullRequestCommitsCommand,
    getGitHubPullRequestChecks: getGitHubPullRequestChecksCommand,
    mergeGitHubPullRequest: mergeGitHubPullRequestCommand,
    markGitHubPullRequestReady: markGitHubPullRequestReadyCommand,
    listGitHubPullRequests: listGitHubPullRequestsCommand,
    searchGitHubPullRequests: searchGitHubPullRequestsCommand,
    getGitHubPullRequestTabCounts: getGitHubPullRequestTabCountsCommand,
    listGitHubAutomationRepositories: listGitHubAutomationRepositoriesCommand,
    searchGitHubAutomationRepositories: searchGitHubAutomationRepositoriesCommand,
  };
}

export type GitHubService = ReturnType<typeof createGitHubService>;
