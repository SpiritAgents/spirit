import type { SpiritSearchItem, SpiritSearchResult } from "@spiritagent/extension-sdk";

import { executeGitHubGraphQL } from "./github-graphql.js";
import { parseGitHubPullRequestUrl, type GitHubPullRequestUrlRef } from "./pull-request-url.js";
import type { GitHubRepositoryRef } from "./types.js";

const PAGE_SIZE = 30;
/** All lists other sources too, so it only gets the best results. */
const ALL_SIZE = 5;
const ALL_SEARCH_SIZE = 10;

export interface GitHubPullRequestSearchRequest {
  query: string;
  scope: "all" | "tab";
  cursor?: string;
  /** Repository of the workspace in view. */
  repository: GitHubRepositoryRef | null;
}

interface PullRequestNode {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  repository: { nameWithOwner: string };
}

interface PullRequestConnection {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  /** Holds an empty object for a result the token cannot read. */
  nodes: (Partial<PullRequestNode> | null)[];
}

const PULL_REQUEST_FIELDS = `
  number
  title
  state
  isDraft
  repository { nameWithOwner }
`;
const CONNECTION_FIELDS = `
  pageInfo { hasNextPage endCursor }
  nodes { ... on PullRequest { ${PULL_REQUEST_FIELDS} } }
`;

/** Pull requests of the repository in view, and the ones the account created or took part in. */
function searchScope(repository: GitHubRepositoryRef | null): string {
  const sources = ["involves:@me", "reviewed-by:@me"];
  if (repository) sources.unshift(`repo:${repository.owner}/${repository.repo}`);
  return `is:pr (${sources.join(" OR ")})`;
}

/**
 * Parentheses group terms in GitHub's syntax, but titles such as `fix(web): …` are full of them.
 * One group around the whole text keeps an OR in it from escaping the scope.
 */
function searchTerms(query: string): string {
  const text = query.replace(/[()]/gu, " ").trim();
  const closed = text.split('"').length % 2 ? text : text.replace(/"(?=[^"]*$)/u, " ").trim();
  return closed ? ` (${closed})` : "";
}

export function parsePullRequestItemId(id: string): GitHubPullRequestUrlRef {
  const [, owner, repo, number] = /^([^/#]+)\/([^/#]+)#(\d+)$/u.exec(id) ?? [];
  if (!owner || !repo || !number) throw new Error(`Invalid pull request: ${id}`);
  return { owner, repo, number: Number(number) };
}

function statusIcon({ state, isDraft }: PullRequestNode): SpiritSearchItem["icon"] {
  const name =
    state === "MERGED"
      ? "git-merge"
      : state === "CLOSED"
        ? "pull-request-closed"
        : isDraft
          ? "pull-request-draft"
          : "pull-request";
  return { type: "spirit", name };
}

function listed(connection: PullRequestConnection | null | undefined): PullRequestNode[] {
  return (connection?.nodes ?? []).filter(
    (node): node is PullRequestNode => !!node?.number && !!node.repository,
  );
}

function toResult(
  pullRequests: readonly PullRequestNode[],
  { scope, repository }: GitHubPullRequestSearchRequest,
  cursor?: string | null,
): SpiritSearchResult {
  const groups = new Map<string, SpiritSearchItem[]>();
  const current = repository && `${repository.owner}/${repository.repo}`.toLowerCase();
  if (scope === "tab" && current) {
    const name = pullRequests.find(
      (item) => item.repository.nameWithOwner.toLowerCase() === current,
    )?.repository.nameWithOwner;
    if (name) groups.set(name, []);
  }
  const seen = new Set<string>();
  for (const item of pullRequests) {
    const { nameWithOwner } = item.repository;
    const id = `${nameWithOwner}#${item.number}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const name = scope === "tab" ? nameWithOwner : "";
    const items = groups.get(name) ?? [];
    groups.set(name, items);
    items.push({
      id,
      title: item.title.trim() || `#${item.number}`,
      label: scope === "tab" ? `#${item.number}` : `${nameWithOwner} #${item.number}`,
      icon: statusIcon(item),
    });
  }
  return {
    groups: [...groups].map(([name, items]) => (name ? { name, items } : { items })),
    ...(cursor ? { cursor } : {}),
  };
}

async function findPullRequest(
  accessToken: string,
  { owner, repo, number }: GitHubPullRequestUrlRef,
): Promise<PullRequestNode[]> {
  const data = await executeGitHubGraphQL<{
    repository?: { pullRequest?: PullRequestNode | null } | null;
  }>(
    accessToken,
    `query PullRequestByUrl($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) { ${PULL_REQUEST_FIELDS} }
      }
    }`,
    { owner, repo, number },
    { partial: true },
  );
  const pullRequest = data.repository?.pullRequest;
  return pullRequest ? [pullRequest] : [];
}

export async function searchPullRequests(
  accessToken: string,
  request: GitHubPullRequestSearchRequest,
): Promise<SpiritSearchResult> {
  const { query, scope, cursor, repository } = request;
  const target = parseGitHubPullRequestUrl(query);
  if (target) return toResult(await findPullRequest(accessToken, target), request);

  const within = searchScope(repository);
  const open = `${within} is:open sort:updated-desc`;
  const terms = searchTerms(query);
  const size = scope === "tab" ? PAGE_SIZE : terms ? ALL_SEARCH_SIZE : ALL_SIZE;
  // GitHub only matches whole words. Titles of open pull requests also match while typing.
  const typing = !!terms && !cursor;
  const data = await executeGitHubGraphQL<{
    found: PullRequestConnection | null;
    open?: PullRequestConnection | null;
  }>(
    accessToken,
    `query SearchPullRequests(
      $found: String!, $size: Int!, $cursor: String, $open: String!, $typing: Boolean!
    ) {
      found: search(query: $found, type: ISSUE_ADVANCED, first: $size, after: $cursor) {
        ${CONNECTION_FIELDS}
      }
      open: search(query: $open, type: ISSUE_ADVANCED, first: ${PAGE_SIZE}) @include(if: $typing) {
        ${CONNECTION_FIELDS}
      }
    }`,
    { found: terms ? within + terms : open, size, cursor: cursor ?? null, open, typing },
    { partial: true },
  );
  if (!data.found) throw new Error("GitHub returned no pull requests.");

  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const matching = listed(data.open).filter(({ title, number, repository }) => {
    const text = `${title} ${repository.nameWithOwner}#${number}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const { hasNextPage, endCursor } = data.found.pageInfo;
  const pullRequests = [...matching, ...listed(data.found)];
  return scope === "all"
    ? toResult(pullRequests.slice(0, size), request)
    : toResult(pullRequests, request, hasNextPage ? endCursor : null);
}
