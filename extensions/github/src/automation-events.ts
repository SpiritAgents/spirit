import { createHash } from "node:crypto";

import { githubApiHeaders, githubFetch, readGitHubJson } from "./github-api.js";
import { GITHUB_API_BASE_URL } from "./oauth-config.js";
import type { GitHubAutomationEvent } from "./automation-types.js";

const MAX_AUTOMATION_ETAG_ENTRIES = 256;

export interface GitHubAutomationIssuesEtagEntry {
  etag: string;
  tokenFingerprint: string;
  perPage: number;
  items: GitHubAutomationIssueItem[];
  maxIssueNumber: number;
}

function fingerprintAccessToken(accessToken: string): string {
  return createHash("sha256").update(accessToken).digest("hex");
}

function readMaxIssueNumberFromPayload(payload: GitHubIssueApiItem[]): number {
  let maxNumber = 0;
  for (const item of payload) {
    if (
      typeof item.number === "number" &&
      Number.isInteger(item.number) &&
      item.number > maxNumber
    ) {
      maxNumber = item.number;
    }
  }
  return maxNumber;
}

export interface GitHubAutomationIssueItem {
  number: number;
  htmlUrl: string;
  isPullRequest: boolean;
  createdAt: string;
}

interface GitHubIssueApiItem {
  number: number;
  html_url: string;
  created_at?: string | null;
  pull_request?: { url?: string | null } | null;
}

function mapIssueItem(item: GitHubIssueApiItem): GitHubAutomationIssueItem | undefined {
  if (typeof item.number !== "number" || !Number.isInteger(item.number) || item.number <= 0) {
    return undefined;
  }
  const htmlUrl = item.html_url?.trim();
  if (!htmlUrl) {
    return undefined;
  }
  return {
    number: item.number,
    htmlUrl,
    isPullRequest: Boolean(item.pull_request),
    createdAt: item.created_at?.trim() || new Date(0).toISOString(),
  };
}

export async function listRepositoryIssuesForAutomation(
  accessToken: string,
  owner: string,
  repo: string,
  options?: {
    sinceNumber?: number;
    perPage?: number;
    maxPages?: number;
    signal?: AbortSignal;
    etagCache?: Map<string, GitHubAutomationIssuesEtagEntry>;
    onFirstPage?: (info: { maxIssueNumber: number }) => void;
  },
): Promise<GitHubAutomationIssueItem[]> {
  const sinceNumber = options?.sinceNumber ?? 0;
  const perPage = options?.perPage ?? 100;
  const maxPages = options?.maxPages ?? 10;
  const allItems: GitHubAutomationIssueItem[] = [];
  const repoKey = githubAutomationRepoKey(owner, repo);
  const etagCache = options?.etagCache;
  const tokenFingerprint = etagCache ? fingerprintAccessToken(accessToken) : "";

  for (let page = 1; page <= maxPages; page += 1) {
    const url = new URL(
      `${GITHUB_API_BASE_URL}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
    );
    url.searchParams.set("state", "all");
    url.searchParams.set("sort", "created");
    url.searchParams.set("direction", "desc");
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.set("page", String(page));

    const headers = githubApiHeaders(accessToken);
    const cachedPage1 = page === 1 && etagCache ? etagCache.get(repoKey) : undefined;
    const usableCachedPage1 =
      cachedPage1 &&
      cachedPage1.tokenFingerprint === tokenFingerprint &&
      cachedPage1.perPage === perPage
        ? cachedPage1
        : undefined;
    if (usableCachedPage1) {
      headers["If-None-Match"] = usableCachedPage1.etag;
    }

    const response = await githubFetch(url, {
      headers,
      signal: options?.signal,
    });

    let pageItems: GitHubAutomationIssueItem[];
    let firstPageMaxIssueNumber = 0;

    if (page === 1 && response.status === 304 && usableCachedPage1) {
      etagCache!.delete(repoKey);
      etagCache!.set(repoKey, usableCachedPage1);
      pageItems = usableCachedPage1.items;
      firstPageMaxIssueNumber = usableCachedPage1.maxIssueNumber;
    } else {
      if (
        !response.ok &&
        page === 1 &&
        etagCache &&
        (response.status === 401 ||
          response.status === 403 ||
          response.status === 404 ||
          response.status === 410)
      ) {
        etagCache.delete(repoKey);
      }
      const payload = await readGitHubJson<GitHubIssueApiItem[]>(response);
      pageItems = payload
        .map((item) => mapIssueItem(item))
        .filter((item): item is GitHubAutomationIssueItem => item !== undefined);
      if (page === 1) {
        firstPageMaxIssueNumber = readMaxIssueNumberFromPayload(payload);
        if (etagCache) {
          const etag = response.headers.get("etag")?.trim();
          etagCache.delete(repoKey);
          if (etag) {
            if (etagCache.size >= MAX_AUTOMATION_ETAG_ENTRIES) {
              const oldest = etagCache.keys().next().value;
              if (oldest !== undefined) etagCache.delete(oldest);
            }
            etagCache.set(repoKey, {
              etag,
              tokenFingerprint,
              perPage,
              items: pageItems,
              maxIssueNumber: firstPageMaxIssueNumber,
            });
          }
        }
      }
    }

    if (page === 1) {
      options?.onFirstPage?.({ maxIssueNumber: firstPageMaxIssueNumber });
    }
    if (pageItems.length === 0) {
      break;
    }
    allItems.push(...pageItems);
    if (!shouldFetchNextIssuePage(pageItems, sinceNumber, perPage)) {
      break;
    }
  }

  return allItems;
}

export function shouldFetchNextIssuePage(
  pageItems: GitHubAutomationIssueItem[],
  sinceNumber: number,
  perPage: number,
): boolean {
  if (pageItems.length === 0) {
    return false;
  }
  const minNumber = Math.min(...pageItems.map((item) => item.number));
  return minNumber > sinceNumber && pageItems.length >= perPage;
}

export async function fetchRepositoryMaxIssueNumber(
  accessToken: string,
  owner: string,
  repo: string,
  options?: { signal?: AbortSignal },
): Promise<number> {
  const url = new URL(
    `${GITHUB_API_BASE_URL}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
  );
  url.searchParams.set("state", "all");
  url.searchParams.set("sort", "created");
  url.searchParams.set("direction", "desc");
  url.searchParams.set("per_page", "1");

  const response = await githubFetch(url, {
    headers: githubApiHeaders(accessToken),
    signal: options?.signal,
  });
  const payload = await readGitHubJson<GitHubIssueApiItem[]>(response);
  const first = payload[0];
  if (!first || typeof first.number !== "number") {
    return 0;
  }
  return first.number;
}

export function matchesGitHubAutomationEvent(
  item: GitHubAutomationIssueItem,
  event: GitHubAutomationEvent,
): boolean {
  if (event === "pull_request_created") {
    return item.isPullRequest;
  }
  return !item.isPullRequest;
}

export function filterNewGitHubAutomationEvents(
  items: GitHubAutomationIssueItem[],
  event: GitHubAutomationEvent,
  lastSeenNumber: number,
): GitHubAutomationIssueItem[] {
  return items
    .filter((item) => item.number > lastSeenNumber && matchesGitHubAutomationEvent(item, event))
    .sort((left, right) => left.number - right.number);
}

export function githubAutomationRepoKey(owner: string, repo: string): string {
  return `${owner}/${repo}`;
}
