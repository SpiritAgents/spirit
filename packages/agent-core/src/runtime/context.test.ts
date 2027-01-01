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
  options.persistUserMedia = async () => assert.fail("Denied prompts must not snapshot media");
  options.hookRunner = createScriptedHookRunner({
    runSubmitPrompt: async () => ({
      ...emptyHookRunResult(),
      denied: true,
      userMessage: "blocked prompt",
      followupMessage: "try later",
      additionalContexts: ["Hook context"],
    }),
  });
  const runtime = new AgentRuntime(options);
  const result = await runtime.submitUserTurn("hello", ["draft.png"]);
  assert.equal(result.kind, "completed");
  assert.equal(result.assistantText, "blocked prompt");
  assert.deepEqual(
    runtime.history().map(({ role, content }) => [role, llmMessageTextContent(content)]),
    [
      ["system", "Hook context"],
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

test("a failed media snapshot leaves history intact and the pending draft available for retry", async () => {
  const options = createScriptedRuntimeOptions({
    startToolAgentRound: async (_config, state) => finalResponse(state, "done"),
  });
  options.hookRunner = createScriptedHookRunner({
    runSubmitPrompt: async ({ prompt }) => ({
      ...emptyHookRunResult(),
      additionalContexts: [`Hook for ${prompt}`],
    }),
  });
  options.persistUserMedia = async (path) => {
    if (path === "missing.pdf") throw new Error("Snapshot failed");
    return `saved/${path}`;
  };
  const runtime = new AgentRuntime(options);
  runtime.recordContextMessage("system", "Prior context");
  runtime.addPendingImage("photo.png");
  await runtime.attachMcpResource("workspace", "notes://draft");
  runtime.setMcpAppModelContext({ appId: "editor", server: "workspace", text: "Selected item" });
  await assert.rejects(
    runtime.submitUserTurn(
      "failed",
      [],
      [
        {
          kind: "text",
          path: "notes.txt",
          attachedAtUnixMs: 1,
          content: "Private",
          totalBytes: 7,
          truncated: false,
        },
        { kind: "document", path: "missing.pdf", attachedAtUnixMs: 1 },
      ],
    ),
    /Snapshot failed/,
  );
  assert.deepEqual(
    runtime.history().map((m) => llmMessageTextContent(m.content)),
    ["Prior context"],
  );
  assert.equal(runtime.pendingUserTurn(), undefined);
  assert.deepEqual(runtime.pendingImagePaths(), ["photo.png"]);
  assert.deepEqual(
    runtime.pendingMcpResources().map((r) => r.uri),
    ["notes://draft"],
  );

  await runtime.submitUserTurn("retry");
  const history = runtime.history();
  assert.deepEqual(
    history.map((m) => m.role),
    ["system", "system", "system", "user", "assistant"],
  );
  assert.match(llmMessageTextContent(history[1]!.content), /resource body/);
  assert.equal(llmMessageTextContent(history[2]!.content), "Hook for retry");
  assert.match(llmMessageTextContent(history[3]!.content), /Selected item/);
  assert.deepEqual(history[3]!.content.slice(1), [
    { type: "image", path: "saved/photo.png", originalPath: "photo.png" },
  ]);
  assert.deepEqual(runtime.pendingImagePaths(), []);
  assert.deepEqual(runtime.pendingMcpResources(), []);
});

test("an MCP prompt with an unreadable attachment does not reach a later unrelated turn", async () => {
  const options = createScriptedRuntimeOptions({
    startToolAgentRound: async (_config, state) => finalResponse(state, "done"),
  });
  options.persistUserMedia = async () => {
    throw new Error("Unreadable attachment");
  };
  const runtime = new AgentRuntime(options);
  runtime.addPendingImage("missing.png");
  await assert.rejects(
    runtime.applyMcpPrompt("workspace", "example", undefined, "Review"),
    /Unreadable attachment/,
  );
  runtime.clearPendingImages();
  await runtime.submitUserTurn("Unrelated");
  assert.deepEqual(
    runtime.history().map((m) => m.role),
    ["user", "assistant"],
  );
  assert.match(llmMessageTextContent(runtime.history()[0]!.content), /Unrelated$/);
});
