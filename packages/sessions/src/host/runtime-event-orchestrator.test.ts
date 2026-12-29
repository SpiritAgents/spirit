import { describe, expect, it } from "vitest";
import {
  createLlmTextContentPart,
  type LlmMessage,
  type RuntimeEvent,
  type RuntimePendingApproval,
} from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";

import { syncLivePendingAuxSnapshot } from "./live-snapshot-sync.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import { RemoteDesktopRuntime } from "./remote-runtime.js";
import { DesktopRuntimeEventOrchestrator } from "./runtime-event-orchestrator.js";
import type { ServerNotificationListener, ServerRpcClient } from "./server-connector.js";
import { createEmptySessionBundle } from "./session-bundle.js";

function textMsg(role: "user" | "assistant", text: string): LlmMessage {
  return { role, content: [createLlmTextContentPart(text)] };
}

function createTestHarness(
  initial: {
    history?: LlmMessage[];
    pendingAssistantText?: string;
    pendingApproval?: RuntimePendingApproval<DesktopToolRequest>;
    isBusy?: boolean;
    onTodoStoreMutated?: () => void;
  } = {},
) {
  let nextId = 1;
  const timeline = new DesktopMessageTimeline({ allocateMessageId: () => nextId++ });
  const history = initial.history ?? [];

  const fakeRuntime = {
    history: () => history,
    pendingAssistantText: () => initial.pendingAssistantText ?? "",
    currentPendingApproval: () => initial.pendingApproval,
    currentPendingQuestions: () => undefined,
    isBusy: () => initial.isBusy ?? false,
  } as unknown as RemoteDesktopRuntime;

  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () => fakeRuntime,
    messageTimeline: () => timeline,
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    syncChildArchives: () => {},
    dispatchExtensionEvent: () => {},
    ...(initial.onTodoStoreMutated ? { onTodoStoreMutated: initial.onTodoStoreMutated } : {}),
  });

  return { timeline, history, orchestrator };
}

describe("DesktopRuntimeEventOrchestrator", () => {
  it("does not create a second segment if a promoted summary arrives before the event drain", () => {
    const { timeline, orchestrator } = createTestHarness();
    const activeBundle = createEmptySessionBundle("/workspace");
    activeBundle.messageTimeline = timeline;
    activeBundle.runtime = { needsProjection: () => true } as RemoteDesktopRuntime;
    timeline.beginUserTurn("Continue");
    syncLivePendingAuxSnapshot({
      activeBundle,
      pendingAux: { kind: "compacting", statusText: "", detailText: "Partial" },
    });
    orchestrator.applyRuntimeHostEvents([
      { kind: "begin-assistant-response", auxKind: "compacting" },
      { kind: "update-pending-assistant-compaction", text: "Partial" },
      { kind: "update-pending-assistant-compaction", text: "Summary", finalized: true },
      { kind: "assistant-chunk", text: "Answer" },
      { kind: "assistant-response-completed" },
    ]);
    expect(timeline.toMessages().flatMap((m) => m.aux?.compaction ?? [])).toEqual(["Summary"]);
  });
  it.each([true, false])(
    "keeps only the finalized summary after reconnect (automatic: %s)",
    async (automatic) => {
      let notify!: ServerNotificationListener;
      const snapshot = {
        presentation: {
          sequence: 3,
          entries: [
            {
              sequence: 1,
              kind: "runtime",
              event: { kind: "update-pending-assistant-compaction", finalized: true, text: "Old" },
            },
            { sequence: 2, kind: "runtime", event: { kind: "assistant-response-completed" } },
            {
              sequence: 3,
              kind: "runtime",
              event: { kind: "begin-assistant-response", auxKind: "compacting" },
            },
          ],
        },
      };
      const client: ServerRpcClient = {
        onNotification(listener: ServerNotificationListener) {
          notify = listener;
          return () => {};
        },
        call: async <Result>() => snapshot as Result,
        onDisconnect: () => () => {},
        close: () => {},
      };
      const runtime = new RemoteDesktopRuntime(client, "session", {});
      await runtime.initializeFromSnapshot(
        {
          pendingImagePaths: [],
          pendingMcpResources: [],
          hasPendingApproval: false,
          hasPendingManualApproval: false,
          hasPendingQuestions: false,
          childSessions: [],
          isBusy: true,
          approvalLevel: "default",
          ...(automatic ? { pendingUserTurn: "Continue" } : {}),
          pendingAuxState: { kind: "compacting", statusText: "", detailText: "Partial" },
        },
        true,
      );
      runtime.takeRestoredPresentation();
      expect(runtime.pendingAuxState()?.detailText).toBe("Partial");

      const { timeline, orchestrator } = createTestHarness();
      const activeBundle = createEmptySessionBundle("/workspace");
      activeBundle.messageTimeline = timeline;
      timeline.beginUserTurn(automatic ? "Continue" : "/compact");
      timeline.beginAssistantSegment();
      const sync = () =>
        syncLivePendingAuxSnapshot({ activeBundle, pendingAux: runtime.pendingAuxState() });
      sync();
      const emit = (event: RuntimeEvent<DesktopToolRequest>) => {
        notify({ method: "runtime.event", params: { sessionId: "session", event } });
        orchestrator.applyRuntimeHostEvents(runtime.drainEvents());
        sync();
      };
      emit({ kind: "update-pending-assistant-compaction", finalized: true, text: "Summary" });
      expect(runtime.pendingAuxState()?.kind).toBe(automatic ? "thinking" : undefined);
      emit(
        automatic
          ? { kind: "assistant-chunk", text: "Answer" }
          : { kind: "replace-pending-assistant", text: "Completed" },
      );
      emit({ kind: "assistant-response-completed" });

      const restored = DesktopMessageTimeline.fromSnapshot(timeline.snapshot(), {
        allocateMessageId: () => 100,
      });
      expect(restored.toMessages().flatMap((row) => row.aux?.compaction ?? [])).toEqual([
        "Summary",
      ]);
    },
  );

  it("refreshes the plan before the native turn finishes without adding a tool row", () => {
    let updates = 0;
    const { timeline, orchestrator } = createTestHarness({
      isBusy: true,
      onTodoStoreMutated: () => {
        updates++;
      },
    });
    orchestrator.applyRuntimeHostEvents([
      { kind: "plan-updated", entries: [{ title: "Read", status: "in_progress" }] },
    ]);
    expect(updates).toBe(1);
    expect(timeline.toMessages()).toHaveLength(0);
  });

  it("renders a localized native card and updates late details in place", () => {
    const { timeline, orchestrator } = createTestHarness({ isBusy: true });
    timeline.beginUserTurn("Inspect");
    const headlines = {
      "en-US": { default: "Inspect", running: "Inspecting", succeeded: "Inspected" },
    };
    const call = {
      toolCallId: "id",
      toolName: "external",
      request: {
        name: "external",
        title: "Native title",
        input: { query: "docs" },
      } as unknown as DesktopToolRequest,
    };
    orchestrator.applyRuntimeHostEvents([
      { kind: "tool-call-started", ...call, hostUi: { providerTool: { headlines } } },
    ]);
    expect(timeline.toMessages().at(-1)?.tool).toMatchObject({
      phase: "running",
      toolCardHeadlines: headlines,
    });
    for (const output of ["partial", "partial result"]) {
      orchestrator.applyRuntimeHostEvents([
        {
          kind: "tool-execution-ui-updated",
          toolName: call.toolName,
          toolCallId: call.toolCallId,
          argumentsJson: JSON.stringify(call.request),
          hostUi: { providerTool: { headlines, detail: "docs" }, nativeProgress: { output } },
        },
      ]);
    }
    expect(timeline.toMessages().at(-1)?.tool).toMatchObject({
      phase: "running",
      headlineDetail: "docs",
      outputExcerpt: "partial result",
    });
    orchestrator.applyRuntimeHostEvents([
      {
        kind: "tool-execution-finished",
        execution: {
          ...call,
          hostUi: { providerTool: { headlines, detail: "docs" } },
          failed: false,
          output: "Found",
        },
      },
    ]);
    expect(timeline.toMessages().flatMap((m) => (m.tool ? [m.tool] : []))).toMatchObject([
      { phase: "succeeded", toolCardHeadlines: headlines, headlineDetail: "docs" },
    ]);
  });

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

    orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();
    expect(timeline.toMessages()).toHaveLength(3);
  });

  it.each(["", "Running the test suite now."])(
    "uses only the current turn's live preamble while waiting for approval (%s)",
    (pendingAssistantText) => {
      const approval: RuntimePendingApproval<DesktopToolRequest> = {
        toolCallId: "call-2",
        toolName: "shell",
        request: { name: "shell", command: "pnpm test", reason: "Run tests" },
        prompt: {
          kind: "tool",
          request: { kind: "shell", command: "pnpm test", reason: "Run tests", terminal: "zsh" },
        },
      };
      const { timeline, orchestrator } = createTestHarness({
        history: [
          textMsg("user", "Turn 1"),
          textMsg("assistant", "Previous turn answer"),
          textMsg("user", "Run tests"),
        ],
        pendingAssistantText,
        pendingApproval: approval,
      });
      timeline.beginUserTurn("Run tests");
      orchestrator.applyCompletedTurnResult({
        kind: "requires-approval",
        approval,
        requestTrace: [],
        toolExecutions: [],
        compactions: [],
      });
      expect(timeline.snapshot()[0].completedAt).toBeUndefined();
      expect(timeline.toMessages().map((m) => m.tool?.toolCallId ?? m.content)).toEqual([
        "Run tests",
        ...(pendingAssistantText ? [pendingAssistantText] : []),
        "call-2",
      ]);
    },
  );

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

  it.each([undefined, "Comparing results…"])(
    "inserts the next preamble after a tool with an empty or finalized thinking row (%s)",
    (thinking) => {
      const { timeline, history, orchestrator } = createTestHarness({
        history: [textMsg("user", "Run check"), textMsg("assistant", "First preamble.")],
        isBusy: true,
      });
      const call = {
        toolCallId: "call-1",
        toolName: "read_file",
        request: { name: "read_file", path: "a.ts" },
      } as const;
      timeline.beginUserTurn("Run check");
      orchestrator.applyRuntimeHostEvents([
        { kind: "assistant-chunk", text: "First preamble." },
        { kind: "tool-call-started", ...call },
        { kind: "tool-execution-finished", execution: { ...call, output: "ok", failed: false } },
      ]);
      if (thinking) {
        orchestrator.applyRuntimeHostEvents([
          {
            kind: "assistant-thinking-segment-finalized",
            text: thinking,
            placement: "after-stream",
          },
        ]);
      }
      const tail = timeline.toMessages().at(-1);
      expect(tail).toMatchObject({ role: "assistant", content: "" });
      expect(tail?.tool).toBeUndefined();
      expect(tail?.aux?.thinking).toBe(thinking);
      history.push(textMsg("assistant", "Second round preamble."));
      orchestrator.syncAssistantPrefixFromHistoryBeforeToolRow();
      const texts = timeline
        .toMessages()
        .filter((message) => message.role === "assistant" && !message.tool && message.content)
        .map((message) => message.content);
      expect(texts).toEqual(["First preamble.", "Second round preamble."]);
    },
  );
});

it("settles the original task across internal deliveries and consumes a cumulative result only once", () => {
  const { timeline, orchestrator } = createTestHarness();
  const task = {
    version: 1,
    id: "task",
    kind: "execute",
    runtimeId: "main",
    toolCallId: "exec",
    input: "check()",
    argumentsJson: "{}",
    owner: { id: "owner", pid: 1 },
    ownerSessionId: "session",
    status: "running",
    background: true,
    outputPath: "task.log",
    startedAtUnixMs: 1,
    updatedAtUnixMs: 2,
    elapsedMs: 1,
  } as const;
  const execution = {
    toolCallId: "exec",
    toolName: "execute",
    request: { name: "execute", code: "check()" } as unknown as DesktopToolRequest,
    hostUi: { backgroundTask: task },
    output: "started",
    failed: false,
  } as const;
  timeline.beginUserTurn("Check");
  timeline.beginAssistantSegment("initial");
  orchestrator.applyRuntimeHostEvents([{ kind: "tool-execution-finished", execution }]);
  timeline.beginUserTurn("Finding", { sender: { kind: "internal" } });
  timeline.beginAssistantSegment("initial");
  orchestrator.applyRuntimeHostEvents([
    { kind: "background-task-output", task, chunk: "output" },
    { kind: "background-task-changed", task: { ...task, status: "completed", endedAtUnixMs: 3 } },
    { kind: "background-task-changed", task },
    { kind: "assistant-chunk", text: "Done" },
    { kind: "assistant-response-completed" },
  ]);
  const result = {
    kind: "completed" as const,
    assistantText: "Done",
    state: {},
    toolExecutions: [execution],
    compactions: [],
    requestTrace: [],
  };
  orchestrator.applyCompletedTurnResult(result);
  expect(timeline.toMessages().filter((m) => m.tool)).toMatchObject([
    { tool: { backgroundTask: { status: "completed" }, backgroundTaskOutput: { text: "output" } } },
  ]);
  expect(timeline.toMessages().at(-1)?.content).toBe("Done");
  timeline.beginUserTurn("Again");
  timeline.beginAssistantSegment("initial");
  orchestrator.applyCompletedTurnResult(result);
  expect(timeline.toMessages().filter((m) => m.tool)).toHaveLength(2);
});
