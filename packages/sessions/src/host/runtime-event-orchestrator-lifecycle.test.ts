import assert from "node:assert/strict";
import { test, vi } from "vitest";

import type {
  ExecuteToolRequest,
  RuntimePendingApproval,
  RuntimePendingQuestions,
} from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";

import { shouldShowAssistantThinkingCollapsible } from "../lib/conversation-thinking-ui.js";
import { buildVisibleMessageSnapshots } from "./message-snapshots.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import { mapPendingToolApproval } from "./snapshot-mappers.js";
import {
  DesktopRuntimeEventOrchestrator,
  type DesktopRuntimeEventOrchestratorOptions,
} from "./runtime-event-orchestrator.js";

// The runtime emits Code Mode requests in addition to the host tool union.
function execute(code: string) {
  const request: ExecuteToolRequest = { name: "execute", code };
  return request as unknown as DesktopToolRequest;
}

function createHarness(
  options: {
    runtime?: Record<string, unknown>;
    orchestrator?: Partial<DesktopRuntimeEventOrchestratorOptions>;
  } = {},
) {
  let nextId = 1;
  const timeline = new DesktopMessageTimeline({ allocateMessageId: () => nextId++ });
  const runtime = { isBusy: () => true, ...options.runtime };
  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () => runtime as ReturnType<DesktopRuntimeEventOrchestratorOptions["runtime"]>,
    messageTimeline: () => timeline,
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    syncChildArchives: () => {},
    dispatchExtensionEvent: () => {},
    ...options.orchestrator,
  });
  return {
    orchestrator,
    timeline,
    tool: (id: string) =>
      timeline.toMessages().find((message) => message.tool?.toolCallId === id)?.tool,
  };
}

test("keeps delay timing metadata through completion and cancellation", () => {
  const { orchestrator, tool } = createHarness();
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
  assert.equal(tool("delay-clock")?.phase, "running");
  assert.deepEqual(tool("delay-clock")?.delay, delay);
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
  assert.equal(tool("delay-clock")?.phase, "failed");
  assert.equal(tool("delay-clock")?.delay?.elapsedMs, 1250);
});

test("an active Subagent does not hide independent parent tools or assistant text", () => {
  const { orchestrator, timeline, tool } = createHarness();
  timeline.beginUserTurn("Delegate research and inspect a separate file.");
  orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "child",
      toolName: "execute",
      request: execute(
        'return tools.spirit.create_thread({ kind: "subagent", message: "Research." })',
      ),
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
  assert.equal(tool("child")?.phase, "running");
  assert.equal(tool("parent-read")?.phase, "succeeded");
  assert(
    timeline.toMessages().some((message) => message.content === "Parent continues independently."),
  );
});

function rowToken(message: ConversationMessageSnapshot) {
  if (message.role === "user") return "user";
  if (message.tool) return `tool:${message.tool.toolCallId}`;
  if (message.aux?.thinking) return `thinking:${message.aux.thinking}`;
  if (message.pending) return "pending-assistant";
  return `assistant:${message.content}`;
}

function visibleRowTokens(
  messages: ConversationMessageSnapshot[],
  livePendingAux?: PendingAssistantAux,
) {
  return buildVisibleMessageSnapshots({
    messages,
    livePendingAux,
    rewindableMessageIds: new Set(),
  }).map(rowToken);
}

const backgroundTask = {
  version: 1,
  id: "task_0123456789ab",
  ownerSessionId: "fixture",
  runtimeId: "main",
  toolCallId: "call-exec",
  kind: "execute",
  input: 'console.log("done")',
  argumentsJson: JSON.stringify({ code: 'console.log("done")' }),
  owner: { id: "fixture", pid: 1 },
  status: "running",
  background: true,
  outputPath: "/data/sessions/fixture/tasks/execute-task_0123456789ab.log",
  startedAtUnixMs: 1,
  updatedAtUnixMs: 2,
  elapsedMs: 1,
} as const;

test("background completion shows Thinking before the first reasoning token", () => {
  const expectLiveReasoningPlaceholder = vi.fn();
  const harness = createHarness({ runtime: { expectLiveReasoningPlaceholder } });
  const task = {
    ...backgroundTask,
    status: "completed",
    endedAtUnixMs: 2,
    terminalEventId: "task_0123456789ab:completed",
    exitCode: 0,
  } as const;
  harness.timeline.beginUserTurn("Start the task");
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
  } as const;
  harness.orchestrator.applyRuntimeHostEvents([notice, notice]);
  const timelineMessages = harness.timeline.toMessages();
  assert.ok(expectLiveReasoningPlaceholder.mock.calls.length);
  const pendingAux = { kind: "thinking", statusText: "| Thinking…" } as const;
  const rows = [
    "user",
    "assistant:The task is running.",
    "tool:task-notice:task_0123456789ab:completed",
  ];
  assert.deepEqual(visibleRowTokens(timelineMessages, pendingAux), [...rows, "pending-assistant"]);
  assert.deepEqual(visibleRowTokens(timelineMessages), rows);
  const pending = timelineMessages.at(-1)!;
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
  const tool = timelineMessages.at(-2)?.tool;
  assert.equal(tool?.phase, "succeeded");
  assert.equal(tool?.backgroundTaskOutput?.text, "done\n");
  assert.equal(tool?.taskNotification?.eventId, task.terminalEventId);
});

test("detached output updates the original card without restarting its shimmer", () => {
  const harness = createHarness();
  const task = backgroundTask;
  harness.timeline.beginUserTurn("Run a task");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: task.toolCallId,
        toolName: task.kind,
        request: execute(task.input),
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
  assert.equal(tool?.phase, "succeeded");
  assert.equal(tool?.backgroundTaskOutput?.text, "first\nnext\n");
  assert.equal(tool?.outputExcerpt, "Background task metadata");
});

test("abort preemptive thinking finalize ignores duplicate deferred after-stream finalize event", () => {
  const harness = createHarness();
  const thinking = "The user just sent random typing.";
  harness.timeline.beginUserTurn("enn");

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
  let segment: "initial" | "continuation" = "initial";
  const harness = createHarness({ orchestrator: { takeNextAssistantSegmentKind: () => segment } });
  harness.timeline.beginUserTurn("inspect this file");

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

  segment = "continuation";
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

test("places deferred thinking before the first and subsequent tool previews", () => {
  const { timeline, orchestrator } = createHarness();
  timeline.beginUserTurn("run diagnostics");
  orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "Checking the file." },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Find the file.",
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
      text: "Check diagnostics.",
      placement: "after-stream",
    },
    {
      kind: "streaming-tool-preview",
      toolCallId: "diag-1",
      toolName: "get_diagnostics",
      argumentsJson: '{"paths":["a.ts"]}',
    },
  ]);
  assert.deepEqual(visibleRowTokens(timeline.toMessages()), [
    "user",
    "thinking:Find the file.",
    "assistant:Checking the file.",
    "tool:glob-1",
    "thinking:Check diagnostics.",
    "tool:diag-1",
  ]);
});

test("keeps thinking on the streaming body and splits it once at completion", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("hi");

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
  harness.orchestrator.applyCompletedTurnResult({
    kind: "completed",
    assistantText: "Hello!",
    toolExecutions: [],
    requestTrace: [],
    compactions: [],
    state: {},
  });
  assert.ok(Number.isFinite(Date.parse(harness.timeline.toMessages().at(-1)!.turnCompletedAt!)));

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:Planning the greeting.",
    "assistant:Hello!",
  ]);
});

test("empty assistant turn flushes deferred after-stream thinking on consumeCompletedTurnResult", () => {
  const harness = createHarness({
    runtime: {
      takeCompletedTurnResult: () => ({ kind: "completed", assistantText: "", toolExecutions: [] }),
    },
  });
  harness.timeline.beginUserTurn("hi");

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

  harness.orchestrator.consumeCompletedTurnResult();

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:Only thinking, no body.",
  ]);
});

test("tool previews keep live and finalized thinking above the tool card without duplicates", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("read README.md");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "streaming-tool-preview",
      toolCallId: "call-1",
      toolName: "execute",
      argumentsJson: '{"code":"await tools.read_file({ path: \\"README.md\\" })"}',
    },
    { kind: "update-pending-assistant-thinking", text: "Need to inspect README.md first." },
  ]);

  assert.deepEqual(visibleRowTokens(harness.timeline.toMessages()), [
    "user",
    "thinking:Need to inspect README.md first.",
    "tool:call-1",
  ]);

  const previewTool = harness.tool("call-1");
  assert.equal(previewTool?.phase, "preview");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-call-started",
      toolCallId: "call-1",
      toolName: "execute",
      request: execute('await tools.read_file({ path: "README.md" })'),
    },
    { kind: "assistant-thinking-segment-finalized", text: "Need to inspect README.md first." },
  ]);

  assert.deepEqual(visibleRowTokens(harness.timeline.toMessages()), [
    "user",
    "thinking:Need to inspect README.md first.",
    "tool:call-1",
  ]);

  const runningTool = harness.tool("call-1");
  assert.equal(runningTool?.phase, "running");
  assert.equal(runningTool?.headlineDetail, 'await tools.read_file({ path: "README.md" })');
});

test("tool previews do not clone the first thinking block when multiple tool previews arrive", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("parallel tools");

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
    messages.filter((message) => message.tool).map((message) => message.tool?.toolCallId),
    ["call-1", "call-2"],
  );
});

test("inter-tool thinking finalizes before the next provider builtin tool card", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("search and run code");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Plan web search.",
      placement: undefined,
    },
    {
      kind: "provider-tool",
      id: "ws_1",
      name: "web_search",
      phase: "done",
      input: { query: "Spirit architecture" },
    },
    { kind: "update-pending-assistant-thinking", text: "Need to run a quick computation next." },
    {
      kind: "assistant-thinking-segment-finalized",
      text: "Need to run a quick computation next.",
      placement: "before-next-tool",
    },
    {
      kind: "provider-tool",
      id: "ci_1",
      name: "code_interpreter",
      phase: "done",
      input: { code: "print(1+1)" },
    },
  ]);

  assert.deepEqual(harness.timeline.toMessages().map(rowToken), [
    "user",
    "thinking:Plan web search.",
    "tool:ws_1",
    "thinking:Need to run a quick computation next.",
    "tool:ci_1",
    "pending-assistant",
  ]);
});

test("typed provider-tool events stream live detail and transition cleanly across phases", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("search docs");
  const searchHeadlines = {
    "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
    "zh-Hans-CN": { default: "搜索" },
  };

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "provider-tool",
      id: "ws_1",
      name: "web_search",
      headlines: searchHeadlines,
      phase: "start",
      argumentsJson: '{"query":"spir',
      detail: "spir",
    },
  ]);

  const partialTool = harness.tool("ws_1");
  assert.equal(partialTool?.phase, "running");
  assert.deepEqual(partialTool?.toolCardHeadlines, searchHeadlines);
  assert.equal(partialTool?.headlineDetail, "spir");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "provider-tool",
      id: "ws_1",
      name: "web_search",
      headlines: searchHeadlines,
      phase: "start",
      input: { query: "spirit docs" },
      detail: "spirit docs",
    },
  ]);

  const inProgressTool = harness.tool("ws_1");
  assert.equal(inProgressTool?.phase, "running");
  assert.equal(inProgressTool?.headlineDetail, "spirit docs");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "provider-tool",
      id: "ws_1",
      name: "web_search",
      headlines: searchHeadlines,
      phase: "done",
      input: { query: "spirit docs" },
      output: "1. https://spirit.dev/",
      detail: "spirit docs",
    },
  ]);

  const completedTool = harness.tool("ws_1");
  assert.equal(completedTool?.phase, "succeeded");
  assert.equal(completedTool?.headlineDetail, "spirit docs");
  assert.equal(completedTool?.outputExcerpt, "1. https://spirit.dev/");

  harness.orchestrator.applyRuntimeHostEvents([
    {
      kind: "provider-tool",
      id: "ws_2",
      name: "web_search",
      headlines: searchHeadlines,
      phase: "error",
      detail: "status",
      output: "Search quota exceeded",
    },
  ]);
  const failedTool = harness.tool("ws_2");
  assert.equal(failedTool?.phase, "failed");
  assert.equal(failedTool?.headlineDetail, "status");
  assert.deepEqual(failedTool?.toolCardHeadlines, searchHeadlines);
});

test("preserves a nested provider tool's parent, headlines and arguments through completion", () => {
  const { timeline, orchestrator, tool } = createHarness();
  const argumentsJson = '{"query":"Release V4"}';
  const call = { toolCallId: "exec-provider#cm1", toolName: "web_search" };
  const request = { name: call.toolName, argumentsJson } as unknown as DesktopToolRequest;
  const headlines = {
    "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
  };
  const hostUi = { providerTool: { headlines } };
  timeline.beginUserTurn("search release notes");
  orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "exec-provider",
      toolName: "execute",
      request: execute('await tools.web_search({ query: "Release V4" })'),
    },
    { kind: "tool-call-started", ...call, request, parentToolCallId: "exec-provider" },
    { kind: "tool-execution-ui-updated", ...call, argumentsJson, hostUi },
  ]);
  const running = tool(call.toolCallId);
  assert.equal(running?.phase, "running");
  assert.equal(running?.parentToolCallId, "exec-provider");
  assert.deepEqual(running?.toolCardHeadlines, headlines);

  orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-execution-finished",
      execution: { ...call, request, output: "1. https://example.invalid/", failed: false, hostUi },
    },
  ]);
  const completed = tool(call.toolCallId);
  assert.equal(completed?.phase, "succeeded");
  assert.equal(completed?.parentToolCallId, "exec-provider");
  assert.deepEqual(completed?.toolCardHeadlines, headlines);
  assert.equal(completed?.suppressExpand, undefined);
  assert.deepEqual(JSON.parse(completed!.argsExcerpt!), { query: "Release V4" });
  assert.equal(completed?.outputExcerpt, "1. https://example.invalid/");
});

test("failed llm turn reuses streamed error text instead of duplicating assistant rows", () => {
  const harness = createHarness();
  const error = "Insufficient Balance";
  harness.timeline.beginUserTurn("hello");

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "replace-pending-assistant", text: error },
    { kind: "assistant-response-completed" },
  ]);
  harness.orchestrator.applyCompletedTurnResult({
    kind: "failed",
    error,
    requestTrace: [],
    toolExecutions: [],
    compactions: [],
  });
  const messages = harness.timeline.toMessages();
  assert.deepEqual(messages.map(rowToken), ["user", `assistant:${error}`]);
  assert.ok(messages.at(-1)?.aux?.turnError);
  assert.ok(Number.isFinite(Date.parse(messages.at(-1)!.turnCompletedAt!)));
});

test.each([true, false])(
  "keeps cached usage only while a catalog refresh is possible (%s)",
  (available) => {
    const activeModel = { name: "demo-model", providerId: "demo-provider" };
    const usage = { inputTokens: 2000, outputTokens: 0, totalTokens: 2000 };
    const refresh = vi.fn();
    const update = vi.fn();
    const { orchestrator } = createHarness({
      orchestrator: {
        resolveActiveModel: () => activeModel,
        supportsCatalogRefresh: () => available,
        setContextUsage: update,
        refreshContextUsageCatalog: refresh,
      },
    });
    orchestrator.applyRuntimeHostEvents([{ kind: "context-usage-updated", usage }]);
    assert.deepEqual(refresh.mock.calls, available ? [[{ usage, activeModel }]] : []);
    assert.deepEqual(update.mock.calls, available ? [] : [[undefined]]);
  },
);

function timelineToolRows(harness: ReturnType<typeof createHarness>) {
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

test("a hook preserves the MCP preview and requested run level on the card and timeline", () => {
  const approval = {
    requestId: "req-1",
    toolCallId: "call-1",
    toolName: "schedule",
    // Runtime MCP calls extend the host tool union.
    request: {
      kind: "mcpTool",
      name: "tasks/schedule",
      server: "tasks",
      displayName: "Tasks",
      toolName: "schedule",
      arguments: {},
    } as unknown as DesktopToolRequest,
    prompt: {
      kind: "hook",
      message: "  Check the schedule.  ",
      request: {
        kind: "mcp_access",
        server: "tasks",
        title: "Schedule a daily review?",
        body: "Summarize recent changes.",
        notificationBody: "Review requested.",
        requestedApprovalLevel: "bypass-approval",
      },
    },
  } satisfies RuntimePendingApproval<DesktopToolRequest>;
  assert.deepEqual(mapPendingToolApproval(approval), {
    requestId: "req-1",
    toolName: "Schedule a daily review?",
    prompt: "Summarize recent changes.",
    hookMessage: "Check the schedule.",
    requestedApprovalLevel: "bypass-approval",
  });
  const harness = createHarness({
    runtime: {
      currentPendingApproval: () => approval,
      currentPendingQuestions: () => undefined,
    },
  });
  harness.timeline.beginUserTurn("Schedule a review");
  harness.orchestrator.syncPendingToolStates();
  assert.deepEqual(harness.tool("call-1")?.detailLines, [
    "Check the schedule.",
    "Summarize recent changes.",
    i18n.t("composer.approvalBypass"),
  ]);
});

test("an unclassified operation retains its input and cannot inherit a native permission grant", () => {
  const approval = mapPendingToolApproval({
    requestId: "pending",
    toolName: "external",
    request: {
      name: "external",
      title: "Inspect project",
      hookMessage: "Review access to private files.",
      method: "execute",
      input: { scope: "project" },
    },
    prompt: { kind: "hook", message: "Inspect project" },
    rememberTarget: { kind: "shell", command: "inspect" },
  });
  assert.deepEqual(approval, {
    requestId: "pending",
    toolName: "Inspect project",
    oneTimeOnly: true,
    hookMessage: "Review access to private files.",
    prompt: "",
    toolCallArgumentsJson: JSON.stringify({ scope: "project" }, null, 2),
  });
});

test("a native card keeps its localized presentation through approval without changing the prompt", () => {
  const request = {
    name: "external",
    title: "Inspect project",
    method: "inspect",
    input: { scope: "project" },
  };
  const call = {
    toolCallId: "inspect",
    toolName: "external",
    request: request as unknown as DesktopToolRequest,
  };
  const headlines = { "en-US": { default: "Inspect", running: "Inspecting" } };
  let pendingApproval: RuntimePendingApproval<DesktopToolRequest> | undefined;
  const { timeline, orchestrator, tool } = createHarness({
    runtime: {
      currentPendingApproval: () => pendingApproval,
      currentPendingQuestions: () => undefined,
    },
  });
  timeline.beginUserTurn("Inspect the project");
  orchestrator.applyRuntimeHostEvents([
    {
      kind: "tool-call-started",
      ...call,
      hostUi: { providerTool: { headlines, detail: "docs" } },
    },
  ]);
  pendingApproval = {
    requestId: "req",
    ...call,
    prompt: { kind: "hook", message: request.title },
  };
  orchestrator.syncPendingToolStates();
  const pending = tool(call.toolCallId);
  assert.equal(pending?.phase, "pending-approval");
  assert.equal(pending?.headline, "Inspect");
  assert.equal(pending?.headlineDetail, "docs");
  assert.deepEqual(pending?.toolCardHeadlines, headlines);
  assert.deepEqual(pending?.detailLines, [request.title]);
  assert.deepEqual(JSON.parse(pending!.argsExcerpt!), request.input);
  assert.equal(mapPendingToolApproval(pendingApproval).toolName, request.title);
  const localized = mapPendingToolApproval({
    ...pendingApproval,
    hostUi: { providerTool: { headlines } },
  });
  assert.equal(localized.toolName, "Inspect");
  assert.equal(localized.primaryText, request.title);
  assert.equal(localized.oneTimeOnly, true);
  assert.deepEqual(JSON.parse(localized.toolCallArgumentsJson!), request.input);

  pendingApproval = undefined;
  orchestrator.applyRuntimeHostEvents([
    { kind: "approval-resolved", ...call, decisionKind: "allow" },
  ]);
  const running = tool(call.toolCallId);
  assert.equal(running?.phase, "running");
  assert.equal(running?.headline, "Inspecting");
  assert.equal(running?.headlineDetail, "docs");
  assert.deepEqual(running?.toolCardHeadlines, headlines);
  assert.deepEqual(running?.detailLines, []);
});

test("Code Mode inner calls keep their execute parent link through approval and completion", () => {
  let pendingApproval: RuntimePendingApproval<DesktopToolRequest> | undefined;
  let pendingQuestions: RuntimePendingQuestions<DesktopToolRequest> | undefined;
  const harness = createHarness({
    runtime: {
      currentPendingApproval: () => pendingApproval,
      currentPendingQuestions: () => pendingQuestions,
    },
  });
  const createCall = {
    toolCallId: "call-exec-1#cm1",
    toolName: "create_file",
    request: { name: "create_file", path: "demo.txt", content: "hi" },
  } as const;
  harness.timeline.beginUserTurn("create a file via execute");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-1",
      toolName: "execute",
      request: execute('await tools.create_file({ path: "demo.txt", content: "hi" })'),
    },
    {
      kind: "tool-call-started",
      ...createCall,
      parentToolCallId: "call-exec-1",
    },
  ]);

  pendingApproval = {
    requestId: "req-cm-1",
    ...createCall,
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
      ...createCall,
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
        ...createCall,
        output: '{"action":"create_file","path":"demo.txt","chars":2}',
        failed: false,
      },
    },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-1#cm2",
      toolName: "ask_questions",
      request: { name: "ask_questions", questions: [] },
      parentToolCallId: "call-exec-1",
    },
  ]);
  pendingQuestions = {
    requestId: "req-cm-q1",
    toolCallId: "call-exec-1#cm2",
    toolName: "ask_questions",
    request: { name: "ask_questions", questions: [] },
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
  harness.timeline.beginUserTurn("scan in the background");
  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-bg",
      toolName: "execute",
      request: execute("await tools.ls({})"),
    },
    {
      kind: "tool-call-started",
      toolCallId: "call-exec-bg#cm1",
      toolName: "ls",
      request: { name: "ls", path: "." },
      parentToolCallId: "call-exec-bg",
    },
  ]);
  harness.timeline.beginUserTurn("what else?");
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

test("preserves a complete shell result within the excerpt budget", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("run build");

  const longBody = `${"line\n".repeat(2_000)}TAIL_MARKER_OK`;
  const shellOutput = JSON.stringify({
    terminal: "POSIX shell (zsh)",
    workspace: "/tmp/ws",
    command: "pnpm run build:renderer",
    exitCode: 0,
    output: longBody,
  });

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "shell-1",
        toolName: "shell",
        request: { name: "shell", command: "pnpm run build:renderer", reason: "Build" },
        output: shellOutput,
        failed: false,
      },
    },
  ]);

  const tool = harness.tool("shell-1");
  assert.equal(tool?.outputExcerpt, shellOutput);
});

test("non-shell tool-execution-finished keeps full output and refreshes full args without truncation", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("grep big");

  const longOutput = `${"match\n".repeat(2_000)}GREP_TAIL_OK`;
  const request = { name: "grep", pattern: "x".repeat(5_000), glob: "*.ts" } as const;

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

  const tool = harness.tool("grep-1");
  assert.equal(tool?.outputExcerpt, longOutput);
  assert.deepEqual(JSON.parse(tool!.argsExcerpt!), request);
});

test("bounds a completed tool output excerpt", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("grep everything");

  const hugeOutput = `GREP_HEAD_OK\n${"match\n".repeat(20_000)}GREP_TAIL_OK`;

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

  const tool = harness.tool("grep-huge");
  const excerpt = tool?.outputExcerpt ?? "";
  assert.ok(Buffer.byteLength(excerpt, "utf8") <= 64 * 1024);
  assert.ok(excerpt.startsWith("GREP_HEAD_OK\n"));
  assert.ok(excerpt.endsWith("GREP_TAIL_OK"));
  assert.match(excerpt, /\[… \d+ bytes omitted …\]/u);
});

test("tool-execution-output-chunk keeps a long streamed excerpt bounded", () => {
  const harness = createHarness();
  harness.timeline.beginUserTurn("stream a long build");
  const request = { name: "shell", command: "pnpm run build", reason: "Build" } as const;

  harness.orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    { kind: "tool-call-started", toolCallId: "shell-long", toolName: "shell", request },
  ]);
  for (let index = 0; index < 4; index += 1) {
    harness.orchestrator.applyRuntimeHostEvents([
      {
        kind: "tool-execution-output-chunk",
        toolCallId: "shell-long",
        toolName: "shell",
        request,
        chunk: `step-${index}\n`.repeat(5_000),
      },
    ]);
  }

  const tool = harness.tool("shell-long");
  const excerpt = tool?.outputExcerpt ?? "";
  assert.ok(Buffer.byteLength(excerpt, "utf8") <= 64 * 1024);
  assert.ok(excerpt.startsWith("step-0\n"));
  assert.ok(excerpt.endsWith("step-3\n"));
  assert.equal(excerpt.match(/bytes omitted/gu)?.length, 1);
});
