import { describe, expect, it } from "vitest";
import { createLlmMessageContentFromText } from "@spiritagent/agent-core";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import { normalizeTimelineSnapshotForPersistence } from "./chat-schema.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import { projectConversationMessagesFromSession } from "./timeline-projection.js";

function persistedTimelineTurns(messages: ConversationMessageSnapshot[]) {
  let nextMessageId = messages.reduce((max, msg) => Math.max(max, msg.id), 0) + 1;
  const timeline = DesktopMessageTimeline.fromMessages(messages, {
    allocateMessageId: () => nextMessageId++,
    reserveMessageId: (messageId) => {
      if (messageId >= nextMessageId) {
        nextMessageId = messageId + 1;
      }
    },
  });
  return normalizeTimelineSnapshotForPersistence(timeline.snapshot());
}

describe("timeline-projection", () => {
  it("hydrates stored timeline messages while preserving message ids, tool metadata, and aux", () => {
    const turns = persistedTimelineTurns([
      { id: 4, role: "user", content: "Inspect file", pending: false },
      {
        id: 7,
        role: "assistant",
        content: "",
        tool: {
          toolCallId: "call-1",
          parentToolCallId: "exec-1",
          toolName: "read_file",
          providerToolLabel: "Custom Reader",
          phase: "succeeded",
          headline: "src/app.ts",
          detailLines: ["lines 1..20"],
        },
        pending: false,
      },
      {
        id: 9,
        role: "assistant",
        content: "Looks healthy.",
        aux: {
          thinking: "Checked imports",
          finishTaskNotice: "All done",
        },
        pending: false,
      },
    ]);

    const projected = projectConversationMessagesFromSession({
      timeline: turns,
      llmHistory: [
        { role: "user", content: createLlmMessageContentFromText("Compacted context.") },
      ],
    });

    expect(projected.map((m) => m.id)).toEqual([4, 7, 9]);
    expect(projected[0]?.content).toBe("Inspect file");
    expect(projected[1]?.tool?.parentToolCallId).toBe("exec-1");
    expect(projected[1]?.tool?.providerToolLabel).toBe("Custom Reader");
    expect(projected[2]?.content).toBe("Looks healthy.");
    expect(projected[2]?.aux?.finishTaskNotice).toBe("All done");
  });

  it("replays unacknowledged presentation entries after the stored timeline", () => {
    const turns = persistedTimelineTurns([
      { id: 1, role: "user", content: "First", pending: false },
      { id: 2, role: "assistant", content: "Done.", pending: false },
    ]);

    const projected = projectConversationMessagesFromSession({
      timeline: turns,
      presentationEntries: [
        { kind: "user", text: "Second", sequence: 7 },
        { kind: "runtime", event: { kind: "begin-assistant-response" }, sequence: 8 },
        { kind: "runtime", event: { kind: "assistant-chunk", text: "Working..." }, sequence: 9 },
        { kind: "runtime", event: { kind: "assistant-response-completed" }, sequence: 10 },
      ],
      llmHistory: [],
    });

    expect(projected.map((m) => [m.id, m.role, m.content])).toEqual([
      [1, "user", "First"],
      [2, "assistant", "Done."],
      [3, "user", "Second"],
      [4, "assistant", "Working..."],
    ]);
  });

  it("keeps model-only metadata out of a user message projected from history", () => {
    const text = [
      "<active_skill>Instructions</active_skill>",
      "<mcp_app_context>Context</mcp_app_context>",
      "<user_message_at>2026-12-17T10:00:00Z</user_message_at>",
      "First line",
      "Second line",
    ].join("\n");
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [{ role: "user", content: createLlmMessageContentFromText(text) }],
    });
    expect(projected[0]?.content).toBe("First line\nSecond line");
  });

  it("falls back to llmHistory including shell tool cards when timeline is empty", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [
        { role: "user", content: createLlmMessageContentFromText("Run tests") },
        {
          role: "assistant",
          content: createLlmMessageContentFromText(""),
          toolCalls: [
            { id: "sh-1", name: "shell", argumentsJson: JSON.stringify({ command: "pnpm test" }) },
          ],
        },
        {
          role: "tool",
          toolCallId: "sh-1",
          content: createLlmMessageContentFromText(
            JSON.stringify({ exitCode: 1, stderr: "test failed" }),
          ),
        },
        {
          role: "assistant",
          content: createLlmMessageContentFromText("One test failed."),
          providerState: { thinking: "Analyze stderr" },
        },
      ],
    });

    expect(projected).toHaveLength(3);
    expect(projected[0]?.role).toBe("user");
    expect(projected[1]?.tool?.toolName).toBe("shell");
    expect(projected[1]?.tool?.phase).toBe("failed");
    expect(projected[1]?.tool?.outputExcerpt).toBe("test failed");
    expect(projected[2]?.content).toBe("One test failed.");
    expect(projected[2]?.aux?.thinking).toBe("Analyze stderr");
  });

  it("falls back to llmHistory instead of dropping prior turns when timeline is empty and presentationEntries is non-empty", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      presentationEntries: [
        { kind: "user", text: "Turn 2", sequence: 1 },
        { kind: "runtime", event: { kind: "begin-assistant-response" }, sequence: 2 },
        { kind: "runtime", event: { kind: "assistant-chunk", text: "Reply 2" }, sequence: 3 },
        { kind: "runtime", event: { kind: "assistant-response-completed" }, sequence: 4 },
      ],
      llmHistory: [
        { role: "user", content: createLlmMessageContentFromText("Turn 1") },
        { role: "assistant", content: createLlmMessageContentFromText("Reply 1") },
        { role: "user", content: createLlmMessageContentFromText("Turn 2") },
        { role: "assistant", content: createLlmMessageContentFromText("Reply 2") },
      ],
    });

    expect(projected.map((m) => [m.role, m.content])).toEqual([
      ["user", "Turn 1"],
      ["assistant", "Reply 1"],
      ["user", "Turn 2"],
      ["assistant", "Reply 2"],
    ]);
  });

  it("replays presentationEntries when timeline and llmHistory are both empty", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      presentationEntries: [
        { kind: "user", text: "Streaming turn", sequence: 1 },
        { kind: "runtime", event: { kind: "begin-assistant-response" }, sequence: 2 },
        { kind: "runtime", event: { kind: "assistant-chunk", text: "In progress" }, sequence: 3 },
      ],
      llmHistory: [],
    });

    expect(projected.map((m) => [m.role, m.content])).toEqual([
      ["user", "Streaming turn"],
      ["assistant", "In progress"],
    ]);
  });

  it("marks signal-killed shell results with exitCode null as failed", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [
        { role: "user", content: createLlmMessageContentFromText("Run long command") },
        {
          role: "assistant",
          content: createLlmMessageContentFromText(""),
          toolCalls: [
            {
              id: "sh-kill",
              name: "shell",
              argumentsJson: JSON.stringify({ command: "sleep 99" }),
            },
          ],
        },
        {
          role: "tool",
          toolCallId: "sh-kill",
          content: createLlmMessageContentFromText(
            JSON.stringify({ exitCode: null, stderr: "Terminated by signal" }),
          ),
        },
      ],
    });

    expect(projected).toHaveLength(2);
    expect(projected[1]?.tool?.toolName).toBe("shell");
    expect(projected[1]?.tool?.phase).toBe("failed");
    expect(projected[1]?.tool?.outputExcerpt).toBe("Terminated by signal");
  });

  it("projects canonical BackgroundTaskNotification fields and upserts by toolCallId without duplication", () => {
    const baseTask = {
      version: 1,
      id: "bg-1",
      runtimeId: "main",
      toolCallId: "exec-1",
      kind: "execute",
      input: "const a = 1;\nconsole.log(a);",
      argumentsJson: JSON.stringify({ code: "const a = 1;\nconsole.log(a);" }),
      owner: { id: "owner-1", pid: 1234 },
      ownerSessionId: "sess-1",
      status: "stopped",
      background: true,
      outputPath: "/tmp/bg-1.log",
      startedAtUnixMs: 1000,
      updatedAtUnixMs: 2000,
      elapsedMs: 1000,
      error: "Stopped by user",
      terminalEventId: "evt-bg-1",
    };

    const noticeContent = "Background task stopped.\ntask_id: bg-1";
    const fromHistory = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [{ role: "user", content: createLlmMessageContentFromText(noticeContent) }],
      taskNotifications: [
        {
          task: baseTask,
          content: noticeContent,
          restored: true,
          output: { text: "partial output", truncated: true },
          outputError: "log missing",
        },
      ],
    });

    expect(fromHistory).toHaveLength(1);
    const historyTool = fromHistory[0]?.tool;
    expect(historyTool?.toolCallId).toBe("task-notice:evt-bg-1");
    expect(historyTool?.toolName).toBe("execute");
    expect(historyTool?.phase).toBe("failed");
    expect(historyTool?.headline).toBe("Execute Stopped");
    expect(historyTool?.headlineDetail).toBe("const a = 1; console.log(a);");
    expect(historyTool?.detailLines).toEqual(["Stopped by user"]);
    expect(historyTool?.backgroundTask?.id).toBe("bg-1");
    expect(historyTool?.backgroundTaskOutput).toEqual({
      text: "partial output",
      truncated: true,
    });
    expect(historyTool?.taskNotification).toEqual({
      eventId: "evt-bg-1",
      origin: "background-task",
      restored: true,
      outputError: "log missing",
    });

    // Replaying the same notification twice via presentationEntries upserts instead of duplicating
    const replayed = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [],
      presentationEntries: [
        {
          kind: "runtime",
          sequence: 1,
          event: {
            kind: "background-task-notification",
            task: { ...baseTask, status: "interrupted", error: undefined },
            content: noticeContent,
            restored: false,
            output: { text: "v1", truncated: false },
          },
        },
        {
          kind: "runtime",
          sequence: 2,
          event: {
            kind: "background-task-notification",
            task: { ...baseTask, status: "completed", error: undefined },
            content: noticeContent,
            restored: false,
            output: { text: "v2", truncated: false },
          },
        },
      ],
    });

    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.tool?.toolCallId).toBe("task-notice:evt-bg-1");
    expect(replayed[0]?.tool?.phase).toBe("succeeded");
    expect(replayed[0]?.tool?.headline).toBe("Execute Completed");
    expect(replayed[0]?.tool?.backgroundTaskOutput).toEqual({ text: "v2", truncated: false });
  });

  it("preserves parentToolCallId on tool-execution-finished and handles providerTool.suppressExpand", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [],
      presentationEntries: [
        {
          kind: "runtime",
          sequence: 1,
          event: {
            kind: "tool-call-started",
            toolCallId: "inner-1",
            parentToolCallId: "outer-exec-1",
            toolName: "read_file",
            request: { path: "src/index.ts" },
          },
        },
        {
          kind: "runtime",
          sequence: 2,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "inner-1",
              toolName: "read_file",
              request: { path: "src/index.ts" },
              output: "export const ok = true;",
              failed: false,
              hostUi: {
                providerTool: { label: "Provider Reader", suppressExpand: true },
              },
            },
          },
        },
        {
          kind: "runtime",
          sequence: 3,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "inner-2",
              toolName: "read_file",
              request: { path: "src/missing.ts" },
              output: "ENOENT",
              failed: true,
              hostUi: {
                providerTool: { label: "Provider Reader", suppressExpand: true },
              },
            },
          },
        },
      ],
    });

    expect(projected).toHaveLength(2);
    expect(projected[0]?.tool?.parentToolCallId).toBe("outer-exec-1");
    expect(projected[0]?.tool?.providerToolLabel).toBe("Provider Reader");
    expect(projected[0]?.tool?.suppressExpand).toBe(true);
    expect(projected[1]?.tool?.phase).toBe("failed");
    expect(projected[1]?.tool?.suppressExpand).toBeUndefined();
  });

  it("applies finish_task only when succeeded and attaches only to a trailing non-tool assistant message", () => {
    const afterTool = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [],
      presentationEntries: [
        { kind: "user", text: "Check status", sequence: 1 },
        {
          kind: "runtime",
          sequence: 2,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "t-1",
              toolName: "read_file",
              request: { path: "README.md" },
              output: "hello",
              failed: false,
            },
          },
        },
        {
          kind: "runtime",
          sequence: 3,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "ft-failed",
              toolName: "finish_task",
              request: {},
              output: "Should be ignored",
              failed: true,
            },
          },
        },
        {
          kind: "runtime",
          sequence: 4,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "ft-ok",
              toolName: "finish_task",
              request: {},
              output: "Task wrapped up",
              failed: false,
            },
          },
        },
      ],
    });

    expect(afterTool).toHaveLength(3);
    expect(afterTool[1]?.tool?.toolCallId).toBe("t-1");
    expect(afterTool[1]?.aux?.finishTaskNotice).toBeUndefined();
    expect(afterTool[2]?.role).toBe("assistant");
    expect(afterTool[2]?.tool).toBeUndefined();
    expect(afterTool[2]?.aux?.finishTaskNotice).toBe("Task wrapped up");

    const afterAssistant = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [],
      presentationEntries: [
        { kind: "runtime", event: { kind: "begin-assistant-response" }, sequence: 1 },
        { kind: "runtime", event: { kind: "assistant-chunk", text: "All complete." }, sequence: 2 },
        { kind: "runtime", event: { kind: "assistant-response-completed" }, sequence: 3 },
        {
          kind: "runtime",
          sequence: 4,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "ft-ok-2",
              toolName: "finish_task",
              request: {},
              output: "Summary attached",
              failed: false,
            },
          },
        },
      ],
    });

    expect(afterAssistant).toHaveLength(1);
    expect(afterAssistant[0]?.content).toBe("All complete.");
    expect(afterAssistant[0]?.aux?.finishTaskNotice).toBe("Summary attached");
  });
});
