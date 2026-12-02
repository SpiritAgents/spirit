import assert from "node:assert/strict";
import { test } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { generateWorktreeNamesFromTask } from "./generate-worktree-names.js";

test("generateWorktreeNamesFromTask sends no tools and disables provider tools", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({
                branchName: "spirit/fix-worktree-naming",
                worktreeName: "spirit-fix-worktree-naming",
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });

  try {
    const names = await generateWorktreeNamesFromTask({
      transport: {
        transportKind: "openai-compatible",
        apiKey: "test-key",
        model: "demo-model",
        baseUrl: "https://provider.test/v1",
        providerTools: [
          {
            label: "Web Search",
            body: { enable_search: true },
            tools: [
              {
                type: "function",
                function: {
                  name: "web_search",
                  description: "Search the web.",
                  parameters: { type: "object", properties: { query: { type: "string" } } },
                },
              },
            ],
            execute: { path: "/search" },
          },
        ],
      },
      task: "Fix worktree naming",
      baseBranch: "main",
      repoRoot: "/tmp/repo",
      workspaceRoot: "/tmp/repo",
      dreamContextText: "- Dream: worktree naming cleanup",
    });

    assert.equal(names.branchName, "spirit/fix-worktree-naming");
    assert.equal(names.worktreeName, "spirit-fix-worktree-naming");
    assert.ok(capturedBody);
    assert.equal(capturedBody.tools, undefined);
    assert.equal(capturedBody.enable_search, undefined);
    const messages = capturedBody.messages as Array<{ role: string; content: string }>;
    const systemMessage = messages.find((m) => m.role === "system")?.content ?? "";
    assert.match(systemMessage, /Dream: worktree naming cleanup/);
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});
