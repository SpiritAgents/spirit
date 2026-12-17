import assert from "node:assert/strict";
import { test } from "vitest";

import { emptyHookRunResult } from "../hooks/types.js";
import { llmMessageTextContent } from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import {
  createScriptedHookRunner,
  createScriptedRuntimeOptions,
  finalResponse,
} from "../test-support/scripted-runtime-harness.js";

test("a denied prompt returns the hook response and saves its follow-up as context", async () => {
  const options = createScriptedRuntimeOptions({});
  options.hookRunner = createScriptedHookRunner({
    runSubmitPrompt: async () => ({
      ...emptyHookRunResult(),
      denied: true,
      userMessage: "blocked prompt",
      followupMessage: "try later",
    }),
  });
  const runtime = new AgentRuntime(options);
  const result = await runtime.submitUserTurn("hello");
  assert.equal(result.kind, "completed");
  assert.equal(result.assistantText, "blocked prompt");
  assert.deepEqual(
    runtime.history().map(({ role, content }) => [role, llmMessageTextContent(content)]),
    [
      ["system", "try later"],
      ["assistant", "blocked prompt"],
    ],
  );
});

test("audio and PDF attachments stay typed on the user message", async () => {
  const runtime = new AgentRuntime(
    createScriptedRuntimeOptions({
      startToolAgentRound: async (_config, state) => finalResponse(state, "done"),
    }),
  );
  await runtime.submitUserTurn(
    "review",
    [],
    [
      { kind: "audio", path: "voice.mp3", attachedAtUnixMs: 1 },
      { kind: "document", path: "paper.pdf", attachedAtUnixMs: 1 },
    ],
  );
  const [message] = runtime.history();
  assert.equal(message?.role, "user");
  assert.match(llmMessageTextContent(message.content), /review$/);
  assert.deepEqual(message.content.slice(1), [
    { type: "audio", path: "voice.mp3" },
    { type: "document", path: "paper.pdf" },
  ]);
});
