import type {
  GetGitHubPullRequestDetailRequest,
  GitHubPullRequestDetail,
  GitHubPullRequestForBranchResult,
  GitHubPullRequestSummary,
  GitHubWorkspaceSnapshot,
} from "../types.js";

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function resolveGitBranch(gitSnapshot?: GitHubWorkspaceSnapshot): string {
  return gitSnapshot?.selectedBranch?.trim() || gitSnapshot?.branch?.trim() || "";
}

export function pullRequestSummaryFromDetail(
  detail: GitHubPullRequestDetail,
): GitHubPullRequestSummary {
  return {
    number: detail.number,
    title: detail.title,
    state: detail.state,
    url: detail.url,
    authorLogin: detail.authorLogin,
    headRef: detail.headRef,
    headSha: detail.headSha,
    baseRef: detail.baseRef,
    draft: detail.draft,
  };
}

export function isSamePullRequestRequest(
  detail: GitHubPullRequestDetail | null,
  repository: GitHubPullRequestForBranchResult["repository"] | null | undefined,
  request: GetGitHubPullRequestDetailRequest,
): boolean {
  if (!detail || !repository) {
    return false;
  }
  return (
    detail.number === request.number &&
    repository.owner === request.owner &&
    repository.repo === request.repo
  );
}

export function resolveActivePullRequestRequest(
  branchResult: GitHubPullRequestForBranchResult | null,
  pinnedRequest: GetGitHubPullRequestDetailRequest | null,
  detail: GitHubPullRequestDetail | null,
): GetGitHubPullRequestDetailRequest | null {
  if (pinnedRequest) {
    return pinnedRequest;
  }
  const repository = branchResult?.repository ?? null;
  if (!repository || !detail) {
    return null;
  }
  return {
    owner: repository.owner,
    repo: repository.repo,
    number: detail.number,
  };
}
