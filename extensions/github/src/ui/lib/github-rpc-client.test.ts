import assert from "node:assert/strict";
import { test } from "vitest";

import { createGitHubRpcClient } from "./github-rpc-client.js";

test("RPC client forwards zero-argument and parameterized calls through page.request", async () => {
  const calls: unknown[][] = [];
  const client = createGitHubRpcClient({
    request: async (...args) => {
      calls.push(args);
    },
  });
  await client.getGitHubPullRequestForCurrentBranch();
  await client.getGitHubPullRequestDetail({ owner: "example", repo: "project", number: 42 });

  assert.deepEqual(calls, [
    ["getGitHubPullRequestForCurrentBranch"],
    ["getGitHubPullRequestDetail", { owner: "example", repo: "project", number: 42 }],
  ]);
});
