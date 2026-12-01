import assert from "node:assert/strict";
import { test } from "vitest";

import { DesktopAssistantMessageStateMachine } from "../../../../packages/sessions/dist/host/assistant-message-state.js";
import { DesktopConversationSnapshotView } from "../../../../packages/sessions/dist/host/conversation-snapshot.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";
import { buildVisibleMessageSnapshots } from "../../../../packages/sessions/dist/host/message-snapshots.js";
import {
  DesktopRuntimeEventOrchestrator,
  splitRuntimeEventsForIncrementalFinishTaskPreview,
  splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview,
  runtimeEventsIncludeAppliedResponsesBuiltInToolStreamingUpdate,
  runtimeEventsIncludeAppliedHostToolStreamingUpdate,
} from "../../../../packages/sessions/dist/host/runtime-event-orchestrator.js";
import { shouldShowAssistantThinkingCollapsible } from "../../../../packages/sessions/dist/lib/conversation-thinking-ui.js";
import i18n from "../../../../packages/sessions/dist/lib/i18n-host.js";

function createHarness(options = {}) {
  let messages = [];
  let nextMessageId = 1;
  let nextTimelineMessageId = 1;
  let nextSegmentKind = "initial";
  let completedTurnResult = undefined;
  let liveReasoningAwaitingDetail = false;
  const allocateMessageId = () => nextMessageId++;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextTimelineMessageId++,
    reserveMessageId: (messageId) => {
      if (messageId >= nextTimelineMessageId) {
        nextTimelineMessageId = messageId + 1;
      }
    },
  });
  const assistantMessages = new DesktopAssistantMessageStateMachine({
    messages: () => messages,
    setMessages: (nextMessages) => {
      messages = nextMessages;
    },
    allocateMessageId,
    isRuntimeBusy: () => true,
  });
  const conversationSnapshotView = new DesktopConversationSnapshotView(allocateMessageId);
  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () => ({
      isBusy: () => true,
      takeCompletedTurnResult: () => {
        const next = completedTurnResult;
        completedTurnResult = undefined;
        return next;
      },
      expectLiveReasoningPlaceholder: () => {
        liveReasoningAwaitingDetail = true;
      },
      ...options.runtime,
    }),
    messages: () => messages,
    allocateMessageId,
    assistantMessages,
    messageTimeline: () => timeline,
    takeNextAssistantSegmentKind: () => {
      const kind = nextSegmentKind;
      nextSegmentKind = "initial";
      return kind;
    },
    conversationSnapshotView,
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });

  return {
    assistantMessages,
    messages: () => messages,
    orchestrator,
    setNextSegmentKind(kind) {
      nextSegmentKind = kind;
    },
    setCompletedTurnResult(result) {
      completedTurnResult = result;
    },
    timeline,
    pendingAuxState: () =>
      liveReasoningAwaitingDetail ? { kind: "thinking", statusText: "| Thinking…" } : undefined,
    pushUser(content) {
      const message = {
        id: allocateMessageId(),
        role: "user",
        content,
        pending: false,
      };
      messages.push(message);
      timeline.beginUserTurn(content, { messageId: message.id });
    },
  };
}

test("keeps delay timing metadata through completion and cancellation", () => {
  const { orchestrator, timeline } = createHarness();
  const delay = { startedAtUnixMs: 1000, deadlineUnixMs: 253000 };
  orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-execution-ui-updated",
      toolCallId: "delay-clock",
      toolName: "delay",
      argumentsJson: '{"seconds":252}',
      hostUi: { delay },
    },
  ]);
  let tool = timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "delay-clock").tool;
  assert.equal(tool.phase, "running");
  assert.deepEqual(tool.delay, delay);
  orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-execution-ui-updated",
      toolCallId: "delay-clock",
      toolName: "delay",
      argumentsJson: '{"seconds":252}',
      hostUi: { delay: { ...delay, elapsedMs: 1250 } },
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "delay-clock",
        toolName: "delay",
        request: { name: "delay", seconds: 252 },
        output: "Cancelled",
        failed: true,
      },
    },
  ]);
  tool = timeline.toMessages().find((message) => message.tool?.toolCallId === "delay-clock").tool;
  assert.equal(tool.phase, "failed");
  assert.equal(tool.delay.elapsedMs, 1250);
});

test("an active Subagent does not hide independent parent tools or assistant text", () => {
  const { orchestrator, timeline, pushUser } = createHarness();
  pushUser("Delegate research and inspect a separate file.");
  orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "child",
      toolName: "subagent",
      request: { name: "subagent", prompt: "Research." },
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "parent-read",
      toolName: "read_file",
      argumentsJson: '{"path":"note.txt"}',
    },
    {
      kind: "tool-call-started",
      toolCallId: "parent-read",
      toolName: "read_file",
      request: { name: "read_file", path: "note.txt" },
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "parent-read",
        toolName: "read_file",
        request: { name: "read_file", path: "note.txt" },
        output: "Parent file.",
        failed: false,
      },
    },
    { kind: "assistant-chunk", text: "Parent continues independently." },
    { kind: "assistant-response-completed" },
  ]);
  const messages = timeline.toMessages();
  assert.equal(
    messages.find((message) => message.tool?.toolCallId === "child").tool.phase,
    "running",
  );
  assert.equal(
    messages.find((message) => message.tool?.toolCallId === "parent-read").tool.phase,
    "succeeded",
  );
  assert(messages.some((message) => message.content === "Parent continues independently."));
});

function rowToken(message) {
  if (message.role === "user") return "user";
  if (message.tool) return `tool:${message.tool.toolCallId}`;
  if (message.aux?.thinking) return `thinking:${message.aux.thinking}`;
  if (message.pending) return "pending-assistant";
  return `assistant:${message.content}`;
}

function visibleRowTokens(messages) {
  return buildVisibleMessageSnapshots({
    messages,
    rewindableMessageIds: new Set(),
  }).map(rowToken);
}

test("background completion shows Thinking before the first reasoning token", () => {
  const harness = createHarness();
  const task = {
    version: 1,
    id: "task_0123456789ab",
    sessionKey: "fixture",
    runtimeId: "main",
    toolCallId: "call-shell",
    kind: "shell",
    input: "echo done",
    argumentsJson: '{"name":"shell","command":"echo done"}',
    owner: { id: "fixture", pid: 1 },
    status: "completed",
    background: true,
    outputPath: "/data/sessions/fixture/tasks/shell-task_0123456789ab.log",
    startedAtUnixMs: 1,
    updatedAtUnixMs: 2,
    endedAtUnixMs: 2,
    elapsedMs: 1,
    terminalEventId: "task_0123456789ab:completed",
    exitCode: 0,
  };
  harness.pushUser("Start the task");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "The task is running." },
    { kind: "assistant-response-completed" },
  ]);
  const notice = {
    kind: "background-task-notification",
    task,
    content: "Model-only notification",
    restored: false,
    output: { text: "done\n", truncated: false },
  };
  harness.orchestrator.applyRuntimeHostEvents([notice, notice]);
  const timelineMessages = harness.timeline.toMessages();
  const pendingAux = harness.pendingAuxState();
  assert.deepEqual(
    buildVisibleMessageSnapshots({
      messages: timelineMessages,
      livePendingAux: pendingAux,
      rewindableMessageIds: new Set(),
    }).map(rowToken),
    [
      "user",
      "assistant:The task is running.",
      "tool:task-notice:task_0123456789ab:completed",
      "pending-assistant",
    ],
  );
  assert.deepEqual(visibleRowTokens(timelineMessages), [
    "user",
    "assistant:The task is running.",
    "tool:task-notice:task_0123456789ab:completed",
  ]);
  const pending = timelineMessages.at(-1);
  assert.equal(pending.pending, true);
  assert.equal(
    shouldShowAssistantThinkingCollapsible(
      pending,
      pendingAux,
      timelineMessages,
      timelineMessages.length - 1,
    ),
    true,
  );
  const tool = timelineMessages.at(-2).tool;
  assert.equal(tool.phase, "succeeded");
  assert.equal(tool.backgroundTaskOutput.text, "done\n");
  assert.equal(tool.taskNotification.eventId, task.terminalEventId);
});

test("detached output updates the original card without restarting its shimmer", () => {
  const harness = createHarness();
  const task = {
    id: "task_0123456789ab",
    toolCallId: "call-shell",
    kind: "shell",
    status: "running",
    input: "echo done",
    background: true,
  };
  harness.pushUser("Run a task");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "call-shell",
        toolName: "shell",
        request: { name: "shell", command: "echo done", reason: "Run a task" },
        output: "Background task metadata",
        failed: false,
        hostUi: {
          backgroundTask: task,
          backgroundTaskOutput: { text: "first\n", truncated: false },
        },
      },
    },
    { kind: "background-task-output", task, chunk: "next\n" },
  ]);
  const tool = harness.timeline.toMessages().find((message) => message.tool)?.tool;
  assert.equal(tool.phase, "succeeded");
  assert.equal(tool.backgroundTaskOutput.text, "first\nnext\n");
  assert.equal(tool.outputExcerpt, "Background task metadata");
});

test("abort preemptive thinking finalize ignores duplicate deferred after-stream finalize event", () => {
  const harness = createHarness();
  const thinking = "The user just sent random typing.";
  harness.pushUser("enn");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "update-pending-assistant-thinking", text: thinking },
  ]);

  harness.orchestrator.finalizeInterruptedDeferredThinking({ thinkingText: thinking });
  harness.timeline.abortActiveAssistantSegment();

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "assistant-thinking-segment-finalized",
      text: thinking,
      placement: "after-stream",
    },
  ]);

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), ["user", `thinking:${thinking}`]);
});

test("runtime events are mirrored into continuation timeline segments", () => {
  const harness = createHarness();
  harness.pushUser("inspect this file");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-thinking-segment-finalized", text: "first reasoning" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-1",
      toolName: "read_file",
      argumentsJson: "{}",
    },
    { kind: "remove-pending-assistant" },
  ]);

  harness.assistantMessages.resetStreamingPlacementState(false);
  harness.setNextSegmentKind("continuation");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-2",
      toolName: "read_file",
      argumentsJson: "{}",
    },
    { kind: "assistant-thinking-segment-finalized", text: "second reasoning" },
    { kind: "remove-pending-assistant" },
  ]);

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:first reasoning",
    "tool:call-1",
    "thinking:second reasoning",
    "tool:call-2",
  ]);
});

test("deferred after-stream thinking is materialized before the first tool preview", () => {
  const harness = createHarness();
  harness.pushUser("cause an error");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "Let me check the end of the file first." },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Plan to read the file end first.",
      placement: "after-stream",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "read-1",
      toolName: "read_file",
      argumentsJson: '{"path":"packages/agent-core/src/ports.ts"}',
    },
  ]);

  const tokens = visibleRowTokens(harness.timeline.toMessages());
  const thinkingIndex = tokens.findIndex(
    (token) => token === "thinking:Plan to read the file end first.",
  );
  const toolIndex = tokens.findIndex((token) => token === "tool:read-1");
  assert.ok(thinkingIndex >= 0 && toolIndex >= 0 && thinkingIndex < toolIndex);
});

test("after-stream thinking is finalized before later tools when the turn already has a tool preview", () => {
  const harness = createHarness();
  harness.pushUser("run diagnostics");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Pick a TypeScript file.",
      placement: "after-stream",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "glob-1",
      toolName: "glob",
      argumentsJson: '{"pattern":"**/*.ts"}',
    },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Use packages/agent-core/src/runtime/helpers.ts.",
      placement: "after-stream",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "diag-1",
      toolName: "get_diagnostics",
      argumentsJson: '{"paths":["packages/agent-core/src/runtime/helpers.ts"]}',
    },
  ]);

  const tokens = visibleRowTokens(harness.timeline.toMessages());
  const globIndex = tokens.findIndex((token) => token === "tool:glob-1");
  const firstThinkingIndex = tokens.findIndex(
    (token) => token === "thinking:Pick a TypeScript file.",
  );
  const secondThinkingIndex = tokens.findIndex(
    (token) => token === "thinking:Use packages/agent-core/src/runtime/helpers.ts.",
  );
  const diagIndex = tokens.findIndex((token) => token === "tool:diag-1");
  assert.ok(firstThinkingIndex >= 0 && globIndex >= 0 && firstThinkingIndex < globIndex);
  assert.ok(secondThinkingIndex > globIndex && secondThinkingIndex < diagIndex);
});

test("completed turn result reuses the finalized assistant text row instead of duplicating it", () => {
  const harness = createHarness();
  harness.pushUser("Hi");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "Hi! I'm the Spirit." },
    { kind: "assistant-thinking-segment-finalized", text: "The user greeted me." },
    { kind: "assistant-response-completed" },
  ]);

  harness.setCompletedTurnResult({
    kind: "completed",
    assistantText: "Hi! I'm the Spirit.",
    toolExecutions: [],
  });
  harness.orchestrator.consumeCompletedTurnResult();

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:The user greeted me.",
    "assistant:Hi! I'm the Spirit.",
  ]);
});

test("completed greeting keeps finalized thinking above the final assistant text", () => {
  const harness = createHarness();
  harness.pushUser("hello there");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "Hi! How can I help you?" },
    {
      kind: "assistant-thinking-segment-finalized",
      text: 'The user is just greeting me with "hello there".',
    },
    { kind: "assistant-response-completed" },
  ]);

  harness.setCompletedTurnResult({
    kind: "completed",
    assistantText: "Hi! How can I help you?",
    toolExecutions: [],
  });
  harness.orchestrator.consumeCompletedTurnResult();

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    'thinking:The user is just greeting me with "hello there".',
    "assistant:Hi! How can I help you?",
  ]);
});

test("after-stream thinking stays on the body row until completion (same-instance collapse)", () => {
  const harness = createHarness();
  harness.pushUser("hi");

  // Real streaming order: thinking deltas, then after-stream finalize emitted right before
  // the first body chunk. The thinking must NOT split yet — it stays on the streaming body
  // row so AnimatedCollapse can collapse on the same instance once the body arrives.
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "update-pending-assistant-thinking", text: "Planning the greeting." },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Planning the greeting.",
      placement: "after-stream",
    },
    { kind: "assistant-chunk", text: "Hello!" },
  ]);

  const streaming = harness.timeline
    .toMessages()
    .filter((message) => message.role === "assistant" && !message.tool);
  assert.equal(streaming.length, 1);
  assert.equal(streaming[0].content, "Hello!");
  assert.equal(streaming[0].aux?.thinking, "Planning the greeting.");

  harness.orchestrator.applyRuntimeHostEvents([{ kind: "assistant-response-completed" }]);

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:Planning the greeting.",
    "assistant:Hello!",
  ]);
});

test("empty assistant turn flushes deferred after-stream thinking on consumeCompletedTurnResult", () => {
  const harness = createHarness();
  harness.pushUser("hi");

  // Mirrors agent-core `done` with empty pendingAssistantTextStore:
  // remove-pending-assistant, then clearStreamingUiState thinking finalize — no
  // assistant-response-completed.
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "update-pending-assistant-thinking", text: "Only thinking, no body." },
    { kind: "remove-pending-assistant" },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Only thinking, no body.",
      placement: "after-stream",
    },
  ]);

  harness.setCompletedTurnResult({
    kind: "completed",
    assistantText: "",
    toolExecutions: [],
  });
  harness.orchestrator.consumeCompletedTurnResult();

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:Only thinking, no body.",
  ]);
});

test("read_file streaming preview shows filename from partial arguments JSON", () => {
  const harness = createHarness();
  harness.pushUser("read Cargo.toml");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-partial",
      toolName: "read_file",
      argumentsJson: '{"path":"Cargo.toml"',
    },
  ]);

  const previewTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "call-partial")?.tool;
  assert.equal(previewTool?.phase, "preview");
  assert.equal(previewTool?.headline, i18n.t("tool.read", { context: "running" }));
  assert.equal(previewTool?.headlineDetail, "Cargo.toml");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-partial",
      toolName: "read_file",
      argumentsJson: '{"path":"Cargo.toml","offset":1,"limit":80',
    },
  ]);

  const updatedTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "call-partial")?.tool;
  assert.equal(updatedTool?.headlineDetail, "Cargo.toml 1 - 80");
});

test("tool previews keep live and finalized thinking above the tool card without duplicates", () => {
  const harness = createHarness();
  harness.pushUser("read README.md");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-1",
      toolName: "read_file",
      argumentsJson: '{"path":"README.md","offset":10,"limit":41}',
    },
    { kind: "update-pending-assistant-thinking", text: "Need to inspect README.md first." },
  ]);

  assert.deepEqual(visibleRowTokens(harness.timeline.toMessages()), [
    "user",
    "thinking:Need to inspect README.md first.",
    "tool:call-1",
  ]);

  const previewTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "call-1")?.tool;
  assert.equal(previewTool?.phase, "preview");
  assert.equal(previewTool?.headline, i18n.t("tool.read", { context: "running" }));
  assert.equal(previewTool?.headlineDetail, "README.md 10 - 50");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-call-started",
      toolCallId: "call-1",
      toolName: "read_file",
      request: { path: "README.md", offset: 10, limit: 41 },
    },
    { kind: "assistant-thinking-segment-finalized", text: "Need to inspect README.md first." },
  ]);

  assert.deepEqual(visibleRowTokens(harness.timeline.toMessages()), [
    "user",
    "thinking:Need to inspect README.md first.",
    "tool:call-1",
  ]);

  const runningTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "call-1")?.tool;
  assert.equal(runningTool?.phase, "running");
  assert.equal(runningTool?.headline, i18n.t("tool.read", { context: "running" }));
  assert.equal(runningTool?.headlineDetail, "README.md 10 - 50");
});

test("tool previews do not clone the first thinking block when multiple tool previews arrive", () => {
  const harness = createHarness();
  harness.pushUser("parallel tools");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "replace-pending-assistant",
      text: "OK, I'll call two tools concurrently, then run echo.",
    },
    {
      kind: "update-pending-assistant-thinking",
      text: "The user is asking me to call a few tools.",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-1",
      toolName: "ls",
      argumentsJson: "{}",
    },
    {
      kind: "update-pending-assistant-thinking",
      text: "The user is asking me to call a few tools (preferably concurrently).",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-2",
      toolName: "read_file",
      argumentsJson: "{}",
    },
  ]);

  const messages = harness.timeline.toMessages();
  const assistantRows = messages.filter((message) => message.role === "assistant" && !message.tool);

  assert.equal(assistantRows.length, 1);
  assert.equal(assistantRows[0].content, "OK, I'll call two tools concurrently, then run echo.");
  assert.equal(
    assistantRows[0].aux?.thinking,
    "The user is asking me to call a few tools (preferably concurrently).",
  );
  assert.deepEqual(
    messages.filter((message) => message.tool).map((message) => message.tool.toolCallId),
    ["call-1", "call-2"],
  );
});

test("finish_task streaming preview updates finishTaskNotice on assistant text row", () => {
  const harness = createHarness();
  harness.pushUser("loop task");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "replace-pending-assistant",
      text: "Understood, I will call finish_task at the end of each reply.",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-finish",
      toolName: "finish_task",
      argumentsJson: '{"summary":"verified each',
    },
  ]);

  const assistantRow = harness.timeline
    .toMessages()
    .find((message) => message.role === "assistant" && !message.tool);
  assert.equal(
    assistantRow?.content,
    "Understood, I will call finish_task at the end of each reply.",
  );
  assert.equal(assistantRow?.aux?.finishTaskNotice, "Task completed: verified each");
  assert.equal(
    harness.timeline.toMessages().some((message) => message.tool?.toolName === "finish_task"),
    false,
  );

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-finish",
      toolName: "finish_task",
      argumentsJson: '{"summary":"called finish_task after verifying every message"}',
    },
  ]);

  const updatedAssistantRow = harness.timeline
    .toMessages()
    .find((message) => message.role === "assistant" && !message.tool);
  assert.equal(
    updatedAssistantRow?.aux?.finishTaskNotice,
    "Task completed: called finish_task after verifying every message.",
  );
});

test("failed finish_task clears streaming finishTaskNotice preview", () => {
  const harness = createHarness();
  harness.pushUser("call it again");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "replace-pending-assistant",
      text: "This time it errored: unknown tool finish_task.",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-finish",
      toolName: "finish_task",
      argumentsJson: '{"summary":"calling again per user request"}',
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "call-finish",
        toolName: "finish_task",
        request: { name: "finish_task", summary: "calling again per user request" },
        output: "[tool schema error] Unknown tool: finish_task",
        failed: true,
      },
    },
  ]);

  const assistantRow = harness.timeline
    .toMessages()
    .find((message) => message.role === "assistant" && !message.tool);
  assert.equal(assistantRow?.content, "This time it errored: unknown tool finish_task.");
  assert.equal(assistantRow?.aux?.finishTaskNotice, undefined);
});

test("failed finish_task clears notice when preview and tool-finished are split across batches", () => {
  const harness = createHarness();
  harness.pushUser("call it again");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-finish",
      toolName: "finish_task",
      argumentsJson: '{"summary":"reconfirmed finish_task works"}',
    },
  ]);

  const afterPreview = harness.timeline
    .toMessages()
    .find((message) => message.role === "assistant" && !message.tool);
  assert.equal(
    afterPreview?.aux?.finishTaskNotice,
    "Task completed: reconfirmed finish_task works.",
  );

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "call-finish",
        toolName: "finish_task",
        request: { name: "finish_task", summary: "reconfirmed finish_task works" },
        output: "[tool schema error] Unknown tool: finish_task",
        failed: true,
      },
    },
    {
      kind: "replace-pending-assistant",
      text: "This call failed — it returned `Unknown tool: finish_task`.",
    },
  ]);

  const assistantRow = harness.timeline
    .toMessages()
    .find((message) => message.role === "assistant" && !message.tool);
  assert.equal(
    assistantRow?.content,
    "This call failed — it returned `Unknown tool: finish_task`.",
  );
  assert.equal(assistantRow?.aux?.finishTaskNotice, undefined);
});

test("inter-tool thinking finalizes before the next provider builtin tool card", () => {
  const harness = createHarness();
  harness.pushUser("search and run code");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Plan web search.",
      placement: undefined,
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek", status: "completed" }),
    },
    { kind: "update-pending-assistant-thinking", text: "Need to run a quick computation next." },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Need to run a quick computation next.",
      placement: "before-next-tool",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ci_1",
      toolName: "code_interpreter",
      argumentsJson: JSON.stringify({ code: "print(1+1)", status: "completed" }),
    },
  ]);

  assert.deepEqual(
    harness.timeline
      .toMessages()
      .filter((message) => message.role === "assistant")
      .map((message) => {
        if (message.tool) {
          return `tool:${message.tool.toolName}`;
        }
        if (message.aux?.thinking) {
          return `thinking:${message.aux.thinking}`;
        }
        return "assistant-text";
      }),
    [
      "thinking:Plan web search.",
      "tool:web_search",
      "thinking:Need to run a quick computation next.",
      "tool:code_interpreter",
      "assistant-text",
    ],
  );
});

test("provider builtin tool card maps _spiritUi to headline detail and output excerpt", () => {
  const harness = createHarness();
  harness.pushUser("search DeepSeek");

  const argumentsJson = JSON.stringify({
    query: "DeepSeek V4",
    status: "completed",
    action: {
      type: "search",
      query: "DeepSeek V4",
      sources: [{ type: "url", url: "https://www.deepseek.com/" }],
    },
    _spiritUi: {
      sourceCount: 1,
      inputExcerpt:
        '{\n  "query": "DeepSeek V4",\n  "status": "completed",\n  "action": {\n    "type": "search",\n    "query": "DeepSeek V4"\n  }\n}',
      outputExcerpt: "1. https://www.deepseek.com/",
    },
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson,
    },
  ]);

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "ws_1")?.tool;
  assert.equal(tool?.phase, "succeeded");
  assert.equal(tool?.headlineDetail, "DeepSeek V4");
  assert.equal(tool?.outputExcerpt, "1. https://www.deepseek.com/");
  assert.match(tool?.argsExcerpt ?? "", /DeepSeek V4/);
  assert.ok(tool?.outputExcerpt?.trim() && tool?.argsExcerpt?.trim());
});

test("web_search provider builtin preview completes when output_item.done reports completed", () => {
  const harness = createHarness();
  harness.pushUser("search DeepSeek generation");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek generation", status: "in_progress" }),
    },
  ]);

  const previewTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "ws_1")?.tool;
  assert.equal(previewTool?.phase, "preview");
  assert.equal(previewTool?.headlineDetail, "DeepSeek generation");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek generation", status: "completed" }),
    },
  ]);

  const completedTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "ws_1")?.tool;
  assert.equal(completedTool?.phase, "succeeded");
});

test("remove-pending after terminal web_search seeds after-tools Thinking placeholder while busy", () => {
  const harness = createHarness();
  harness.pushUser("search DeepSeek generation");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Need web search for current DeepSeek versions.",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek generation", status: "completed" }),
    },
    { kind: "remove-pending-assistant" },
  ]);

  const timelineMessages = harness.timeline.toMessages();
  const pendingAfterTool = timelineMessages.find(
    (message, index) =>
      index > timelineMessages.findIndex((candidate) => candidate.tool?.toolCallId === "ws_1") &&
      message.role === "assistant" &&
      message.pending &&
      !message.tool,
  );
  assert.ok(pendingAfterTool, "expected after-tools pending row after remove-pending");

  assert.deepEqual(
    buildVisibleMessageSnapshots({
      messages: timelineMessages,
      livePendingAux: { kind: "thinking", statusText: "| Thinking…" },
      rewindableMessageIds: new Set(),
    }).map(rowToken),
    [
      "user",
      "thinking:Need web search for current DeepSeek versions.",
      "tool:ws_1",
      "pending-assistant",
    ],
  );
});

test("splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview defers terminal preview after in-progress", () => {
  const events = [
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ status: "in_progress" }),
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ status: "completed" }),
    },
    { kind: "assistant-chunk", text: "done" },
  ];
  const split = splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview(events);
  assert.equal(split.toApply.length, 2);
  assert.equal(split.deferred.length, 1);
  assert.equal(split.toApply[0]?.toolCallId, "ws_1");
  assert.equal(split.deferred[0]?.argumentsJson, JSON.stringify({ status: "completed" }));
});

test("splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview defers terminal until preview seen in prior drain", () => {
  const events = [
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ status: "completed" }),
    },
  ];
  const split = splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview(events, new Set());
  assert.equal(split.toApply.length, 0);
  assert.equal(split.deferred.length, 1);
});

test("splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview applies deferred terminal after preview seen", () => {
  const events = [
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ status: "completed", _spiritUi: { sourceCount: 3 } }),
    },
  ];
  const split = splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview(
    events,
    new Set(["ws_1"]),
  );
  assert.equal(split.toApply.length, 1);
  assert.equal(split.deferred.length, 0);
  assert.ok(runtimeEventsIncludeAppliedResponsesBuiltInToolStreamingUpdate(split.toApply));
});

test("runtimeEventsIncludeAppliedHostToolStreamingUpdate matches host tool preview and started events", () => {
  assert.ok(
    runtimeEventsIncludeAppliedHostToolStreamingUpdate([
      {
        kind: "streaming-tool-preview",
        toolCallId: "glob_1",
        toolName: "glob",
        argumentsJson: '{"pattern":"**/*.md"}',
      },
    ]),
  );
  assert.ok(
    runtimeEventsIncludeAppliedHostToolStreamingUpdate([
      {
        kind: "tool-call-started",
        toolCallId: "glob_1",
        toolName: "glob",
        request: { name: "glob", pattern: "**/*.md" },
      },
    ]),
  );
  assert.equal(
    runtimeEventsIncludeAppliedHostToolStreamingUpdate([
      {
        kind: "streaming-tool-preview",
        toolCallId: "ws_1",
        toolName: "web_search",
        argumentsJson: "{}",
      },
    ]),
    false,
  );
  assert.equal(
    runtimeEventsIncludeAppliedHostToolStreamingUpdate([
      {
        kind: "streaming-tool-preview",
        toolCallId: "finish_1",
        toolName: "finish_task",
        argumentsJson: '{"summary":"done"}',
      },
    ]),
    false,
  );
});

test("splitRuntimeEventsForIncrementalFinishTaskPreview applies one finish_task preview per batch", () => {
  const events = [
    { kind: "assistant-chunk", text: "hello" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-finish",
      toolName: "finish_task",
      argumentsJson: '{"summary":"a"}',
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-finish",
      toolName: "finish_task",
      argumentsJson: '{"summary":"ab"}',
    },
  ];
  const split = splitRuntimeEventsForIncrementalFinishTaskPreview(events);
  assert.equal(split.toApply.length, 2);
  assert.equal(split.deferred.length, 1);
  assert.equal(split.toApply[1].argumentsJson, '{"summary":"a"}');
  assert.equal(split.deferred[0].argumentsJson, '{"summary":"ab"}');
});

test("edit_file tool-execution-finished preserves lspWriteDiagnostics on tool snapshot", () => {
  const harness = createHarness();
  harness.pushUser("fix types");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "call-edit",
        toolName: "edit_file",
        request: {
          name: "edit_file",
          path: "packages/agent-core/src/a.py",
          old_text: "x = 1",
          new_text: 'x = "1"',
        },
        output:
          "[write]\naction: edit_file\n\n[lsp]\nDiagnostics for packages/agent-core/src/a.py (1 shown):",
        failed: false,
        hostUi: {
          lspWriteDiagnostics: {
            relativePath: "packages/agent-core/src/a.py",
            items: [
              {
                severity: "error",
                line: 81,
                column: 7,
                message:
                  'Expression of type "Literal[\'1\']" cannot be assigned to declared type "int"',
                code: "reportAssignmentType",
                source: "pyright",
              },
            ],
          },
        },
      },
    },
  ]);

  const toolMessage = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "call-edit");
  assert.equal(toolMessage?.tool?.toolName, "edit_file");
  assert.equal(toolMessage?.tool?.lspWriteDiagnostics?.items.length, 1);
  assert.equal(toolMessage?.tool?.lspWriteDiagnostics?.items[0]?.severity, "error");
});

test("provider tool call with entry label renders MCP-style and keeps suppressExpand on completion", () => {
  const harness = createHarness();
  harness.pushUser("search DeepSeek");

  // A declared entry's `label` + `ui.expand: false` projects onto the preview event's
  // `_spiritUi` block: details stay collapsed and the outer line is Call + label.
  const argumentsJson = JSON.stringify({
    status: "completed",
    _spiritUi: {
      label: "Web Search",
      inputExcerpt: "What is DeepSeek",
      suppressExpand: true,
    },
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_provider_1",
      toolName: "web_search",
      argumentsJson,
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "ws_provider_1",
        toolName: "web_search",
        request: { name: "web_search", argumentsJson: '{"query":"What is DeepSeek"}' },
        output: "[provider tool web_search] completed",
        failed: false,
      },
    },
  ]);

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "ws_provider_1")?.tool;
  assert.equal(tool?.phase, "succeeded");
  assert.equal(tool?.providerToolLabel, "Web Search");
  assert.equal(tool?.suppressExpand, true);
  assert.equal(tool?.headline, i18n.t("tool.lazyCall", { context: "succeeded" }));
  assert.equal(tool?.headlineDetail, "Web Search");
  assert.equal(tool?.argsExcerpt, JSON.stringify({ query: "What is DeepSeek" }, null, 2));
});

test("labeled provider tool card runs Calling/Called with input/output detail", () => {
  const harness = createHarness();
  harness.pushUser("search DeepSeek");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_kimi_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({
        query: "DeepSeek V4",
        status: "in_progress",
        _spiritUi: {
          label: "Web Search",
          inputExcerpt: "DeepSeek V4",
          headlineDetail: "DeepSeek V4",
        },
      }),
    },
  ]);

  const previewTool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "ws_kimi_1")?.tool;
  assert.equal(previewTool?.phase, "preview");
  assert.equal(previewTool?.providerToolLabel, "Web Search");
  assert.equal(previewTool?.headline, i18n.t("tool.lazyCall", { context: "running" }));
  assert.equal(previewTool?.headlineDetail, "Web Search");
  assert.equal(previewTool?.argsExcerpt, "DeepSeek V4");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_kimi_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({
        query: "DeepSeek V4",
        status: "completed",
        _spiritUi: {
          label: "Web Search",
          inputExcerpt: "DeepSeek V4",
          headlineDetail: "DeepSeek V4",
          outputExcerpt: "1. https://www.deepseek.com/",
        },
      }),
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "ws_kimi_1",
        toolName: "web_search",
        request: { name: "web_search", argumentsJson: '{"query":"DeepSeek V4"}' },
        output: "1. https://www.deepseek.com/",
        failed: false,
      },
    },
  ]);

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "ws_kimi_1")?.tool;
  assert.equal(tool?.phase, "succeeded");
  assert.equal(tool?.providerToolLabel, "Web Search");
  assert.equal(tool?.headline, i18n.t("tool.lazyCall", { context: "succeeded" }));
  assert.equal(tool?.headlineDetail, "Web Search");
  assert.equal(tool?.suppressExpand, undefined);
  assert.equal(tool?.argsExcerpt, JSON.stringify({ query: "DeepSeek V4" }, null, 2));
  assert.equal(tool?.outputExcerpt, "1. https://www.deepseek.com/");
});

test("failed llm turn reuses streamed error text instead of duplicating assistant rows", () => {
  const harness = createHarness();
  const error = "Insufficient Balance";
  harness.pushUser("hello");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "replace-pending-assistant", text: error },
    { kind: "assistant-response-completed" },
  ]);
  harness.setCompletedTurnResult({
    kind: "failed",
    error,
    requestTrace: [],
    toolExecutions: [],
    compactions: [],
  });
  harness.orchestrator.consumeCompletedTurnResult();

  const assistantMessages = harness
    .messages()
    .filter((message) => message.role === "assistant" && !message.tool);
  assert.equal(assistantMessages.length, 1);
  assert.equal(assistantMessages[0]?.content, error);
  assert.deepEqual(
    visibleRowTokens(harness.timeline.toMessages()).filter((token) =>
      token.startsWith("assistant:"),
    ),
    [`assistant:${error}`],
  );
});

function createContextUsageHarness(options = {}) {
  let messages = [];
  let nextMessageId = 1;
  let nextTimelineMessageId = 1;
  let contextUsage = options.initialContextUsage;
  let lastInputTokens;
  const refreshCatalogCalls = [];
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextTimelineMessageId++,
    reserveMessageId: (messageId) => {
      if (messageId >= nextTimelineMessageId) {
        nextTimelineMessageId = messageId + 1;
      }
    },
  });
  const assistantMessages = new DesktopAssistantMessageStateMachine({
    messages: () => messages,
    setMessages: (nextMessages) => {
      messages = nextMessages;
    },
    allocateMessageId: () => nextMessageId++,
    isRuntimeBusy: () => false,
  });
  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () => ({
      takeCompletedTurnResult: () => undefined,
    }),
    messages: () => messages,
    allocateMessageId: () => nextMessageId++,
    assistantMessages,
    messageTimeline: () => timeline,
    takeNextAssistantSegmentKind: () => "initial",
    conversationSnapshotView: new DesktopConversationSnapshotView(() => nextMessageId++),
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
    resolveActiveModel: options.resolveActiveModel,
    resolveCatalogHints: options.resolveCatalogHints ?? (() => []),
    supportsCatalogRefresh: options.supportsCatalogRefresh,
    setLastInputTokens: (inputTokens) => {
      lastInputTokens = inputTokens;
    },
    setContextUsage: (usage) => {
      contextUsage = usage;
    },
    refreshContextUsageCatalog: (input) => {
      refreshCatalogCalls.push(input);
    },
  });

  return {
    orchestrator,
    getContextUsage: () => contextUsage,
    getLastInputTokens: () => lastInputTokens,
    refreshCatalogCalls,
  };
}

test("context-usage-updated queues catalog refresh without clearing cached usage", () => {
  const previousUsage = { inputTokens: 1000, contextLength: 128000, percent: 1 };
  const harness = createContextUsageHarness({
    initialContextUsage: previousUsage,
    resolveActiveModel: () => ({
      name: "openai/gpt-5",
      apiBase: "https://gateway.example/v1",
      providerId: "vercel-ai-gateway",
      transportKind: "openai-compatible",
    }),
    resolveCatalogHints: () => [],
    supportsCatalogRefresh: () => true,
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "context-usage-updated", usage: { inputTokens: 2000 } },
  ]);

  assert.equal(harness.refreshCatalogCalls.length, 1);
  assert.deepEqual(harness.refreshCatalogCalls[0]?.usage, { inputTokens: 2000 });
  assert.deepEqual(harness.getContextUsage(), previousUsage);
});

test("context-usage-updated clears usage when provider cannot resolve context length", () => {
  const harness = createContextUsageHarness({
    initialContextUsage: { inputTokens: 1000, contextLength: 128000, percent: 1 },
    resolveActiveModel: () => ({
      name: "custom-model",
      apiBase: "https://example.invalid/v1",
      providerId: "custom-local",
    }),
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "context-usage-updated", usage: { inputTokens: 2000 } },
  ]);

  assert.equal(harness.refreshCatalogCalls.length, 0);
  assert.equal(harness.getContextUsage(), undefined);
});

test("context-usage-updated updates usage when context length is already known", () => {
  const harness = createContextUsageHarness({
    resolveActiveModel: () => ({
      name: "custom-model",
      apiBase: "https://example.invalid/v1",
      providerId: "custom-local",
      contextLength: 128000,
    }),
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "context-usage-updated", usage: { inputTokens: 64000 } },
  ]);

  assert.deepEqual(harness.getContextUsage(), {
    inputTokens: 64000,
    contextLength: 128000,
    percent: 50,
  });
});

test("context-usage-updated records lastInputTokens without a model context length", () => {
  const harness = createContextUsageHarness({
    resolveActiveModel: () => ({
      name: "gpt-5.4",
      apiBase: "https://api.openai.com/v1",
      providerId: "openai",
    }),
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "context-usage-updated", usage: { inputTokens: 278529 } },
  ]);

  assert.equal(harness.getLastInputTokens(), 278529);
  assert.equal(harness.getContextUsage(), undefined);
});

function timelineToolRows(harness) {
  return harness.timeline
    .toMessages()
    .filter((message) => message.tool)
    .map((message) => [
      message.tool?.toolCallId,
      message.tool?.toolName,
      message.tool?.phase,
      message.tool?.parentToolCallId,
    ]);
}

test("Code Mode inner calls keep their execute parent link through approval and completion", () => {
  let pendingApproval;
  let pendingQuestions;
  const harness = createHarness({
    runtime: {
      currentPendingApproval: () => pendingApproval,
      currentPendingQuestions: () => pendingQuestions,
    },
  });
  const createRequest = { name: "create_file", path: "demo.txt", content: "hi" };
  harness.pushUser("create a file via execute");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-1",
      toolName: "execute",
      request: {
        name: "execute",
        code: 'await tools.create_file({ path: "demo.txt", content: "hi" })',
      },
    },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-1#cm1",
      toolName: "create_file",
      request: createRequest,
      parentToolCallId: "call-exec-1",
    },
  ]);

  pendingApproval = {
    requestId: "req-cm-1",
    toolCallId: "call-exec-1#cm1",
    toolName: "create_file",
    request: createRequest,
    prompt: {
      kind: "tool",
      request: { kind: "create_file", path: "demo.txt", contentChars: 2 },
    },
    codeModeInner: true,
  };
  harness.orchestrator.syncPendingToolStates();
  assert.deepEqual(timelineToolRows(harness), [
    ["call-exec-1", "execute", "running", undefined],
    ["call-exec-1#cm1", "create_file", "pending-approval", "call-exec-1"],
  ]);

  pendingApproval = undefined;
  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "approval-resolved",
      toolCallId: "call-exec-1#cm1",
      toolName: "create_file",
      request: createRequest,
      decisionKind: "allow",
      codeModeInner: true,
    },
  ]);
  assert.deepEqual(timelineToolRows(harness), [
    ["call-exec-1", "execute", "running", undefined],
    ["call-exec-1#cm1", "create_file", "running", "call-exec-1"],
  ]);

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "call-exec-1#cm1",
        toolName: "create_file",
        request: createRequest,
        output: '{"action":"create_file","path":"demo.txt","chars":2}',
        failed: false,
      },
    },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-1#cm2",
      toolName: "ask_questions",
      request: { name: "ask_questions" },
      parentToolCallId: "call-exec-1",
    },
  ]);
  pendingQuestions = {
    requestId: "req-cm-q1",
    toolCallId: "call-exec-1#cm2",
    toolName: "ask_questions",
    request: { name: "ask_questions" },
    questions: { title: "Need input", questions: [] },
    codeModeInner: true,
  };
  harness.orchestrator.syncPendingToolStates();
  assert.deepEqual(timelineToolRows(harness), [
    ["call-exec-1", "execute", "running", undefined],
    ["call-exec-1#cm1", "create_file", "succeeded", "call-exec-1"],
    ["call-exec-1#cm2", "ask_questions", "pending-approval", "call-exec-1"],
  ]);
});

test("Code Mode inner calls of a backgrounded execute stay next to it after later turns start", () => {
  const harness = createHarness();
  harness.pushUser("scan in the background");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-bg",
      toolName: "execute",
      request: { name: "execute", code: "await tools.ls({})" },
    },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-bg#cm1",
      toolName: "ls",
      request: { name: "ls", path: "." },
      parentToolCallId: "call-exec-bg",
    },
  ]);
  harness.pushUser("what else?");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-bg#cm2",
      toolName: "ls",
      request: { name: "ls", path: "src" },
      parentToolCallId: "call-exec-bg",
    },
  ]);

  const rows = harness.timeline
    .toMessages()
    .filter((message) => message.tool || message.role === "user")
    .map((message) => message.tool?.toolCallId ?? `${message.role}:${message.content}`);
  assert.deepEqual(rows, [
    "user:scan in the background",
    "call-exec-bg",
    "call-exec-bg#cm1",
    "call-exec-bg#cm2",
    "user:what else?",
  ]);
});

test("interleaved built-in web_search shows Thinking placeholder after last terminal tool", () => {
  const harness = createHarness();
  harness.pushUser("find in page");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "Fine, let's give it a try!" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "find-1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({
        status: "failed",
        _spiritUi: { inputExcerpt: "spirit.dev", internalActionType: "find_in_page" },
      }),
    },
    { kind: "assistant-chunk", text: "It failed, trying again:" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "find-2",
      toolName: "web_search",
      argumentsJson: JSON.stringify({
        status: "completed",
        _spiritUi: { inputExcerpt: "https://spirit.dev", internalActionType: "find_in_page" },
      }),
    },
  ]);

  const timelineMessages = harness.timeline.toMessages();
  const lastToolIndex = timelineMessages.findLastIndex((message) => message.tool);
  const pendingAfterAllTools = timelineMessages.find(
    (message, index) =>
      index > lastToolIndex &&
      message.role === "assistant" &&
      message.pending &&
      !message.tool &&
      !message.content.trim(),
  );
  const showThinking = pendingAfterAllTools
    ? shouldShowAssistantThinkingCollapsible(
        pendingAfterAllTools,
        { kind: "thinking", statusText: "| Thinking…" },
        timelineMessages,
        timelineMessages.indexOf(pendingAfterAllTools),
      )
    : false;

  assert.ok(lastToolIndex >= 0);
  assert.ok(pendingAfterAllTools, "expected empty pending row after last built-in tool");
  assert.equal(showThinking, true);
});

test("sequential web_search clears Thinking placeholder during next preview and restores it after terminal", () => {
  const harness = createHarness();
  harness.pushUser("search twice");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek V4 Pro", status: "in_progress" }),
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_1",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek V4 Pro", status: "completed" }),
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_2",
      toolName: "web_search",
      argumentsJson: JSON.stringify({
        query: "DeepSeek V4 Pro architecture",
        status: "in_progress",
      }),
    },
  ]);

  const timelineMessages = harness.timeline.toMessages();
  const ws2Index = timelineMessages.findIndex((message) => message.tool?.toolCallId === "ws_2");
  const pendingAfterWs2 = timelineMessages.find(
    (message, index) =>
      index > ws2Index &&
      ws2Index >= 0 &&
      message.role === "assistant" &&
      message.pending &&
      !message.tool,
  );

  const showThinking = pendingAfterWs2
    ? shouldShowAssistantThinkingCollapsible(
        pendingAfterWs2,
        { kind: "thinking", statusText: "| Thinking…" },
        timelineMessages,
        timelineMessages.indexOf(pendingAfterWs2),
      )
    : false;

  assert.ok(ws2Index >= 0, "expected second web_search tool row");
  assert.equal(
    pendingAfterWs2,
    undefined,
    "premature after-tools placeholder should be cleared once the next search preview arrives",
  );
  assert.equal(
    timelineMessages[ws2Index]?.tool?.phase,
    "preview",
    "second search should still be in preview",
  );
  assert.equal(
    showThinking,
    false,
    "Thinking placeholder must not show while a search tool is shimmering",
  );

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "streaming-tool-preview",
      toolCallId: "ws_2",
      toolName: "web_search",
      argumentsJson: JSON.stringify({ query: "DeepSeek V4 Pro architecture", status: "completed" }),
    },
  ]);

  const afterTerminalMessages = harness.timeline.toMessages();
  const lastToolIndex = afterTerminalMessages.findLastIndex((message) => message.tool);
  const pendingAfterAllTools = afterTerminalMessages.find(
    (message, index) =>
      index > lastToolIndex &&
      message.role === "assistant" &&
      message.pending &&
      !message.tool &&
      !message.aux?.thinking?.trim(),
  );
  const showThinkingAfterTerminal = pendingAfterAllTools
    ? shouldShowAssistantThinkingCollapsible(
        pendingAfterAllTools,
        { kind: "thinking", statusText: "| Thinking…" },
        afterTerminalMessages,
        afterTerminalMessages.indexOf(pendingAfterAllTools),
      )
    : false;

  assert.ok(pendingAfterAllTools, "expected after-tools placeholder once all searches complete");
  assert.equal(
    showThinkingAfterTerminal,
    true,
    "Thinking placeholder should show after the last search completes",
  );
});

test("shell tool-execution-finished keeps full outputExcerpt without 4k truncation", () => {
  const harness = createHarness();
  harness.pushUser("run build");

  const longBody = `${"line\n".repeat(2_000)}TAIL_MARKER_OK`;
  const shellOutput = JSON.stringify({
    terminal: "POSIX shell (zsh)",
    workspace: "/tmp/ws",
    command: "pnpm run build:renderer",
    exitCode: 0,
    output: longBody,
  });
  assert.ok(shellOutput.length > 4_000);

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "shell-1",
        toolName: "shell",
        request: { name: "shell", command: "pnpm run build:renderer" },
        output: shellOutput,
        failed: false,
      },
    },
  ]);

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "shell-1")?.tool;
  assert.equal(tool?.outputExcerpt, shellOutput);
  assert.equal(tool?.outputExcerpt?.includes("...<truncated>"), false);

  const parsed = JSON.parse(tool?.outputExcerpt ?? "");
  assert.equal(parsed.exitCode, 0);
  assert.ok(String(parsed.output).endsWith("TAIL_MARKER_OK"));
});

test("non-shell tool-execution-finished keeps full output and refreshes full args without truncation", () => {
  const harness = createHarness();
  harness.pushUser("grep big");

  const longOutput = `${"match\n".repeat(2_000)}GREP_TAIL_OK`;
  assert.ok(longOutput.length > 4_000);
  const request = { name: "grep", pattern: "x".repeat(5_000), glob: "*.ts" };

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "grep-1",
      toolName: "grep",
      argumentsJson: JSON.stringify({ pattern: "x" }),
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "grep-1",
        toolName: "grep",
        request,
        output: longOutput,
        failed: false,
      },
    },
  ]);

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "grep-1")?.tool;
  assert.equal(tool?.outputExcerpt, longOutput);
  // Completion always refreshes args from the executed request, not the stale preview excerpt.
  assert.equal(tool?.argsExcerpt, JSON.stringify(request, null, 2));
  assert.equal(tool?.argsExcerpt?.includes("...<truncated>"), false);
});

test("tool-execution-finished bounds a multi-megabyte output excerpt", () => {
  const harness = createHarness();
  harness.pushUser("grep everything");

  const hugeOutput = `GREP_HEAD_OK\n${"match\n".repeat(1_000_000)}GREP_TAIL_OK`;

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "grep-huge",
        toolName: "grep",
        request: { name: "grep", pattern: "match" },
        output: hugeOutput,
        failed: false,
      },
    },
  ]);

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "grep-huge")?.tool;
  const excerpt = tool?.outputExcerpt ?? "";
  assert.ok(Buffer.byteLength(excerpt, "utf8") <= 64 * 1024);
  assert.ok(excerpt.startsWith("GREP_HEAD_OK\n"));
  assert.ok(excerpt.endsWith("GREP_TAIL_OK"));
  assert.match(excerpt, /\[… \d+ bytes omitted …\]/u);
});

test("tool-execution-output-chunk keeps a long streamed excerpt bounded", () => {
  const harness = createHarness();
  harness.pushUser("stream a long build");
  const request = { name: "shell", command: "pnpm run build" };

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "tool-call-started", toolCallId: "shell-long", toolName: "shell", request },
  ]);
  for (let index = 0; index < 300; index += 1) {
    harness.orchestrator.applyRuntimeHostEvents([
      {
        kind: "tool-execution-output-chunk",
        toolCallId: "shell-long",
        toolName: "shell",
        request,
        chunk: `step-${index}\n`.repeat(200),
      },
    ]);
  }

  const tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "shell-long")?.tool;
  const excerpt = tool?.outputExcerpt ?? "";
  assert.ok(Buffer.byteLength(excerpt, "utf8") <= 64 * 1024);
  assert.ok(excerpt.startsWith("step-0\n"));
  assert.ok(excerpt.endsWith("step-299\n"));
  assert.equal(excerpt.match(/bytes omitted/gu)?.length, 1);
});

test("shell tool-execution-output-chunk appends while phase stays running", () => {
  const harness = createHarness();
  harness.pushUser("stream lint");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "shell-stream-1",
      toolName: "shell",
      request: { name: "shell", command: "pnpm run lint" },
    },
  ]);

  let tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "shell-stream-1")?.tool;
  assert.equal(tool?.phase, "running");
  assert.equal(tool?.outputExcerpt, undefined);

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-execution-output-chunk",
      toolCallId: "shell-stream-1",
      toolName: "shell",
      request: { name: "shell", command: "pnpm run lint" },
      chunk: "line1\n",
    },
    {
      kind: "tool-execution-output-chunk",
      toolCallId: "shell-stream-1",
      toolName: "shell",
      request: { name: "shell", command: "pnpm run lint" },
      chunk: "line2\n",
    },
  ]);

  tool = harness.timeline
    .toMessages()
    .find((message) => message.tool?.toolCallId === "shell-stream-1")?.tool;
  assert.equal(tool?.phase, "running");
  assert.equal(tool?.outputExcerpt, "line1\nline2\n");
});
