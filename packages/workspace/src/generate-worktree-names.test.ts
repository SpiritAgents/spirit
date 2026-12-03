import assert from "node:assert/strict";
import { test } from "vitest";

import type { ProviderChatCapability, ProviderTurnRequest } from "@spiritagent/provider";
import { generateWorktreeNamesFromTask } from "./generate-worktree-names.js";

test("generateWorktreeNamesFromTask runs utility turn with no tools and includes dream context", async () => {
  let capturedRequest: ProviderTurnRequest | undefined;
  const fakeChat: ProviderChatCapability = {
    async *streamTurn(request) {
      capturedRequest = request;
      const body = JSON.stringify({
        branchName: "spirit/fix-worktree-naming",
        worktreeName: "spirit-fix-worktree-naming",
      });
      yield { type: "text-delta", delta: body };
      yield {
        type: "finish",
        result: {
          assistant: {
            role: "assistant",
            content: [{ type: "text", text: body }],
          },
          usage: { inputTokens: 10, outputTokens: 15 },
          finishReason: "stop",
        },
      };
    },
  };

  const names = await generateWorktreeNamesFromTask({
    chat: fakeChat,
    model: "demo-model",
    providerDisplayName: "Demo Provider",
    task: "Fix worktree naming",
    baseBranch: "main",
    repoRoot: "/tmp/repo",
    workspaceRoot: "/tmp/repo",
    dreamContextText: "- Dream: worktree naming cleanup",
  });

  assert.equal(names.branchName, "spirit/fix-worktree-naming");
  assert.equal(names.worktreeName, "spirit-fix-worktree-naming");
  assert.ok(capturedRequest);
  assert.equal(capturedRequest.purpose, "utility");
  assert.deepEqual(capturedRequest.tools, []);
  const systemText = capturedRequest.system.join("\n");
  assert.match(systemText, /Dream: worktree naming cleanup/);
});
