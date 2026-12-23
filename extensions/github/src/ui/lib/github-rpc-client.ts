import type { SpiritDesktopTabPageApi } from "@spiritagent/extension-sdk";
import type { GitHubService } from "../../service.js";

export type GitHubTabRpcClient = Omit<GitHubService, "getGitHubPullRequestForCurrentBranch"> & {
  getGitHubPullRequestForCurrentBranch: () => ReturnType<
    GitHubService["getGitHubPullRequestForCurrentBranch"]
  >;
};

export const GITHUB_SERVICE_RPC_METHODS = {
  getGitHubAuthStatus: true,
  getGitHubPullRequestForCurrentBranch: true,
  getGitHubPullRequestDetail: true,
  getGitHubPullRequestConversation: true,
  getGitHubPullRequestFiles: true,
  getGitHubPullRequestCommits: true,
  getGitHubPullRequestChecks: true,
  mergeGitHubPullRequest: true,
  markGitHubPullRequestReady: true,
  listGitHubPullRequests: true,
  searchGitHubPullRequests: true,
  getGitHubPullRequestTabCounts: true,
  listGitHubAutomationRepositories: true,
  searchGitHubAutomationRepositories: true,
} as const satisfies Record<keyof GitHubService, true>;

function assignRpcMethod<K extends keyof GitHubTabRpcClient>(
  target: Partial<GitHubTabRpcClient>,
  page: Pick<SpiritDesktopTabPageApi, "request">,
  method: K,
): void {
  target[method] = ((...args: Parameters<GitHubTabRpcClient[K]>) =>
    args.length === 0
      ? page.request(method)
      : page.request(method, args[0])) as GitHubTabRpcClient[K];
}

export function createGitHubRpcClient(
  page: Pick<SpiritDesktopTabPageApi, "request">,
): GitHubTabRpcClient {
  const client: Partial<GitHubTabRpcClient> = {};
  for (const method of Object.keys(GITHUB_SERVICE_RPC_METHODS) as Array<keyof GitHubTabRpcClient>) {
    assignRpcMethod(client, page, method);
  }
  return client as GitHubTabRpcClient;
}
