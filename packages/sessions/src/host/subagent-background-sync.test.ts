import assert from "node:assert/strict";
import { test } from "vitest";

import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

import { shouldShowAssistantThinkingCollapsible } from "../lib/conversation-thinking-ui.js";
import { syncSubagentToolStreamingOutput } from "./conversation-continuation.js";
import { DesktopMessageTimeline } from "./message-timeline.js";

function createHarness(
  tool: ToolBlockSnapshot,
  { includeParentTool = false }: { includeParentTool?: boolean } = {},
) {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn("Delegate research");
  timeline.upsertToolMessage("delegate", tool);
  if (includeParentTool) {
    timeline.upsertToolMessage("parent-read", {
      toolCallId: "parent-read",
      toolName: "read_file",
      phase: "succeeded",
      headline: "Read",
      headlineDetail: "note.txt",
      detailLines: [],
    });
  }
  const child = {
    summary: {
      sessionId: "child",
      parentToolCallId: "delegate",
      title: "Research",
      status: "running",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
      latestMessage: "Child progress",
    },
    llmHistory: [{ role: "assistant", content: "Child progress" }],
  };
  let toArchiveCalls = 0;
  const bundle: any = {
    runtime: {
      isBusy: () => true,
      childSessionArchives: () => [child],
      toArchive: () => {
        toArchiveCalls += 1;
        return { llmHistory: [], subagentSessions: [child] };
      },
    },
    messages: timeline.toMessages(),
    messageTimeline: timeline,
    archiveHistory: [],
    archiveSubagentSessions: [],
  };
  const ctx: any = {
    activeBundle: () => bundle,
    activeSessionId: () => "session",
  };
  return {
    timeline,
    bundle,
    child,
    toArchiveCalls: () => toArchiveCalls,
    sync: () => syncSubagentToolStreamingOutput(ctx, bundle),
    tool: () => timeline.toMessages().find((message) => message.tool)?.tool,
    parentTool: () =>
      timeline.toMessages().find((message) => message.tool?.toolCallId === "parent-read")?.tool,
  };
}

const baseTool: ToolBlockSnapshot = {
  toolCallId: "delegate",
  toolName: "subagent",
  phase: "running",
  headline: "Subagent running",
  headlineDetail: "Research",
  detailLines: [],
  argsExcerpt: '{"prompt":"Research"}',
};

test("a returned background Subagent stays terminal and does not suppress empty Thinking", () => {
  const harness = createHarness(
    {
      ...baseTool,
      phase: "succeeded",
      headline: "Subagent done",
      outputExcerpt: "Background task metadata",
      backgroundTask: {
        id: "task_1",
        toolCallId: "delegate",
        kind: "subagent",
        status: "running",
        background: true,
      } as any,
      backgroundTaskOutput: { text: "Partial output", truncated: false },
    },
    { includeParentTool: true },
  );

  harness.sync();

  const tool = harness.tool()!;
  const messages: ConversationMessageSnapshot[] = [
    ...harness.timeline.toMessages(),
    { id: 1000, role: "assistant", content: "", pending: true },
  ];
  const pending = messages.at(-1)!;
  const showsThinking = shouldShowAssistantThinkingCollapsible(
    pending,
    { kind: "thinking", statusText: "| Thinking…" },
    messages,
    messages.length - 1,
  );
  assert.deepEqual(
    {
      phase: tool.phase,
      outputExcerpt: tool.outputExcerpt,
      parentReadPhase: harness.parentTool()?.phase,
      showsThinking,
    },
    {
      phase: "succeeded",
      outputExcerpt: "Background task metadata",
      parentReadPhase: "succeeded",
      showsThinking: true,
    },
  );
});

test("a foreground Subagent keeps its existing streaming phase and output sync without calling toArchive", () => {
  const harness = createHarness(baseTool);

  harness.sync();

  const tool = harness.tool()!;
  assert.equal(tool.phase, "running");
  assert.equal(tool.outputExcerpt, "Child progress");
  assert.equal(harness.toArchiveCalls(), 0);

  // Repeated ticks with unchanged streaming text must not bump timeline revision.
  const revAfterFirstSync = harness.timeline.revision();
  harness.sync();
  harness.sync();
  assert.equal(harness.timeline.revision(), revAfterFirstSync);
  assert.equal(harness.toArchiveCalls(), 0);

  // Updating child streaming text re-syncs once.
  harness.child.llmHistory.push({ role: "assistant", content: "Updated child progress" });
  harness.sync();
  assert.equal(harness.tool()?.outputExcerpt, "Updated child progress");
  assert.equal(harness.timeline.revision(), revAfterFirstSync + 1);
  assert.equal(harness.toArchiveCalls(), 0);
});

test("a completed foreground Subagent stays terminal while its child archive is still running", () => {
  const harness = createHarness({
    ...baseTool,
    phase: "succeeded",
    headline: "Subagent done",
    outputExcerpt: "Final child response",
  });

  harness.sync();

  const tool = harness.tool()!;
  assert.equal(tool.phase, "succeeded");
  assert.equal(tool.outputExcerpt, "Final child response");
});

test("in-flight inner subagent does not purge concurrent sibling inner tool rows", () => {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn("Inspect files and delegate in parallel");
  timeline.upsertToolMessage("exec-1", {
    toolCallId: "exec-1",
    toolName: "execute",
    phase: "running",
    headline: "Executing",
    detailLines: [],
  });
  timeline.upsertToolMessage("exec-1#cm1", {
    ...baseTool,
    toolCallId: "exec-1#cm1",
    parentToolCallId: "exec-1",
  });
  timeline.upsertToolMessage("exec-1#cm2", {
    toolCallId: "exec-1#cm2",
    toolName: "read_file",
    parentToolCallId: "exec-1",
    phase: "running",
    headline: "Reading",
    headlineDetail: "README.md",
    detailLines: [],
  });

  const child = {
    summary: {
      sessionId: "child-cm",
      parentToolCallId: "exec-1#cm1",
      title: "Research",
      status: "running",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
      latestMessage: "Scanning repo",
    },
    llmHistory: [{ role: "assistant", content: "Scanning repo" }],
  };
  const bundle: any = {
    runtime: {
      isBusy: () => true,
      childSessionArchives: () => [child],
      toArchive: () => {
        throw new Error("toArchive should not be called during streaming sync");
      },
    },
    messages: timeline.toMessages(),
    messageTimeline: timeline,
    archiveHistory: [],
    archiveSubagentSessions: [],
  };
  const ctx: any = {
    activeBundle: () => bundle,
    activeSessionId: () => "session",
  };

  syncSubagentToolStreamingOutput(ctx, bundle);

  const tools = timeline
    .toMessages()
    .filter((message) => message.tool)
    .map((message) => ({
      toolCallId: message.tool!.toolCallId,
      toolName: message.tool!.toolName,
      parentToolCallId: message.tool!.parentToolCallId,
      outputExcerpt: message.tool!.outputExcerpt,
    }));
  assert.deepEqual(tools, [
    {
      toolCallId: "exec-1",
      toolName: "execute",
      parentToolCallId: undefined,
      outputExcerpt: undefined,
    },
    {
      toolCallId: "exec-1#cm1",
      toolName: "subagent",
      parentToolCallId: "exec-1",
      outputExcerpt: "Scanning repo",
    },
    {
      toolCallId: "exec-1#cm2",
      toolName: "read_file",
      parentToolCallId: "exec-1",
      outputExcerpt: undefined,
    },
  ]);
});
