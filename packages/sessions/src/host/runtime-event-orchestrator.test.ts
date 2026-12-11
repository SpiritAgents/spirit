import { describe, expect, it } from "vitest";
import {
  createLlmTextContentPart,
  type LlmMessage,
  type RuntimePendingApproval,
} from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";

import { DesktopMessageTimeline } from "./message-timeline.js";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import { DesktopRuntimeEventOrchestrator } from "./runtime-event-orchestrator.js";

function textMsg(role: "user" | "assistant", text: string): LlmMessage {
  return { role, content: [createLlmTextContentPart(text)] };
}

function createTestHarness(
  initial: {
    history?: LlmMessage[];
    pendingAssistantText?: string;
    pendingApproval?: RuntimePendingApproval<DesktopToolRequest>;
    isBusy?: boolean;
  } = {},
) {
  let nextId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextId++,
    reserveMessageId: (id) => {
      if (id >= nextId) nextId = id + 1;
    },
  });

  const runtimeState = {
    history: initial.history ?? [],
    pendingAssistantText: initial.pendingAssistantText ?? "",
    pendingApproval: initial.pendingApproval,
    isBusy: initial.isBusy ?? false,
  };

  const fakeRuntime = {
    history: () => runtimeState.history,
    pendingAssistantText: () => runtimeState.pendingAssistantText,
    currentPendingApproval: () => runtimeState.pendingApproval,
    currentPendingQuestions: () => undefined,
    takeCompletedTurnResult: () => undefined,
    isBusy: () => runtimeState.isBusy,
    consumeDeferredContextUsage: () => undefined,
  } as unknown as RemoteDesktopRuntime;

  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () => fakeRuntime,
    messageTimeline: () => timeline,
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });

  return { timeline, runtimeState, orchestrator };
}

describe("DesktopRuntimeEventOrchestrator", () => {
  it("syncs unsynced assistant prefix from current turn history before a tool row", () => {
    const { timeline, orchestrator } = createTestHarness({
      history: [
        textMsg("user", "Old turn"),
        textMsg("assistant", "Old reply"),
        textMsg("user", "Check files"),
        textMsg("assistant", "Let me inspect the workspace."),
      ],
    });

    timeline.beginUserTurn("Check files");
    timeline.upsertToolMessage("call-1", {
      toolCallId: "call-1",
      toolName: "read_file",
      phase: "running",
      headline: "Reading",
      detailLines: [],
    });

    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();

    const messages = timeline.toMessages();
    expect(messages.map((m) => [m.role, m.content, m.tool?.toolCallId])).toEqual([
      ["user", "Check files", undefined],
      ["assistant", "Let me inspect the workspace.", undefined],
      ["assistant", "", "call-1"],
    ]);

    // Calling again is idempotent and does not duplicate the prefix.
    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();
    expect(timeline.toMessages()).toHaveLength(3);
  });

  it("does not pull a stale assistant reply from a previous turn when awaiting approval", () => {
    const pendingApproval: RuntimePendingApproval<DesktopToolRequest> = {
      toolCallId: "call-2",
      toolName: "shell",
      request: { name: "shell", command: "ls", reason: "List files" },
      prompt: {
        kind: "tool",
        request: { kind: "shell", command: "ls", reason: "List files", terminal: "zsh" },
      },
    };
    const { timeline, orchestrator } = createTestHarness({
      history: [
        textMsg("user", "Turn 1"),
        textMsg("assistant", "Previous turn answer"),
        textMsg("user", "Turn 2"),
      ],
      pendingApproval,
    });

    timeline.beginUserTurn("Turn 2");
    orchestrator.syncPendingToolStates();
    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();

    const messages = timeline.toMessages();
    expect(messages.map((m) => [m.role, m.content, m.tool?.toolCallId])).toEqual([
      ["user", "Turn 2", undefined],
      ["assistant", "", "call-2"],
    ]);
  });

  it("uses live pendingAssistantText when awaiting interactive approval", () => {
    const pendingApproval: RuntimePendingApproval<DesktopToolRequest> = {
      toolCallId: "call-3",
      toolName: "shell",
      request: { name: "shell", command: "pnpm test", reason: "Run tests" },
      prompt: {
        kind: "tool",
        request: { kind: "shell", command: "pnpm test", reason: "Run tests", terminal: "zsh" },
      },
    };
    const { timeline, orchestrator } = createTestHarness({
      history: [textMsg("user", "Run tests")],
      pendingAssistantText: "Running the test suite now.",
      pendingApproval,
    });

    timeline.beginUserTurn("Run tests");
    orchestrator.syncPendingToolStates();
    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();

    const messages = timeline.toMessages();
    expect(messages.map((m) => [m.role, m.content, m.tool?.toolCallId])).toEqual([
      ["user", "Run tests", undefined],
      ["assistant", "Running the test suite now.", undefined],
      ["assistant", "", "call-3"],
    ]);
  });

  it("preserves resultDetail and resultDetailTone on background-task-notification events", () => {
    const { timeline, orchestrator } = createTestHarness();

    orchestrator.applyRuntimeHostEvents([
      {
        kind: "background-task-notification",
        task: {
          version: 1,
          id: "bg-42",
          runtimeId: "main",
          toolCallId: "exec-42",
          kind: "execute",
          input: "console.log('hi')",
          argumentsJson: JSON.stringify({ code: "console.log('hi')" }),
          owner: { id: "owner-1", pid: 10 },
          ownerSessionId: "sess-1",
          status: "failed",
          background: true,
          outputPath: "/workspace/.spirit/bg-42.log",
          startedAtUnixMs: 1000,
          updatedAtUnixMs: 2000,
          elapsedMs: 1000,
          error: "Exited with code 1",
          terminalEventId: "evt-42",
        },
        content: "Background task failed.",
        restored: false,
        outputError: "ENOENT",
      },
    ]);

    const messages = timeline.toMessages();
    expect(messages).toHaveLength(1);
    const tool = messages[0]?.tool;
    expect(tool?.toolCallId).toBe("task-notice:evt-42");
    expect(tool?.resultDetail).toContain("ENOENT");
    expect(tool?.resultDetailTone).toBe("failed");
  });

  it("syncs a round-2+ unsynced preamble when the tail row is an empty after-tools thinking placeholder", () => {
    const { timeline, runtimeState, orchestrator } = createTestHarness({
      history: [textMsg("user", "Run check"), textMsg("assistant", "First preamble.")],
      isBusy: true,
    });

    timeline.beginUserTurn("Run check");
    orchestrator.applyRuntimeHostEvents([
      { kind: "assistant-chunk", text: "First preamble." },
      {
        kind: "tool-call-started",
        toolCallId: "call-1",
        toolName: "read_file",
        request: { name: "read_file", path: "a.ts" },
      },
      {
        kind: "tool-execution-finished",
        execution: {
          toolCallId: "call-1",
          toolName: "read_file",
          request: { name: "read_file", path: "a.ts" },
          output: "ok",
          failed: false,
        },
      },
    ]);

    // After tool-execution-finished, the tail is an empty after-tools thinking placeholder.
    const beforeSync = timeline.toMessages();
    const tail = beforeSync[beforeSync.length - 1];
    expect(tail?.role).toBe("assistant");
    expect(tail?.content).toBe("");
    expect(tail?.tool).toBeUndefined();

    runtimeState.history = [
      textMsg("user", "Run check"),
      textMsg("assistant", "First preamble."),
      textMsg("assistant", "Second round preamble."),
    ];

    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();

    const texts = timeline
      .toMessages()
      .filter((m) => m.role === "assistant" && !m.tool && m.content.trim().length > 0)
      .map((m) => m.content);
    expect(texts).toEqual(["First preamble.", "Second round preamble."]);
  });

  it("syncs a round-2+ unsynced preamble when the tail row is a finalized thinking-only row", () => {
    const { timeline, runtimeState, orchestrator } = createTestHarness({
      history: [textMsg("user", "Inspect"), textMsg("assistant", "Step 1.")],
      isBusy: true,
    });

    timeline.beginUserTurn("Inspect");
    orchestrator.applyRuntimeHostEvents([
      { kind: "assistant-chunk", text: "Step 1." },
      {
        kind: "tool-call-started",
        toolCallId: "call-1",
        toolName: "read_file",
        request: { name: "read_file", path: "a.ts" },
      },
      {
        kind: "tool-execution-finished",
        execution: {
          toolCallId: "call-1",
          toolName: "read_file",
          request: { name: "read_file", path: "a.ts" },
          output: "ok",
          failed: false,
        },
      },
      {
        kind: "assistant-thinking-segment-finalized",
        text: "Comparing results...",
        placement: "after-stream",
      },
    ]);

    const beforeSync = timeline.toMessages();
    const tail = beforeSync[beforeSync.length - 1];
    expect(tail?.role).toBe("assistant");
    expect(tail?.content).toBe("");
    expect(tail?.aux?.thinking).toBe("Comparing results...");

    runtimeState.history = [
      textMsg("user", "Inspect"),
      textMsg("assistant", "Step 1."),
      textMsg("assistant", "Step 2 preamble."),
    ];

    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();

    const texts = timeline
      .toMessages()
      .filter((m) => m.role === "assistant" && !m.tool && m.content.trim().length > 0)
      .map((m) => m.content);
    expect(texts).toEqual(["Step 1.", "Step 2 preamble."]);
  });
});
