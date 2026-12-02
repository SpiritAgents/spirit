import assert from "node:assert/strict";
import { test } from "vitest";

import { mapRuntimeEventToUpdate, createEventMapperState } from "../src/event-mapper.js";
import type { RuntimeEvent, JsonValue, BackgroundTaskRecord } from "@spiritagent/agent-core";

const SESSION_ID = "sess_test123";

test("background tasks keep distinct IDs, bounded output, and terminal metadata", () => {
  const state = createEventMapperState();
  const task: BackgroundTaskRecord = {
    version: 1,
    id: "task_000000000001",
    ownerSessionId: "session",
    runtimeId: "main",
    toolCallId: "call_1",
    kind: "execute",
    input: "command",
    argumentsJson: "{}",
    owner: { id: "host", pid: 1 },
    status: "running",
    background: true,
    outputPath: "/workspace/background-tasks/execute-task_000000000001.log",
    startedAtUnixMs: 0,
    updatedAtUnixMs: 0,
    elapsedMs: 0,
  };
  const second = { ...task, id: "task_000000000002", toolCallId: "call_2" };
  assert.equal(
    map({ kind: "background-task-changed", task }, state)?.update.sessionUpdate,
    "tool_call",
  );
  assert.equal(
    map({ kind: "background-task-changed", task: second }, state)?.update.sessionUpdate,
    "tool_call",
  );
  const output = map({ kind: "background-task-output", task, chunk: "x".repeat(8_000) }, state);
  assert.equal(output?.update.sessionUpdate, "tool_call_update");
  assert.equal(state.outputs.get(task.id)?.length, 4_000);
  assert.equal(state.outputs.has(second.id), false);
  const terminal = map(
    {
      kind: "background-task-notification",
      task: { ...task, status: "failed", exitCode: 2, elapsedMs: 2_500 },
      content: "Failed.",
      restored: true,
    },
    state,
  )?.update;
  assert.ok(terminal && terminal.sessionUpdate === "tool_call_update");
  assert.equal(terminal.toolCallId, task.id);
  assert.equal(terminal.status, "failed");
  assert.equal((terminal.rawOutput as { exit_code: number }).exit_code, 2);
  assert.equal(state.outputs.has(task.id), false);
});

/** Helper: create a fresh mapper state and call mapRuntimeEventToUpdate */
function map(event: RuntimeEvent<JsonValue>, state = createEventMapperState()) {
  return mapRuntimeEventToUpdate(event, SESSION_ID, state);
}

// --- assistant-chunk ---

test("assistant-chunk → agent_message_chunk", () => {
  const event: RuntimeEvent<JsonValue> = { kind: "assistant-chunk", text: "Hello world" };
  const result = map(event);
  assert.ok(result);
  assert.equal(result.sessionId, SESSION_ID);
  const update = (result as any).update;
  assert.equal(update.sessionUpdate, "agent_message_chunk");
  assert.equal(update.content.type, "text");
  assert.equal(update.content.text, "Hello world");
});

// --- streaming-tool-preview ---

test("streaming-tool-preview → tool_call with proper kind and title", () => {
  const event: RuntimeEvent<JsonValue> = {
    kind: "streaming-tool-preview",
    toolCallId: "call_1",
    toolName: "read_file",
    argumentsJson: JSON.stringify({ path: "/home/user/main.ts" }),
  };
  const result = map(event);
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.sessionUpdate, "tool_call");
  assert.equal(update.toolCallId, "call_1");
  assert.equal(update.kind, "read");
  assert.equal(update.status, "pending");
  assert.ok(update.title.includes("main.ts"));
  assert.ok(update.locations);
  assert.equal(update.locations.length, 1);
});

test("streaming-tool-preview: shell → execute kind", () => {
  const event: RuntimeEvent<JsonValue> = {
    kind: "streaming-tool-preview",
    toolCallId: "call_2",
    toolName: "shell",
    argumentsJson: JSON.stringify({ command: "npm test" }),
  };
  const result = map(event);
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.kind, "execute");
});

// --- tool-call-started ---

test("tool-call-started after streaming-tool-preview → tool_call_update in_progress", () => {
  const state = createEventMapperState();
  const preview = map(
    {
      kind: "streaming-tool-preview",
      toolCallId: "exec_1",
      toolName: "execute",
      argumentsJson: JSON.stringify({ code: "await tools.read_file({ path: 'a.ts' })" }),
    },
    state,
  );
  assert.equal((preview as any).update.sessionUpdate, "tool_call");

  const result = map(
    {
      kind: "tool-call-started",
      toolCallId: "exec_1",
      toolName: "execute",
      request: { name: "execute", code: "await tools.read_file({ path: 'a.ts' })" } as JsonValue,
    },
    state,
  );
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.sessionUpdate, "tool_call_update");
  assert.equal(update.toolCallId, "exec_1");
  assert.equal(update.status, "in_progress");
});

test("a reused tool call ID is announced again after an interrupted call", () => {
  const state = createEventMapperState();
  const started: RuntimeEvent<JsonValue> = {
    kind: "tool-call-started",
    toolCallId: "call_0",
    toolName: "execute",
    request: { name: "execute", code: "await tools.ls({})" } as JsonValue,
  };
  const chunk = (text: string): RuntimeEvent<JsonValue> => ({
    kind: "tool-execution-output-chunk",
    toolCallId: "call_0",
    toolName: "execute",
    request: { name: "execute", code: "await tools.ls({})" } as JsonValue,
    chunk: text,
  });
  const preview: RuntimeEvent<JsonValue> = {
    kind: "streaming-tool-preview",
    toolCallId: "call_0",
    toolName: "execute",
    argumentsJson: JSON.stringify({ code: "await tools.ls({})" }),
  };
  assert.equal((map(started, state) as any).update.sessionUpdate, "tool_call");
  assert.equal(
    (map(chunk("interrupted "), state) as any).update.content[0].content.text,
    "interrupted ",
  );
  assert.equal(
    (map(chunk("output"), state) as any).update.content[0].content.text,
    "interrupted output",
    "a live call keeps accumulating its output",
  );

  // The interrupted call never finished; a later turn streams a new call under the same ID.
  assert.equal((map(preview, state) as any).update.sessionUpdate, "tool_call");
  assert.equal((map(started, state) as any).update.sessionUpdate, "tool_call_update");
  assert.equal((map(chunk("second"), state) as any).update.content[0].content.text, "second");
});

test("inner tool-call-started announces tool_call with _meta.parentToolCallId before any update", () => {
  const state = createEventMapperState();
  const events: RuntimeEvent<JsonValue>[] = [
    {
      kind: "streaming-tool-preview",
      toolCallId: "exec_1",
      toolName: "execute",
      argumentsJson: JSON.stringify({ code: "await tools.shell({ command: 'pnpm test' })" }),
    },
    {
      kind: "tool-call-started",
      toolCallId: "exec_1",
      toolName: "execute",
      request: { name: "execute", code: "await tools.shell({ command: 'pnpm test' })" },
    },
    {
      kind: "tool-call-started",
      toolCallId: "exec_1#cm1",
      toolName: "shell",
      parentToolCallId: "exec_1",
      request: { name: "shell", command: "pnpm test" },
    },
    {
      kind: "tool-execution-output-chunk",
      toolCallId: "exec_1#cm1",
      toolName: "shell",
      request: { name: "shell", command: "pnpm test" },
      chunk: "PASS\n",
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1#cm1",
        toolName: "shell",
        request: { name: "shell", command: "pnpm test" },
        output: "PASS\n",
        failed: false,
      },
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1",
        toolName: "execute",
        request: { name: "execute", code: "await tools.shell({ command: 'pnpm test' })" },
        output: "ok",
        failed: false,
      },
    },
  ];

  const announced = new Set<string>();
  const emitted = events
    .map((event) => map(event, state))
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);

  for (const notification of emitted) {
    const update = notification.update as any;
    if (update.sessionUpdate === "tool_call") {
      announced.add(update.toolCallId);
    } else if (update.sessionUpdate === "tool_call_update") {
      assert.ok(
        announced.has(update.toolCallId),
        `tool_call_update for ${update.toolCallId} arrived before tool_call announcement`,
      );
    }
  }

  const innerStart = (emitted[2] as any).update;
  assert.equal(innerStart.sessionUpdate, "tool_call");
  assert.equal(innerStart.toolCallId, "exec_1#cm1");
  assert.equal(innerStart.kind, "execute");
  assert.equal(innerStart.title, "Running: pnpm test");
  assert.equal(innerStart.status, "in_progress");
  assert.deepEqual(innerStart["_meta"], { parentToolCallId: "exec_1" });
});

test("inner apply_patch announces with edit kind, path title, locations, and parent meta", () => {
  const state = createEventMapperState();
  const patchReq = {
    name: "apply_patch",
    operation: {
      type: "update_file",
      path: "/repo/src/app.ts",
      diff: "@@\n-a\n+b\n",
    },
  };
  const result = map(
    {
      kind: "tool-call-started",
      toolCallId: "exec_1#cm2",
      toolName: "apply_patch",
      parentToolCallId: "exec_1",
      request: patchReq,
    },
    state,
  );
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.sessionUpdate, "tool_call");
  assert.equal(update.kind, "edit");
  assert.equal(update.title, "Applying patch: app.ts");
  assert.deepEqual(update.locations, [{ path: "/repo/src/app.ts" }]);
  assert.deepEqual(update["_meta"], { parentToolCallId: "exec_1" });
});

test("inner built-in lazy tool announces under its own tool name", () => {
  const state = createEventMapperState();
  const result = map(
    {
      kind: "tool-call-started",
      toolCallId: "exec_1#cm3",
      toolName: "create_automation",
      parentToolCallId: "exec_1",
      request: { name: "create_automation", title: "Nightly sweep" },
    },
    state,
  );
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.sessionUpdate, "tool_call");
  assert.equal(update.title, "create_automation");
  assert.deepEqual(update["_meta"], { parentToolCallId: "exec_1" });
});

test("inner finish_task suppresses tool_call and maps completion to an agent message notice", () => {
  const state = createEventMapperState();
  const started = map(
    {
      kind: "tool-call-started",
      toolCallId: "exec_1#cm9",
      toolName: "finish_task",
      parentToolCallId: "exec_1",
      request: { name: "finish_task", summary: "All checks green" },
    },
    state,
  );
  assert.equal(started, undefined);

  const finished = map(
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1#cm9",
        toolName: "finish_task",
        request: { name: "finish_task", summary: "All checks green" },
        output: "All checks green",
        failed: false,
      },
    },
    state,
  );
  assert.ok(finished);
  const update = (finished as any).update;
  assert.equal(update.sessionUpdate, "agent_message_chunk");
  assert.equal(update.content.text, "\n\nTask completed: All checks green.\n\n");

  const defaultFinished = map(
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1#cm10",
        toolName: "finish_task",
        request: { name: "finish_task" },
        output: "Task marked complete.",
        failed: false,
      },
    },
    state,
  );
  assert.equal((defaultFinished as any).update.content.text, "\n\nTask completed.\n\n");

  const failed = map(
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1#cm11",
        toolName: "finish_task",
        request: { name: "finish_task" },
        output: "Error",
        failed: true,
      },
    },
    state,
  );
  assert.equal(failed, undefined);
});

test("inner provider tool finish applies providerTool label and suppressExpand", () => {
  const state = createEventMapperState();
  map(
    {
      kind: "tool-call-started",
      toolCallId: "exec_1#cm4",
      toolName: "web_search",
      parentToolCallId: "exec_1",
      request: { name: "web_search", query: "spirit" },
    },
    state,
  );
  const finished = map(
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1#cm4",
        toolName: "web_search",
        request: { name: "web_search", query: "spirit" },
        output: "raw search payload",
        failed: false,
        hostUi: {
          providerTool: { label: "Web Search", suppressExpand: true },
        } as any,
      },
    },
    state,
  );
  assert.ok(finished);
  const update = (finished as any).update;
  assert.equal(update.sessionUpdate, "tool_call_update");
  assert.equal(update.title, "Web Search");
  assert.equal(update.content, undefined);

  const failed = map(
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec_1#cm5",
        toolName: "web_search",
        request: { name: "web_search", query: "spirit" },
        output: "search quota exceeded",
        failed: true,
        hostUi: {
          providerTool: { label: "Web Search", suppressExpand: true },
        } as any,
      },
    },
    state,
  );
  assert.equal((failed as any).update.status, "failed");
  assert.equal((failed as any).update.content[0].content.text, "search quota exceeded");
});

// --- tool-execution-finished ---

test("tool-execution-finished: success → completed", () => {
  const event: RuntimeEvent<JsonValue> = {
    kind: "tool-execution-finished",
    execution: {
      toolCallId: "call_1",
      toolName: "read_file",
      request: {} as JsonValue,
      output: "file contents here",
      failed: false,
    },
  };
  const result = map(event);
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.status, "completed");
  assert.ok(update.content);
  assert.ok(update.content.length > 0);
});

test("tool-execution-finished: failure → failed", () => {
  const event: RuntimeEvent<JsonValue> = {
    kind: "tool-execution-finished",
    execution: {
      toolCallId: "call_2",
      toolName: "shell",
      request: {} as JsonValue,
      output: "exit code 1",
      failed: true,
    },
  };
  const result = map(event);
  assert.ok(result);
  const update = (result as any).update;
  assert.equal(update.status, "failed");
});

// --- context-usage-updated ---

test("context-usage-updated → undefined (no context window info available)", () => {
  const event: RuntimeEvent<JsonValue> = {
    kind: "context-usage-updated",
    usage: {
      inputTokens: 1000,
      outputTokens: 500,
      totalTokens: 1500,
    },
  };
  const result = map(event);
  // LlmTokenUsage has no context window size, so we skip to avoid misleading size == used
  assert.equal(result, undefined);
});

// --- events that should return undefined ---

test("approval-requested → undefined", () => {
  const event: RuntimeEvent<JsonValue> = {
    kind: "approval-requested",
    approval: {} as any,
  };
  const result = map(event);
  assert.equal(result, undefined);
});

test("begin-assistant-response → undefined", () => {
  const event: RuntimeEvent<JsonValue> = { kind: "begin-assistant-response" };
  const result = map(event);
  assert.equal(result, undefined);
});

test("history-compacted → undefined", () => {
  const event: RuntimeEvent<JsonValue> = { kind: "history-compacted", droppedMessages: 5 };
  const result = map(event);
  assert.equal(result, undefined);
});

// --- thinking delta tracking ---

test("update-pending-assistant-thinking: emits delta, not full text", () => {
  const state = createEventMapperState();

  // First chunk: "Hello" (full text = "Hello", delta = "Hello")
  const r1 = mapRuntimeEventToUpdate(
    { kind: "update-pending-assistant-thinking", text: "Hello" } as RuntimeEvent<JsonValue>,
    SESSION_ID,
    state,
  );
  assert.ok(r1);
  assert.equal((r1 as any).update.content.text, "Hello");

  // Second chunk: full text = "Hello world", delta = " world"
  const r2 = mapRuntimeEventToUpdate(
    { kind: "update-pending-assistant-thinking", text: "Hello world" } as RuntimeEvent<JsonValue>,
    SESSION_ID,
    state,
  );
  assert.ok(r2);
  assert.equal((r2 as any).update.content.text, " world");

  // Third chunk: same full text, delta = "" → should return undefined
  const r3 = mapRuntimeEventToUpdate(
    { kind: "update-pending-assistant-thinking", text: "Hello world" } as RuntimeEvent<JsonValue>,
    SESSION_ID,
    state,
  );
  assert.equal(r3, undefined);
});

test("assistant-thinking-segment-finalized resets delta tracker", () => {
  const state = createEventMapperState();

  // First thinking segment
  mapRuntimeEventToUpdate(
    { kind: "update-pending-assistant-thinking", text: "Segment 1" } as RuntimeEvent<JsonValue>,
    SESSION_ID,
    state,
  );
  assert.equal(state.sentThinkingLength, 9);

  // Finalize segment → reset tracker
  const finalized = mapRuntimeEventToUpdate(
    { kind: "assistant-thinking-segment-finalized", text: "Segment 1" } as RuntimeEvent<JsonValue>,
    SESSION_ID,
    state,
  );
  assert.equal(finalized, undefined);
  assert.equal(state.sentThinkingLength, 0);

  // New segment starts fresh
  const r = mapRuntimeEventToUpdate(
    { kind: "update-pending-assistant-thinking", text: "New" } as RuntimeEvent<JsonValue>,
    SESSION_ID,
    state,
  );
  assert.ok(r);
  assert.equal((r as any).update.content.text, "New");
});
