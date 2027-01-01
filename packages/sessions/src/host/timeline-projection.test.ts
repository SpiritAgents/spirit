import { describe, expect, it } from "vitest";
import { createLlmMessageContentFromText } from "@spiritagent/agent-core";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import { normalizeTimelineSnapshotForPersistence } from "./chat-schema.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import {
  projectConversationMessagesFromSession,
  projectSessionConversation,
} from "./timeline-projection.js";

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
  it("resolves senders and current titles once per projection while keeping messages independent", () => {
    const llmHistory = ["local", "child", "other", "child", "local"].map((id) => ({
      role: "user" as const,
      content: createLlmMessageContentFromText(
        `<dispatched_from_thread_id>${id}</dispatched_from_thread_id>\n` +
          "<user_message_at>2026-01-01T00:00:00Z</user_message_at>\nUpdate",
      ),
    }));
    const senders: string[] = [];
    const titles: string[] = [];
    let title = "First";
    const project = () =>
      projectConversationMessagesFromSession({
        llmHistory,
        resolveSender(id) {
          senders.push(id);
          return id === "local" ? { kind: "internal" } : { kind: "thread", threadId: "owner" };
        },
        threadTitle(id) {
          titles.push(id);
          return title;
        },
      });

    const messages = project();
    const owner = { kind: "thread", threadId: "owner", title };
    expect(messages.map((message) => message.sender)).toEqual([
      undefined,
      owner,
      owner,
      owner,
      { kind: "internal" },
    ]);
    expect(messages[1]?.sender).not.toBe(messages[3]?.sender);
    expect(senders).toEqual(["local", "child", "other"]);
    expect(titles).toEqual(["owner"]);

    title = "Renamed";
    expect(project()[1]?.sender).toEqual({ ...owner, title });
    expect(messages[1]?.sender).toEqual(owner);
  });

  it("keeps individual stored and journal titles when the sending thread is gone", () => {
    const sender = { kind: "thread" as const, threadId: "gone", title: "Earlier" };
    const timeline = persistedTimelineTurns([
      { id: 1, role: "user", content: "First", pending: false, sender },
    ]);
    const { projectedMessages, storedMessageCount } = projectSessionConversation({
      timeline,
      presentationEntries: [{ kind: "user", text: "Next", sender: { ...sender, title: "Later" } }],
      threadTitle: () => undefined,
    });
    expect(storedMessageCount).toBe(1);
    expect(projectedMessages.map((message) => message.sender)).toEqual([
      sender,
      { ...sender, title: "Later" },
    ]);
  });

  it("replays only uncommitted text when native calls overlap on a resumed thread", () => {
    const calls = ["a", "b"].map((toolCallId) => ({
      toolCallId,
      toolName: "read_file",
      request: { path: toolCallId },
    }));
    const events = [
      { kind: "begin-assistant-response", origin: "continuation", harnessHistoryStart: 2 },
      { kind: "assistant-chunk", text: "Before" },
      { kind: "tool-call-started", ...calls[0] },
      { kind: "assistant-chunk", text: "Between" },
      { kind: "assistant-chunk", text: "After" },
      // A provisional native call is confirmed after more text arrives.
      { kind: "tool-call-started", ...calls[1] },
      ...[...calls].reverse().map((call) => ({
        kind: "tool-execution-finished",
        execution: { ...call, failed: false, output: "Done" },
      })),
      { kind: "assistant-chunk", text: " both" },
    ];
    const projected = projectConversationMessagesFromSession({
      llmHistory: [
        { role: "user", content: createLlmMessageContentFromText("Read") },
        { role: "assistant", content: createLlmMessageContentFromText("Earlier") },
        ...calls.flatMap(({ toolCallId, toolName, request }, i) => [
          {
            role: "assistant" as const,
            content: createLlmMessageContentFromText(i ? "Between" : "Before"),
          },
          {
            role: "assistant" as const,
            content: [],
            toolCalls: [{ id: toolCallId, name: toolName, argumentsJson: JSON.stringify(request) }],
          },
          {
            role: "tool" as const,
            toolCallId,
            content: createLlmMessageContentFromText("Done"),
            providerState: { harnessActivity: true },
          },
        ]),
      ],
      presentationEntries: events.map((event, sequence) => ({ kind: "runtime", event, sequence })),
    });
    expect(projected.map((message) => message.tool?.toolCallId ?? message.content)).toEqual([
      "Read",
      "Earlier",
      "Before",
      "a",
      "Between",
      "b",
      "After both",
    ]);
  });

  it("counts every persisted message in a turn before replaying the journal", () => {
    const timeline = persistedTimelineTurns([
      { id: 1, role: "user", content: "Question", pending: false },
      { id: 2, role: "assistant", content: "Answer", pending: false },
    ]);
    const { projectedMessages, storedMessageCount } = projectSessionConversation({
      timeline,
      presentationEntries: [{ kind: "user", text: "Follow up", sequence: 3 }],
    });
    expect(storedMessageCount).toBe(2);
    expect(projectedMessages.slice(storedMessageCount)).toMatchObject([{ content: "Follow up" }]);
  });

  it("restores localized harness details from the tool result without changing the request", () => {
    const headlines = { "en-US": { default: "Inspect", succeeded: "Inspected" } };
    const projected = projectConversationMessagesFromSession({
      llmHistory: [
        {
          role: "assistant",
          content: [],
          toolCalls: [
            {
              id: "id",
              name: "external",
              argumentsJson: JSON.stringify({
                name: "external",
                title: "Raw",
                input: { query: "docs" },
              }),
            },
          ],
        },
        {
          role: "tool",
          toolCallId: "id",
          content: createLlmMessageContentFromText("OK"),
          providerState: { harnessActivity: true, providerTool: { headlines, detail: "docs" } },
        },
      ],
    });
    for (const messages of [
      projected,
      projectConversationMessagesFromSession({ timeline: persistedTimelineTurns(projected) }),
    ]) {
      expect(messages[0]?.tool).toMatchObject({
        phase: "succeeded",
        toolCardHeadlines: headlines,
        headlineDetail: "docs",
      });
    }
  });

  it("preserves harness command, diff, external input and failures on archive replay", () => {
    const requests = [
      { name: "shell", command: "pnpm test", cwd: "/project" },
      { name: "edit_file", path: "src/main.ts", old_text: "old", new_text: "new" },
      { name: "external", title: "Inspect workspace", input: { scope: "project" } },
    ];
    const projected = projectConversationMessagesFromSession({
      llmHistory: [
        {
          role: "assistant",
          content: [],
          providerState: { harnessActivity: true },
          toolCalls: requests.map((request) => ({
            id: request.name,
            name: request.name,
            argumentsJson: JSON.stringify(request),
          })),
        },
        ...requests.map((request) => ({
          role: "tool" as const,
          toolCallId: request.name,
          content: createLlmMessageContentFromText("Permission denied"),
          providerState: { harnessActivity: true, failed: true },
        })),
      ],
    });
    for (const messages of [
      projected,
      projectConversationMessagesFromSession({ timeline: persistedTimelineTurns(projected) }),
    ]) {
      expect(messages.map((message) => message.tool?.phase)).toEqual([
        "failed",
        "failed",
        "failed",
      ]);
      expect(messages[0]?.tool?.headlineDetail).toBe("pnpm test");
      expect(messages[1]?.tool?.headlineDetail).toBe("main.ts");
      expect(JSON.parse(messages[1]?.tool?.argsExcerpt ?? "{}")).toMatchObject({
        old_text: "old",
        new_text: "new",
      });
      expect(messages[2]?.tool?.headline).toBe("Inspect workspace");
      expect(JSON.parse(messages[2]?.tool?.argsExcerpt ?? "{}")).toEqual({ scope: "project" });
    }
  });
  it("preserves ordered host artifacts and the contribution on replay and timeline restore", () => {
    const target = {
      provider: "mcp",
      server: "studio",
      tool: "render",
      arguments: { prompt: "Draft", count: 2 },
    };
    const headlines = { "en-US": { default: "Render", succeeded: "Rendered" } };
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      llmHistory: [],
      presentationEntries: [
        { kind: "user", sequence: 1, text: "Draft two versions" },
        {
          kind: "runtime",
          sequence: 2,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "inner",
              parentToolCallId: "outer",
              toolName: "tool_call",
              request: {
                kind: "lazyToolGateway",
                name: "tool_call",
                argumentsJson: JSON.stringify(target),
                mcpToolCard: { artifact: "image", headlines },
              },
              artifacts: [
                { kind: "image", path: "/first.png" },
                { kind: "image", path: " " },
                { kind: "image", path: "/second.png" },
              ],
              output: JSON.stringify({ images: [{ path: "/untrusted.png" }] }),
              failed: false,
            },
          },
        },
      ],
    });
    const hydrated = projectConversationMessagesFromSession({
      timeline: persistedTimelineTurns(projected),
      llmHistory: [],
    });
    for (const messages of [projected, hydrated]) {
      const tool = messages.find((message) => message.tool)?.tool;
      expect(tool).toMatchObject({
        parentToolCallId: "outer",
        phase: "succeeded",
        artifact: "image",
        imagePaths: ["/first.png", "/second.png"],
        toolCardHeadlines: headlines,
      });
      expect(JSON.parse(tool?.argsExcerpt ?? "{}")).toEqual(target);
    }
  });

  it.each(["Page 03", undefined])(
    "replays native cards with input detail %s or a result fallback and preserves the MCP input and parent",
    (detail) => {
      const target = {
        provider: "mcp",
        server: "drafts",
        tool: "create_document",
        arguments: { body: "Draft\nSecond line", page: 3 },
      };
      const call = {
        toolCallId: "inner",
        toolName: "tool_call",
        request: {
          kind: "lazyToolGateway",
          name: "tool_call",
          argumentsJson: JSON.stringify(target),
          mcpToolCard: {
            action: "create",
            title: "Draft",
            ...(detail ? { detail, localizedDetails: { es: "Página 03" } } : {}),
          },
        },
      };
      const projected = projectConversationMessagesFromSession({
        timeline: [],
        llmHistory: [],
        presentationEntries: [
          { kind: "user", sequence: 1, text: "Draft a page" },
          {
            kind: "runtime",
            sequence: 2,
            event: { kind: "tool-call-started", ...call, parentToolCallId: "outer" },
          },
          {
            kind: "runtime",
            sequence: 3,
            event: {
              kind: "tool-execution-finished",
              execution: {
                ...call,
                output: "done",
                failed: false,
                hostUi: { mcpToolResultDetail: "Appendix" },
              },
            },
          },
        ],
      });
      const hydrated = projectConversationMessagesFromSession({
        timeline: persistedTimelineTurns(projected),
        llmHistory: [],
      });
      for (const messages of [projected, hydrated]) {
        const tool = messages.find((message) => message.tool)?.tool;
        expect(tool).toMatchObject({
          toolCallId: "inner",
          parentToolCallId: "outer",
          toolName: "tool_call",
          phase: "succeeded",
          mcpToolAction: "create",
          headlineDetail: "Draft",
          resultDetail: detail ?? "Appendix",
          outputExcerpt: "done",
        });
        expect(tool?.mcpToolDetails).toEqual(detail ? { es: "Página 03" } : undefined);
        expect(JSON.parse(tool?.argsExcerpt ?? "{}")).toEqual(target);
      }
    },
  );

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
          toolCardHeadlines: { "en-US": { default: "Custom Reader" } },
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
    expect(projected[1]?.tool?.toolCardHeadlines).toEqual({
      "en-US": { default: "Custom Reader" },
    });
    expect(projected[2]?.content).toBe("Looks healthy.");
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
                providerTool: {
                  headlines: { "en-US": { default: "Provider Reader" } },
                  suppressExpand: true,
                },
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
                providerTool: {
                  headlines: { "en-US": { default: "Provider Reader" } },
                  suppressExpand: true,
                },
              },
            },
          },
        },
      ],
    });

    expect(projected).toHaveLength(2);
    expect(projected[0]?.tool?.parentToolCallId).toBe("outer-exec-1");
    expect(projected[0]?.tool?.toolCardHeadlines).toEqual({
      "en-US": { default: "Provider Reader" },
    });
    expect(projected[0]?.tool?.suppressExpand).toBe(true);
    expect(projected[1]?.tool?.phase).toBe("failed");
    expect(projected[1]?.tool?.suppressExpand).toBeUndefined();
  });

  it("keeps toolCallId index accurate when remove-pending-assistant interleaves with tool updates", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      presentationEntries: [
        { kind: "user", text: "Check files", sequence: 1, startsConversation: true },
        { kind: "runtime", sequence: 2, event: { kind: "begin-assistant-response" } },
        { kind: "runtime", sequence: 3, event: { kind: "assistant-chunk", text: "Draft" } },
        {
          kind: "runtime",
          sequence: 4,
          event: {
            kind: "tool-call-started",
            toolCallId: "tc-1",
            parentToolCallId: "parent-1",
            toolName: "read_file",
            request: { path: "src/a.ts" },
          },
        },
        { kind: "runtime", sequence: 5, event: { kind: "remove-pending-assistant" } },
        {
          kind: "runtime",
          sequence: 6,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "tc-1",
              toolName: "read_file",
              request: { path: "src/a.ts" },
              output: "contents",
              failed: false,
            },
          },
        },
        { kind: "runtime", sequence: 7, event: { kind: "begin-assistant-response" } },
        { kind: "runtime", sequence: 8, event: { kind: "assistant-chunk", text: "Final " } },
        { kind: "runtime", sequence: 9, event: { kind: "assistant-chunk", text: "answer" } },
      ],
    });

    expect(projected).toHaveLength(3);
    expect(projected[0]?.content).toBe("Check files");
    expect(projected[1]?.tool?.toolCallId).toBe("tc-1");
    expect(projected[1]?.tool?.parentToolCallId).toBe("parent-1");
    expect(projected[1]?.tool?.headline).toBe("src/a.ts");
    expect(projected[1]?.tool?.phase).toBe("succeeded");
    expect(projected[1]?.tool?.outputExcerpt).toBe("contents");
    expect(projected[2]?.content).toBe("Final answer");
  });

  it("preserves interleaved tool, progress text, thinking, and final answer order in presentation replay", () => {
    const projected = projectConversationMessagesFromSession({
      timeline: [],
      presentationEntries: [
        { kind: "user", text: "Build and test", sequence: 1, startsConversation: true },
        { kind: "runtime", sequence: 2, event: { kind: "begin-assistant-response" } },
        {
          kind: "runtime",
          sequence: 3,
          event: {
            kind: "tool-call-started",
            toolCallId: "bg-1",
            toolName: "shell",
            request: { name: "shell", command: "pnpm build" },
          },
        },
        { kind: "runtime", sequence: 4, event: { kind: "assistant-chunk", text: "Building..." } },
        {
          kind: "runtime",
          sequence: 5,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "bg-1",
              toolName: "shell",
              request: { name: "shell", command: "pnpm build" },
              output: "ok",
              failed: false,
            },
          },
        },
        {
          kind: "runtime",
          sequence: 6,
          event: {
            kind: "assistant-thinking-segment-finalized",
            text: "Build succeeded.",
            placement: "after-stream",
          },
        },
        { kind: "runtime", sequence: 7, event: { kind: "assistant-chunk", text: "All done." } },
        { kind: "runtime", sequence: 8, event: { kind: "assistant-response-completed" } },
      ],
    });

    expect(
      projected.map((m) =>
        m.role === "user"
          ? `user:${m.content}`
          : m.tool
            ? `tool:${m.tool.toolCallId}:${m.tool.phase}`
            : m.aux?.thinking
              ? `thinking:${m.aux.thinking}`
              : `assistant:${m.content}`,
      ),
    ).toEqual([
      "user:Build and test",
      "tool:bg-1:succeeded",
      "assistant:Building...",
      "thinking:Build succeeded.",
      "assistant:All done.",
    ]);

    const toolFirst = projectConversationMessagesFromSession({
      timeline: [],
      presentationEntries: [
        { kind: "user", text: "Inspect", sequence: 1, startsConversation: true },
        { kind: "runtime", sequence: 2, event: { kind: "begin-assistant-response" } },
        {
          kind: "runtime",
          sequence: 3,
          event: {
            kind: "tool-call-started",
            toolCallId: "t-1",
            toolName: "read_file",
            request: { name: "read_file", path: "README.md" },
          },
        },
        {
          kind: "runtime",
          sequence: 4,
          event: {
            kind: "tool-execution-finished",
            execution: {
              toolCallId: "t-1",
              toolName: "read_file",
              request: { name: "read_file", path: "README.md" },
              output: "ok",
              failed: false,
            },
          },
        },
        {
          kind: "runtime",
          sequence: 5,
          event: { kind: "update-pending-assistant-thinking", text: "Step 1" },
        },
        {
          kind: "runtime",
          sequence: 6,
          event: { kind: "update-pending-assistant-thinking", text: "Step 1 and 2" },
        },
        {
          kind: "runtime",
          sequence: 7,
          event: {
            kind: "assistant-thinking-segment-finalized",
            text: "Step 1 and 2",
            placement: "after-stream",
          },
        },
        { kind: "runtime", sequence: 8, event: { kind: "assistant-chunk", text: "Summary." } },
        { kind: "runtime", sequence: 9, event: { kind: "assistant-response-completed" } },
      ],
    });
    expect(
      toolFirst.map((m) =>
        m.role === "user"
          ? `user:${m.content}`
          : m.tool
            ? `tool:${m.tool.toolCallId}:${m.tool.phase}`
            : m.aux?.thinking
              ? `thinking:${m.aux.thinking}`
              : `assistant:${m.content}`,
      ),
    ).toEqual([
      "user:Inspect",
      "tool:t-1:succeeded",
      "thinking:Step 1 and 2",
      "assistant:Summary.",
    ]);
  });
});
