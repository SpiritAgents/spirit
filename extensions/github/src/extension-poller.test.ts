import assert from "node:assert/strict";
import { test } from "vitest";

import { type GitHubAutomationIssuesEtagEntry } from "./automation-events.js";
import { withGitHubRequest } from "./github-fetch.js";
import { pollGitHubAutomationTriggerProvider } from "./extension-poller.js";

test("GitHub adapter baselines new triggers and maps ordered provider events in one fetch", async () => {
  let calls = 0;
  await withGitHubRequest(
    {
      fetch: async (input) => {
        calls += 1;
        const url = new URL(input instanceof URL ? input : String(input));
        assert.equal(url.searchParams.get("per_page"), "100");
        return Response.json([
          { number: 2, html_url: "https://example/2", pull_request: {}, created_at: "2026-01-01" },
        ]);
      },
    },
    async () => {
      const output = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "baseline",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
          },
          {
            automationId: "initialized",
            config: { owner: "spirit", repo: "demo", event: "pull_request_created" },
            state: { lastSeenNumber: 1 },
          },
        ],
        signal: new AbortController().signal,
        clearAuthorization: async () => {},
        loadAccessToken: async () => "test-token",
      });
      assert.equal(calls, 1);
      assert.deepEqual(output.results[0], {
        automationId: "baseline",
        checkpoint: { lastSeenNumber: 2 },
      });
      assert.equal(output.results[1]?.automationId, "initialized");
      assert.equal(output.results[1]?.events?.[0]?.id, "https://example/2");
      assert.deepEqual(output.results[1]?.events?.[0]?.checkpoint, { lastSeenNumber: 2 });
    },
  );
});

test("GitHub adapter reports missing authorization for baseline and initialized triggers", async () => {
  const output = await pollGitHubAutomationTriggerProvider({
    triggers: [
      {
        automationId: "baseline",
        config: { owner: "spirit", repo: "demo", event: "issue_created" },
      },
      {
        automationId: "initialized",
        config: { owner: "spirit", repo: "demo", event: "issue_created" },
        state: { lastSeenNumber: 10 },
      },
    ],
    signal: new AbortController().signal,
    clearAuthorization: async () => {},
    loadAccessToken: async () => undefined,
  });

  assert.deepEqual(
    output.results.map((entry) => entry.automationId),
    ["baseline", "initialized"],
  );
  for (const result of output.results) {
    assert.ok(result.error);
    assert.equal(result.events, undefined);
  }
});

test("repository polling shares one fetch and gives each event its own checkpoint", async () => {
  let calls = 0;
  await withGitHubRequest(
    {
      fetch: async () => {
        calls += 1;
        return Response.json([
          { number: 9, html_url: "https://example.test/events/9" },
          { number: 8, html_url: "https://example.test/events/8", pull_request: {} },
          { number: 7, html_url: "https://example.test/events/7" },
          { number: 6, html_url: "https://example.test/events/6" },
        ]);
      },
    },
    async () => {
      const output = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "issues",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 6 },
          },
          {
            automationId: "pulls",
            config: { owner: "spirit", repo: "demo", event: "pull_request_created" },
            state: { lastSeenNumber: 7 },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => "test-token",
        clearAuthorization: async () => assert.fail("unexpected authorization clear"),
      });
      assert.equal(calls, 1);
      assert.deepEqual(
        output.results[0].events?.map((x) => x.checkpoint),
        [{ lastSeenNumber: 7 }, { lastSeenNumber: 9 }],
      );
      assert.deepEqual(
        output.results[1].events?.map((x) => x.checkpoint),
        [{ lastSeenNumber: 8 }],
      );
    },
  );
});

test("overlapping API pages cannot publish the same provider event twice", async () => {
  await withGitHubRequest(
    {
      fetch: async () =>
        Response.json([
          { number: 8, html_url: "https://example.test/events/8" },
          { number: 8, html_url: "https://example.test/events/8" },
        ]),
    },
    async () => {
      const output = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "issues",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 7 },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => "test-token",
        clearAuthorization: async () => {},
      });
      assert.deepEqual(
        output.results[0].events?.map((x) => x.id),
        ["https://example.test/events/8"],
      );
    },
  );
});

test("a successful page-1 baseline is reported once when a subsequent page fetch fails", async () => {
  await withGitHubRequest(
    {
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get("page") === "1") {
          return Response.json(
            Array.from({ length: 100 }, (_, index) => ({
              number: 200 - index,
              html_url: `https://example.test/events/${200 - index}`,
            })),
          );
        }
        return Response.json({ message: "Offline transport failure" }, { status: 500 });
      },
    },
    async () => {
      const output = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "fresh",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
          },
          {
            automationId: "initialized",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 7 },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => "test-token",
        clearAuthorization: async () => {},
      });
      assert.deepEqual(
        output.results.map((x) => x.automationId),
        ["fresh", "initialized"],
      );
      assert.deepEqual(output.results[0], {
        automationId: "fresh",
        checkpoint: { lastSeenNumber: 200 },
      });
      assert.match(output.results[1].error ?? "", /Offline transport failure/);
    },
  );
});

test("polling clears only rejected credentials and propagates cancellation", async () => {
  for (const status of [401, 403]) {
    let clears = 0;
    await withGitHubRequest(
      { fetch: async () => Response.json({ message: "Denied" }, { status }) },
      async () => {
        const output = await pollGitHubAutomationTriggerProvider({
          triggers: [
            {
              automationId: "issues",
              config: { owner: "spirit", repo: "demo", event: "issue_created" },
              state: { lastSeenNumber: 7 },
            },
          ],
          signal: new AbortController().signal,
          loadAccessToken: async () => "test-token",
          clearAuthorization: async () => {
            clears += 1;
          },
        });
        assert.equal(output.results.length, 1);
        assert.ok(output.results[0].error);
        assert.equal(clears, status === 401 ? 1 : 0);
      },
    );
  }
  const controller = new AbortController();
  await withGitHubRequest(
    {
      fetch: async () => {
        controller.abort();
        throw new DOMException("Aborted", "AbortError");
      },
    },
    async () => {
      await assert.rejects(
        pollGitHubAutomationTriggerProvider({
          triggers: [
            {
              automationId: "issues",
              config: { owner: "spirit", repo: "demo", event: "issue_created" },
              state: { lastSeenNumber: 7 },
            },
          ],
          signal: controller.signal,
          loadAccessToken: async () => "test-token",
          clearAuthorization: async () =>
            assert.fail("cancelled poll must not clear authorization"),
        }),
        /abort/i,
      );
    },
  );
});

test("polling reports invalid checkpoint numbers without reaching transport", async () => {
  let calls = 0;
  await withGitHubRequest(
    {
      fetch: async () => {
        calls += 1;
        throw new Error("Unexpected transport");
      },
    },
    async () => {
      for (const lastSeenNumber of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const output = await pollGitHubAutomationTriggerProvider({
          triggers: [
            {
              automationId: "issues",
              config: { owner: "spirit", repo: "demo", event: "issue_created" },
              state: { lastSeenNumber },
            },
          ],
          signal: new AbortController().signal,
          loadAccessToken: async () => "test-token",
          clearAuthorization: async () => {},
        });
        assert.deepEqual(output.results, [
          { automationId: "issues", error: "Invalid GitHub Automation trigger checkpoint." },
        ]);
      }
      assert.equal(calls, 0);
    },
  );
});

test("invalid targets are isolated from healthy GitHub automations", async () => {
  let calls = 0;
  await withGitHubRequest(
    {
      fetch: async () => {
        calls += 1;
        return Response.json([{ number: 8, html_url: "https://example.test/events/8" }]);
      },
    },
    async () => {
      const output = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "bad-config",
            config: { owner: 12, repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 7 },
          },
          {
            automationId: "bad-checkpoint",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: -1 },
          },
          {
            automationId: "healthy",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 7 },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => "test-token",
        clearAuthorization: async () => {},
      });
      const results = new Map(output.results.map((x) => [x.automationId, x]));
      assert.equal(output.results.length, 3);
      assert.match(results.get("bad-config")?.error ?? "", /config/);
      assert.match(results.get("bad-checkpoint")?.error ?? "", /checkpoint/);
      assert.deepEqual(
        results.get("healthy")?.events?.map((x) => x.checkpoint),
        [{ lastSeenNumber: 8 }],
      );
      assert.equal(calls, 1);
    },
  );
});

test("poller runs repository checks concurrently with bounded concurrency and deterministic order", async () => {
  let active = 0;
  let peak = 0;
  await withGitHubRequest(
    {
      fetch: async (input) => {
        active += 1;
        peak = Math.max(peak, active);
        const url = new URL(String(input));
        const match = url.pathname.match(/\/repo-(\d+)\//);
        const index = Number(match?.[1] ?? 0);
        await new Promise((resolve) => setTimeout(resolve, 15 - (index % 3) * 4));
        active -= 1;
        return Response.json([
          { number: 10 + index, html_url: `https://example.test/repo-${index}/${10 + index}` },
        ]);
      },
    },
    async () => {
      const triggers = Array.from({ length: 8 }, (_, index) => ({
        automationId: `auto-${index}`,
        config: { owner: "spirit", repo: `repo-${index}`, event: "issue_created" },
        state: { lastSeenNumber: 9 },
      }));
      const output = await pollGitHubAutomationTriggerProvider({
        triggers,
        signal: new AbortController().signal,
        loadAccessToken: async () => "test-token",
        clearAuthorization: async () => {},
        maxConcurrency: 3,
      });
      assert.equal(peak, 3);
      assert.deepEqual(
        output.results.map((entry) => entry.automationId),
        triggers.map((entry) => entry.automationId),
      );
    },
  );
});

test("poller sends If-None-Match ETags, reuses cached page-1 items on 304, and isolates tokens", async () => {
  const etagCache = new Map<string, GitHubAutomationIssuesEtagEntry>();
  const sentHeaders: Array<string | null> = [];
  let token = "token-user-a";
  await withGitHubRequest(
    {
      fetch: async (_input, init) => {
        const ifNoneMatch = new Headers(init?.headers).get("If-None-Match");
        sentHeaders.push(ifNoneMatch);
        if (ifNoneMatch === '"etag-v1"') {
          return new Response(null, { status: 304, headers: { ETag: '"etag-v1"' } });
        }
        return new Response(
          JSON.stringify([
            { number: 10, html_url: "https://example.test/issues/10" },
            { number: 9, html_url: "https://example.test/issues/9" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json", ETag: '"etag-v1"' } },
        );
      },
    },
    async () => {
      const tick1 = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "auto-a",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 10 },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => token,
        clearAuthorization: async () => {},
        etagCache,
      });
      assert.deepEqual(tick1.results, [
        { automationId: "auto-a", checkpoint: { lastSeenNumber: 10 } },
      ]);

      // Second tick receives 304 and still serves a newly added trigger with an earlier checkpoint + a baseline trigger.
      const tick2 = await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "auto-a",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 10 },
          },
          {
            automationId: "auto-b",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 8 },
          },
          {
            automationId: "auto-baseline",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => token,
        clearAuthorization: async () => {},
        etagCache,
      });
      const byId = new Map(tick2.results.map((r) => [r.automationId, r]));
      assert.deepEqual(byId.get("auto-a"), {
        automationId: "auto-a",
        checkpoint: { lastSeenNumber: 10 },
      });
      assert.deepEqual(
        byId.get("auto-b")?.events?.map((e) => e.checkpoint.lastSeenNumber),
        [9, 10],
      );
      assert.deepEqual(byId.get("auto-baseline"), {
        automationId: "auto-baseline",
        checkpoint: { lastSeenNumber: 10 },
      });

      // Switching token must not send the previous account's ETag.
      token = "token-user-b";
      await pollGitHubAutomationTriggerProvider({
        triggers: [
          {
            automationId: "auto-a",
            config: { owner: "spirit", repo: "demo", event: "issue_created" },
            state: { lastSeenNumber: 10 },
          },
        ],
        signal: new AbortController().signal,
        loadAccessToken: async () => token,
        clearAuthorization: async () => {},
        etagCache,
      });
      assert.deepEqual(sentHeaders, [null, '"etag-v1"', null]);
    },
  );
});
