import assert from "node:assert/strict";
import { test } from "vitest";

import { createGitHubHttpCache } from "./github-cache.js";
import { githubApiHeaders, githubFetch, githubHasNextPage, readGitHubJson } from "./github-api.js";
import { withGitHubRequest } from "./github-fetch.js";
import { GITHUB_API_BASE_URL } from "./oauth-config.js";
import { getPullRequestDetail } from "./pull-request.js";

test("GET cache serves fresh TTL hits, revalidates via If-None-Match 304, and preserves Link headers", async () => {
  let now = 1_800_000_000_000;
  const cache = createGitHubHttpCache({ now: () => now });
  const receivedIfNoneMatch: Array<string | null> = [];
  let networkCalls = 0;

  const url = `${GITHUB_API_BASE_URL}/repos/example/project/pulls/42/commits?per_page=100&page=1`;
  await withGitHubRequest(
    {
      cache,
      fetch: async (_input, init) => {
        networkCalls += 1;
        const ifNoneMatch = new Headers(init?.headers).get("If-None-Match");
        receivedIfNoneMatch.push(ifNoneMatch);
        if (ifNoneMatch === '"etag-commits-1"') {
          return new Response(null, { status: 304, headers: { ETag: '"etag-commits-1"' } });
        }
        return new Response(JSON.stringify([{ sha: "abc" }]), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"etag-commits-1"',
            Link: `<${url}&page=2>; rel="next"`,
          },
        });
      },
    },
    async () => {
      const first = await githubFetch(url, { headers: githubApiHeaders("token-a") });
      assert.equal(githubHasNextPage(first), true);
      assert.deepEqual(await readGitHubJson(first), [{ sha: "abc" }]);
      assert.equal(networkCalls, 1);

      // Within 10s TTL: zero network calls.
      now += 5_000;
      const second = await githubFetch(url, { headers: githubApiHeaders("token-a") });
      assert.equal(githubHasNextPage(second), true);
      assert.deepEqual(await readGitHubJson(second), [{ sha: "abc" }]);
      assert.equal(networkCalls, 1);

      // After TTL expiry: sends If-None-Match and handles 304 while preserving body + Link.
      now += 15_000;
      const third = await githubFetch(url, { headers: githubApiHeaders("token-a") });
      assert.equal(githubHasNextPage(third), true);
      assert.deepEqual(await readGitHubJson(third), [{ sha: "abc" }]);
      assert.equal(networkCalls, 2);
      assert.deepEqual(receivedIfNoneMatch, [null, '"etag-commits-1"']);
    },
  );
});

test("repo mutation invalidates cached entries and prevents in-flight stale GET from repopulating cache", async () => {
  const now = 1_800_000_000_000;
  const cache = createGitHubHttpCache({ now: () => now });
  let resolveFirst!: (response: Response) => void;
  let calls = 0;
  const url = `${GITHUB_API_BASE_URL}/repos/example/project/pulls/42`;

  await withGitHubRequest(
    {
      cache,
      fetch: async () => {
        calls += 1;
        if (calls === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Response.json({ state: "closed", merged: true });
      },
    },
    async () => {
      const firstPromise = githubFetch(url, { headers: githubApiHeaders("token-a") });
      cache.invalidateRepo("example", "project");
      resolveFirst(Response.json({ state: "open", merged: false }));
      const first = await firstPromise;
      assert.deepEqual(await readGitHubJson(first), { state: "open", merged: false });

      // Must NOT serve the pre-invalidation response from cache.
      const second = await githubFetch(url, { headers: githubApiHeaders("token-a") });
      assert.deepEqual(await readGitHubJson(second), { state: "closed", merged: true });
      assert.equal(calls, 2);
    },
  );
});

test("coalesced concurrent GETs share one fetch and isolate per-caller AbortSignal across separate request contexts", async () => {
  const cache = createGitHubHttpCache();
  let calls = 0;
  let resolveFetch!: (response: Response) => void;
  const url = `${GITHUB_API_BASE_URL}/repos/example/project/pulls/42`;

  const mockFetch: typeof fetch = async (_input, init) => {
    calls += 1;
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      resolveFetch = resolve;
    });
  };

  const ctrlA = new AbortController();
  const ctrlB = new AbortController();
  const reqA = withGitHubRequest({ cache, fetch: mockFetch, signal: ctrlA.signal }, () =>
    githubFetch(url, { headers: githubApiHeaders("token-a") }),
  );
  const reqB = withGitHubRequest({ cache, fetch: mockFetch, signal: ctrlB.signal }, () =>
    githubFetch(url, { headers: githubApiHeaders("token-a") }),
  );
  assert.equal(calls, 1);

  // Aborting Caller A's AsyncLocalStorage request signal must NOT abort Caller B's shared fetch.
  ctrlA.abort(new Error("caller-a-aborted"));
  await assert.rejects(reqA, /caller-a-aborted/);

  resolveFetch(Response.json({ number: 42 }));
  const resB = await reqB;
  assert.deepEqual(await readGitHubJson(resB), { number: 42 });
  assert.equal(calls, 1);
});

test("invalidateRepo evicts in-flight GETs case-insensitively without over-matching sibling repo names", async () => {
  const cache = createGitHubHttpCache();
  let repoCalls = 0;
  let siblingCalls = 0;
  let resolveRepoFirst!: (response: Response) => void;
  let resolveSibling!: (response: Response) => void;

  const targetUrl = `${GITHUB_API_BASE_URL}/repos/Example/Project/pulls/42`;
  const siblingUrl = `${GITHUB_API_BASE_URL}/repos/Example/Project-Other/pulls/42`;

  await withGitHubRequest(
    {
      cache,
      fetch: async (input) => {
        const u = String(input);
        if (u === targetUrl) {
          repoCalls += 1;
          if (repoCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveRepoFirst = resolve;
            });
          }
          return Response.json({ draft: false });
        }
        siblingCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveSibling = resolve;
        });
      },
    },
    async () => {
      const preMutation = githubFetch(targetUrl, { headers: githubApiHeaders("token-a") });
      const siblingFirst = githubFetch(siblingUrl, { headers: githubApiHeaders("token-a") });

      // Invalidate with lowercase owner/repo: must evict Example/Project in-flight, keep Project-Other.
      cache.invalidateRepo("example", "project");

      const postMutation = githubFetch(targetUrl, { headers: githubApiHeaders("token-a") });
      const siblingSecond = githubFetch(siblingUrl, { headers: githubApiHeaders("token-a") });

      resolveRepoFirst(Response.json({ draft: true }));
      resolveSibling(Response.json({ sibling: true }));

      assert.deepEqual(await readGitHubJson(await preMutation), { draft: true });
      assert.deepEqual(await readGitHubJson(await postMutation), { draft: false });
      assert.deepEqual(await readGitHubJson(await siblingFirst), { sibling: true });
      assert.deepEqual(await readGitHubJson(await siblingSecond), { sibling: true });
      assert.equal(repoCalls, 2);
      assert.equal(siblingCalls, 1);
    },
  );
});

test("getPullRequestDetail skips /repos when GraphQL succeeds and lazily caches /repos on fallback", async () => {
  const now = 1_800_000_000_000;
  const cache = createGitHubHttpCache({ now: () => now });
  let repoCalls = 0;
  let failGraphQl = false;

  await withGitHubRequest(
    {
      cache,
      fetch: async (input) => {
        const url = String(input);
        if (url.endsWith("/graphql")) {
          if (failGraphQl) {
            return Response.json({ errors: [{ message: "GraphQL unavailable" }] }, { status: 500 });
          }
          return Response.json({
            data: { repository: { pullRequest: { viewerMergeHeadlineText: "Merge PR" } } },
          });
        }
        if (url.endsWith("/repos/example/project")) {
          repoCalls += 1;
          return Response.json({ permissions: { push: true } });
        }
        return Response.json({
          number: 42,
          title: "Test PR",
          state: "open",
          html_url: "https://github.com/example/project/pull/42",
          user: { login: "tester" },
          head: { ref: "feat", sha: "sha1" },
          base: { ref: "main" },
        });
      },
    },
    async () => {
      const okDetail = await getPullRequestDetail(
        "token-a",
        { owner: "example", repo: "project" },
        42,
      );
      assert.equal(okDetail.viewerCanMerge, true);
      assert.equal(repoCalls, 0);

      // Fallback path when GraphQL fails: fetches /repos once and caches it for subsequent PRs.
      failGraphQl = true;
      const fallback1 = await getPullRequestDetail(
        "token-a",
        { owner: "example", repo: "project" },
        43,
      );
      const fallback2 = await getPullRequestDetail(
        "token-a",
        { owner: "example", repo: "project" },
        44,
      );
      assert.equal(fallback1.viewerCanMerge, true);
      assert.equal(fallback2.viewerCanMerge, true);
      assert.equal(repoCalls, 1);
    },
  );
});

test("GET cache preserves full rate-limit headers on non-ok responses and keys entries by Accept header", async () => {
  const cache = createGitHubHttpCache();
  let calls = 0;
  const url = `${GITHUB_API_BASE_URL}/repos/example/project/pulls/99`;

  await withGitHubRequest(
    {
      cache,
      fetch: async (_input, init) => {
        calls += 1;
        const accept = new Headers(init?.headers).get("accept") ?? "";
        if (accept === "application/vnd.github.v3.diff") {
          return new Response("diff --git a/a b/a\n", {
            status: 200,
            headers: { "Content-Type": "text/plain" },
          });
        }
        if (calls === 1) {
          return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Reset": "1900000000",
              "Retry-After": "60",
            },
          });
        }
        return Response.json({ number: 99 });
      },
    },
    async () => {
      const rateLimited = await githubFetch(url, { headers: githubApiHeaders("token-a") });
      assert.equal(rateLimited.status, 403);
      assert.equal(rateLimited.headers.get("x-ratelimit-remaining"), "0");
      assert.equal(rateLimited.headers.get("x-ratelimit-reset"), "1900000000");
      assert.equal(rateLimited.headers.get("retry-after"), "60");

      const jsonRes = await githubFetch(url, { headers: githubApiHeaders("token-a") });
      assert.deepEqual(await readGitHubJson(jsonRes), { number: 99 });

      const diffRes = await githubFetch(url, {
        headers: {
          ...githubApiHeaders("token-a"),
          Accept: "application/vnd.github.v3.diff",
        },
      });
      assert.equal(await diffRes.text(), "diff --git a/a b/a\n");
      assert.equal(calls, 3);
    },
  );
});
