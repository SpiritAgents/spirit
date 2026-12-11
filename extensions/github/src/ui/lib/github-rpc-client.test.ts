import assert from "node:assert/strict";
import { test } from "vitest";

import { createGitHubService } from "../../service.js";
import { createGitHubRpcClient, GITHUB_SERVICE_RPC_METHODS } from "./github-rpc-client.js";

test("RPC client exposes the exact method set of GitHubService", () => {
  const service = createGitHubService({
    token: async () => undefined,
    status: async () => ({ connected: false }),
    clear: async () => {},
  });
  const client = createGitHubRpcClient({
    request: async () => undefined,
  });

  assert.deepEqual(Object.keys(client).sort(), Object.keys(service).sort());
  assert.deepEqual(Object.keys(GITHUB_SERVICE_RPC_METHODS).sort(), Object.keys(service).sort());
});

test("RPC client forwards zero-argument and parameterized calls through page.request", async () => {
  const calls: Array<{ method: string; hasParams: boolean; params?: unknown }> = [];
  const client = createGitHubRpcClient({
    request: async (method, ...rest) => {
      calls.push({
        method,
        hasParams: rest.length > 0,
        ...(rest.length > 0 ? { params: rest[0] } : {}),
      });
      if (method === "getGitHubAuthStatus") {
        return { connected: true, login: "fixture-account" };
      }
      return { ok: true };
    },
  });

  const authStatus = await client.getGitHubAuthStatus();
  assert.deepEqual(authStatus, { connected: true, login: "fixture-account" });

  await client.getGitHubPullRequestForCurrentBranch();
  await client.getGitHubPullRequestDetail({ owner: "example", repo: "project", number: 42 });

  assert.deepEqual(calls, [
    { method: "getGitHubAuthStatus", hasParams: false },
    { method: "getGitHubPullRequestForCurrentBranch", hasParams: false },
    {
      method: "getGitHubPullRequestDetail",
      hasParams: true,
      params: { owner: "example", repo: "project", number: 42 },
    },
  ]);
});
