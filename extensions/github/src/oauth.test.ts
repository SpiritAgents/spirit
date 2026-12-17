import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import { withGitHubRequest } from "./github-fetch.js";
import { fetchGitHubUserLogin, GitHubOAuthError } from "./oauth.js";

afterEach(() => {
  vi.useRealTimers();
});

test("account lookup retries a transient failure with the same bearer credential", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ login: "fixture-account" }));
  const login = withGitHubRequest({ fetch }, () => fetchGitHubUserLogin("fixture-token"));
  await vi.runAllTimersAsync();
  assert.equal(await login, "fixture-account");
  for (const [, init] of fetch.mock.calls) {
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-token");
  }
});

test("account lookup propagates a rejected credential without retrying", async () => {
  const fetch = vi.fn(async () => Response.json({}, { status: 401 }));
  await assert.rejects(
    withGitHubRequest({ fetch }, () => fetchGitHubUserLogin("fixture-token")),
    (error: unknown) => error instanceof GitHubOAuthError && error.status === 401,
  );
  assert.equal(fetch.mock.calls.length, 1);
});
