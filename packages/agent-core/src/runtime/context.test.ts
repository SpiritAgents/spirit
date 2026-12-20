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

test("a denied subagent start rejects delegation with the parent hook context", async () => {
  const options = createScriptedRuntimeOptions({});
  const parent = {
    sessionId: "parent",
    conversationPath: "/sessions/parent",
    workspaceRoot: "/repo",
    model: "model",
  };
  const task = { subagentSessionId: "child", subagentType: "explore", task: "Check fixtures" };
  options.hookSessionContext = parent;
  options.hookRunner = createScriptedHookRunner({
    runSubagentStart: async (input) => {
      assert.deepEqual(input, { ...parent, ...task });
      return { ...emptyHookRunResult(), denied: true, userMessage: "Delegation blocked" };
    },
  });
  const runtime = new AgentRuntime(options);
  await assert.rejects(runtime.runSubagentStartHook(task), {
    name: "HookDeniedError",
    hookEventName: "subagentStart",
    message: "Delegation blocked",
  });
});

test("subagent hooks receive the child workspace and result while only explicit context reaches the parent", async () => {
  const options = createScriptedRuntimeOptions({});
  const parent = {
    sessionId: "parent",
    conversationPath: "/sessions/parent",
    workspaceRoot: "/repo",
    model: "model",
  };
  const task = {
    subagentSessionId: "child",
    subagentType: "generalPurpose",
    task: "Update fixtures",
    workspaceRoot: "/worktree",
  };
  const result = { status: "completed" as const, summary: "Updated", modifiedFiles: ["fixture"] };
  options.hookSessionContext = parent;
  options.hookRunner = createScriptedHookRunner({
    runSubagentStart: async (input) => {
      assert.deepEqual(input, { ...parent, ...task });
      return { ...emptyHookRunResult(), additionalContexts: ["Started"] };
    },
    runSubagentEnd: async (input) => {
      assert.deepEqual(input, { ...parent, ...task, ...result });
      return {
        ...emptyHookRunResult(),
        additionalContexts: ["Finished"],
        followupMessage: "Start another turn",
      };
    },
  });
  const runtime = new AgentRuntime(options);
  await runtime.runSubagentStartHook(task);
  await runtime.runSubagentEndHook({ ...task, ...result });
  assert.deepEqual(
    runtime.history().map(({ role, content }) => [role, llmMessageTextContent(content)]),
    [
      ["system", "Started"],
      ["system", "Finished"],
    ],
  );
});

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
