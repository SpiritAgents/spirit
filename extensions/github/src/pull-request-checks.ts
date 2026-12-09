import { getPullRequestChecksViaGraphQL } from "./pull-request-checks-graphql.js";
import type { GitHubPullRequestChecksSnapshot, GitHubRepositoryRef } from "./types.js";

export interface GetPullRequestChecksOptions {
  perPage?: number;
  after?: string;
}

export async function getPullRequestChecks(
  accessToken: string,
  repository: GitHubRepositoryRef,
  number: number,
  options: GetPullRequestChecksOptions = {},
): Promise<GitHubPullRequestChecksSnapshot> {
  return getPullRequestChecksViaGraphQL(accessToken, repository, number, options);
}
