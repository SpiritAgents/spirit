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

function map(event: RuntimeEvent<JsonValue>, state = createEventMapperState()) {
  return mapRuntimeEventToUpdate(event, SESSION_ID, state);
}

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

test("inner provider tool finish applies providerTool headlines and suppressExpand", () => {
  const state = createEventMapperState();
  const headlines = {
    "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
  };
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
          providerTool: { headlines, suppressExpand: true },
        } as any,
      },
    },
    state,
  );
  assert.ok(finished);
  const update = (finished as any).update;
  assert.equal(update.sessionUpdate, "tool_call_update");
  assert.equal(update.title, "Searched");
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
          providerTool: { headlines, suppressExpand: true },
        } as any,
      },
    },
    state,
  );
  assert.equal((failed as any).update.status, "failed");
  assert.equal((failed as any).update.title, "Search");
  assert.equal((failed as any).update.content[0].content.text, "search quota exceeded");
});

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

test("set_thread_title maps to a descriptive ACP tool call title", () => {
  const result = map({
    kind: "tool-call-started",
    toolCallId: "rename_1",
    toolName: "set_thread_title",
    request: { name: "set_thread_title", title: "Release checklist" },
  });
  assert.ok(result);
  assert.equal(result.update.sessionUpdate, "tool_call");
  assert.equal(result.update.title, "Renaming thread: Release checklist");
});

test("streaming-tool-preview parses complete JSON once, avoids SyntaxErrors on partial braces, and deduplicates unchanged frames", () => {
  const state = createEventMapperState();
  const fullJson = JSON.stringify({
    path: "/workspace/src/app.ts",
    content: "export function demo() { return { ok: true }; }",
  });

  const origParse = JSON.parse;
  let parseCalls = 0;
  let syntaxErrors = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
    parseCalls += 1;
    try {
      return origParse(...args);
    } catch (err) {
      syntaxErrors += 1;
      throw err;
    }
  }) as typeof JSON.parse;

  const emitted: Array<ReturnType<typeof map>> = [];
  try {
    const partials = [
      "{",
      '{"path":"/workspace/src/app.ts","content":"export function demo() { return { ok: true }',
      '{"path":"/workspace/src/app.ts","content":"export function demo() { return { ok: true }; }',
      fullJson,
      fullJson,
    ];
    for (const argumentsJson of partials) {
      const update = map(
        {
          kind: "streaming-tool-preview",
          toolCallId: "call_edit",
          toolName: "edit_file",
          argumentsJson,
        },
        state,
      );
      if (update) emitted.push(update);
    }
  } finally {
    JSON.parse = origParse;
  }

  assert.equal(syntaxErrors, 0);
  assert.equal(parseCalls, 1);
  assert.equal(emitted.length, 2);
  assert.equal((emitted[0] as any).update.sessionUpdate, "tool_call");
  assert.equal((emitted[0] as any).update.title, "edit_file");
  assert.equal((emitted[1] as any).update.sessionUpdate, "tool_call_update");
  assert.equal((emitted[1] as any).update.title, "Editing app.ts");
  assert.deepEqual((emitted[1] as any).update.locations, [{ path: "/workspace/src/app.ts" }]);
});

test("background task completion and errors prune mapper tracking state and deduplicate identical updates", () => {
  const state = createEventMapperState();
  const baseTask: BackgroundTaskRecord = {
    version: 1,
    id: "task_prune_1",
    ownerSessionId: "session",
    runtimeId: "main",
    toolCallId: "call_p1",
    kind: "execute",
    input: "echo hi",
    argumentsJson: '{"code":"echo hi"}',
    owner: { id: "host", pid: 1 },
    status: "running",
    background: true,
    outputPath: "/workspace/out.log",
    startedAtUnixMs: 0,
    updatedAtUnixMs: 0,
    elapsedMs: 100,
  };

  assert.equal(
    map({ kind: "background-task-changed", task: baseTask }, state)?.update.sessionUpdate,
    "tool_call",
  );
  // Exact duplicate snapshot is deduplicated
  assert.equal(map({ kind: "background-task-changed", task: { ...baseTask } }, state), undefined);
  // Elapsed change emits update
  assert.equal(
    map({ kind: "background-task-changed", task: { ...baseTask, elapsedMs: 500 } }, state)?.update
      .sessionUpdate,
    "tool_call_update",
  );
  // Empty output chunk is ignored
  assert.equal(
    map({ kind: "background-task-output", task: baseTask, chunk: "" }, state),
    undefined,
  );

  // Notification emits final tool_call_update and prunes task tracking
  const finalUpdate = map(
    {
      kind: "background-task-notification",
      task: { ...baseTask, status: "completed", exitCode: 0, elapsedMs: 600 },
      content: "Done.",
      restored: false,
    },
    state,
  );
  assert.equal(finalUpdate?.update.sessionUpdate, "tool_call_update");
  assert.equal(state.tasks.has(baseTask.id), false);
  assert.equal(state.outputs.has(baseTask.id), false);
  assert.equal(state.lastTaskSnapshots.has(baseTask.id), false);

  // Non-terminal background-task-error keeps task/output tracked so follow-up events stay tool_call_update
  const errTask = { ...baseTask, id: "task_prune_err", toolCallId: "call_p2" };
  map({ kind: "background-task-changed", task: errTask }, state);
  map({ kind: "background-task-output", task: errTask, chunk: "partial output" }, state);
  assert.equal(state.tasks.has(errTask.id), true);
  const errUpdate = map(
    { kind: "background-task-error", taskId: errTask.id, error: "persist failed" },
    state,
  );
  assert.equal(errUpdate?.update.sessionUpdate, "tool_call_update");
  assert.equal(state.tasks.has(errTask.id), true);
  assert.equal(state.outputs.get(errTask.id), "partial output");
  // Next background-task-changed is not deduplicated after error and still emits tool_call_update
  const recovered = map({ kind: "background-task-changed", task: { ...errTask } }, state);
  assert.equal(recovered?.update.sessionUpdate, "tool_call_update");
  // Final notification still emits tool_call_update (not duplicate tool_call) and prunes task
  const errFinal = map(
    {
      kind: "background-task-notification",
      task: { ...errTask, status: "completed", exitCode: 0, elapsedMs: 200 },
      content: "Completed.",
      restored: false,
    },
    state,
  );
  assert.equal(errFinal?.update.sessionUpdate, "tool_call_update");
  assert.equal(state.tasks.has(errTask.id), false);
  assert.equal(state.outputs.has(errTask.id), false);
});

test("forwards live context and replacement tool output snapshots to editors", () => {
  assert.deepEqual(
    map({
      kind: "context-usage-updated",
      usage: {
        inputTokens: 450,
        outputTokens: 30,
        totalTokens: 480,
        contextWindow: { used: 400, size: 8192 },
      },
    })?.update,
    { sessionUpdate: "usage_update", used: 400, size: 8192 },
  );
  assert.deepEqual(
    map({
      kind: "tool-execution-ui-updated",
      toolName: "external",
      toolCallId: "live",
      argumentsJson: "{}",
      hostUi: { nativeProgress: { title: "Step 2", output: "two lines" } },
    })?.update,
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "live",
      status: "in_progress",
      title: "Step 2",
      content: [{ type: "content", content: { type: "text", text: "two lines" } }],
    },
  );
});
