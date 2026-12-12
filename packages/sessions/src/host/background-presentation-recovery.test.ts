import assert from "node:assert/strict";
import { test } from "vitest";

import { DesktopMessageTimeline } from "./message-timeline.js";
import { RemoteDesktopRuntime } from "./remote-runtime.js";
import { replyPendingApprovalCommand } from "./session-turn-orchestrator.js";

test("remote replies preserve the displayed input identity rather than the latest snapshot", async () => {
  const calls: Array<{ method: string; params: any }> = [];
  const runtime = new RemoteDesktopRuntime(
    {
      onNotification: () => () => {},
      call: async (method: string, params: any) => {
        if (method === "session.exportArchive") {
          return { messages: [], llmHistory: [], assistantAux: [] };
        }
        calls.push({ method, params });
        if (!params.requestId) throw new Error("missing requestId");
        return { ok: true };
      },
    } as any,
    "session",
    { messages: [], llmHistory: [], assistantAux: [] } as any,
  );
  await runtime.initializeFromSnapshot({
    currentPendingApproval: { requestId: "new-approval" },
    currentPendingQuestions: { requestId: "new-questions" },
  } as any);
  await runtime.continuePendingApproval({ kind: "allow" }, "shown-approval");
  await runtime.continuePendingQuestions({ status: "skipped" } as any, "shown-questions");
  assert.equal(calls[0]?.params.requestId, "shown-approval");
  assert.equal(calls[1]?.params.requestId, "shown-questions");
  await assert.rejects(runtime.continuePendingApproval({ kind: "allow" }), /missing requestId/);
});

test("a stale guidance reply does not insert a user bubble before the daemon accepts it", async () => {
  const messages: string[] = [];
  const ctx = {
    runSerialized: (action: () => unknown) => action(),
    ensureInitialized: async () => {},
    requireRuntime: () => ({
      currentPendingApproval: () => ({ requestId: "new-approval" }),
      continuePendingApproval: async (_decision: unknown, requestId?: string) => {
        assert.equal(requestId, "shown-approval");
        throw new Error("This approval is no longer pending.");
      },
    }),
    normalizeApprovalDecision: (decision: unknown) => decision,
    insertUserApprovalReplyMessage: (message: string) => messages.push(message),
  };
  await assert.rejects(
    replyPendingApprovalCommand(
      ctx as any,
      { kind: "guidance", userMessage: "Use the other option." },
      "shown-approval",
    ),
    /no longer pending/,
  );
  assert.deepEqual(messages, []);
});

test("inner approval guidance anchors the inline user reply to the inner tool card", async () => {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn("run script");
  timeline.beginAssistantSegment("initial");
  timeline.upsertToolMessage("exec-1", {
    toolCallId: "exec-1",
    toolName: "execute",
    phase: "running",
    headline: "Executing",
    detailLines: [],
  });
  timeline.upsertToolMessage("exec-1#cm1", {
    toolCallId: "exec-1#cm1",
    toolName: "shell",
    parentToolCallId: "exec-1",
    phase: "pending-approval",
    headline: "Run command",
    detailLines: [],
  });
  timeline.upsertToolMessage("exec-1#cm2", {
    toolCallId: "exec-1#cm2",
    toolName: "read_file",
    parentToolCallId: "exec-1",
    phase: "succeeded",
    headline: "Read",
    detailLines: [],
  });

  const bundle = {
    messageTimeline: timeline,
    messages: timeline.toMessages(),
  };
  const anchoredCalls: Array<{ content: string; pendingToolCallId?: string }> = [];
  const ctx = {
    runSerialized: (action: () => unknown) => action(),
    ensureInitialized: async () => {},
    activeBundle: () => bundle,
    requireRuntime: () => ({
      currentPendingApproval: () => ({
        requestId: "req-cm-1",
        toolCallId: "exec-1#cm1",
        toolName: "shell",
        codeModeInner: true,
      }),
      continuePendingApproval: async () => {},
      poll: async () => {},
      drainEvents: () => [],
    }),
    normalizeApprovalDecision: (decision: unknown) => decision,
    insertUserApprovalReplyMessage: (content: string, pendingToolCallId?: string) => {
      anchoredCalls.push({ content, pendingToolCallId });
      timeline.insertApprovalGuidanceUserReply(content, pendingToolCallId, nextMessageId++);
    },
    resetStreamingPlacementState: () => {},
    orchestrationFor: () => ({
      runtimeEvents: {
        applyRuntimeHostEvents: () => {},
        consumeCompletedTurnResult: () => false,
        syncPendingToolStates: () => {},
        syncAssistantPrefixFromHistoryBeforeToolRow: () => {},
      },
    }),
    emitLiveSnapshotUpdate: () => {},
    flushDeferredRuntimeRefreshIfIdle: async () => {},
    buildSnapshot: () => ({ conversation: { messages: bundle.messages } }),
  };

  await replyPendingApprovalCommand(
    ctx as any,
    { kind: "guidance", userMessage: "Use pnpm test instead." },
    "req-cm-1",
  );

  assert.deepEqual(anchoredCalls, [
    { content: "Use pnpm test instead.", pendingToolCallId: "exec-1#cm1" },
  ]);
  const tokens = timeline
    .toMessages()
    .filter((message) => message.tool || message.content.trim())
    .map((message) =>
      message.tool ? `tool:${message.tool.toolCallId}` : `${message.role}:${message.content}`,
    );
  assert.deepEqual(tokens, [
    "user:run script",
    "tool:exec-1",
    "tool:exec-1#cm1",
    "user:Use pnpm test instead.",
    "tool:exec-1#cm2",
  ]);
});

test("reconnect recovers offline replies and deduplicates notifications racing with archive export", async () => {
  let listener: ((notification: any) => void) | undefined;
  let release: (() => void) | undefined;
  const calls: Array<{ method: string; params: any }> = [];
  const archive = {
    messages: [],
    llmHistory: [],
    assistantAux: [],
    desktopMessageTimeline: [],
    presentation: {
      sequence: 12,
      entries: [
        { sequence: 10, kind: "runtime", event: { kind: "begin-assistant-response" } },
        {
          sequence: 11,
          kind: "runtime",
          event: { kind: "assistant-chunk", text: "Offline reply." },
        },
        { sequence: 12, kind: "runtime", event: { kind: "assistant-response-completed" } },
      ],
    },
  };
  const client = {
    onNotification: (callback: (notification: any) => void) => {
      listener = callback;
      return () => {};
    },
    call: async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "session.exportArchive") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return archive;
      }
      return { ok: true };
    },
  };
  const runtime = new RemoteDesktopRuntime(client as any, "session", {
    messages: [],
    llmHistory: [],
    assistantAux: [],
  } as any);
  const initialized = runtime.initializeFromSnapshot({ isBusy: false } as any, true);
  listener!({
    method: "runtime.event",
    params: {
      sessionId: "session",
      presentationSequence: 11,
      event: { kind: "assistant-chunk", text: "Offline reply." },
    },
  });
  release!();
  await initialized;
  const projection = runtime.takeRestoredPresentation();
  assert.equal(
    projection?.entries.filter((entry: any) => entry.event.kind === "assistant-chunk").length,
    1,
  );
  assert.deepEqual(runtime.drainEvents(), []);
  listener!({
    method: "runtime.event",
    params: {
      sessionId: "session",
      presentationSequence: 13,
      event: { kind: "begin-assistant-response" },
    },
  });
  runtime.pushDesktopTimeline({ turnCount: 0, turns: [] }, () => {});
  await runtime.dispose();
  assert.equal(calls.at(-1)?.params.presentationSequence, 12);
  assert.equal(runtime.drainEvents().length, 1);
});

test("live remote user turns are projected between their surrounding runtime event batches", () => {
  let listener: ((notification: any) => void) | undefined;
  const users: string[] = [];
  const runtime = new RemoteDesktopRuntime(
    {
      onNotification: (callback: (notification: any) => void) => {
        listener = callback;
        return () => {};
      },
    } as any,
    "session",
    { messages: [], llmHistory: [], assistantAux: [] } as any,
    undefined,
    undefined,
    undefined,
    (input) => {
      users.push(input.text);
    },
  );
  listener!({
    method: "runtime.event",
    params: {
      sessionId: "session",
      presentationSequence: 1,
      event: { kind: "assistant-chunk", text: "Prior reply" },
    },
  });
  listener!({
    method: "session.userTurnSubmitted",
    params: {
      sessionId: "session",
      presentationSequence: 2,
      text: "Next request",
    },
  });
  listener!({
    method: "runtime.event",
    params: {
      sessionId: "session",
      presentationSequence: 3,
      event: { kind: "begin-assistant-response" },
    },
  });
  assert.deepEqual(runtime.drainEvents(), [{ kind: "assistant-chunk", text: "Prior reply" }]);
  assert.deepEqual(users, []);
  assert.deepEqual(runtime.drainEvents(), [{ kind: "begin-assistant-response" }]);
  assert.deepEqual(users, ["Next request"]);
});

test("child events never enter the parent's event drain", () => {
  let listener: ((notification: any) => void) | undefined;
  const runtime = new RemoteDesktopRuntime(
    {
      onNotification(callback: (notification: any) => void) {
        listener = callback;
        return () => {};
      },
    } as any,
    "session",
    { messages: [], llmHistory: [], assistantAux: [] } as any,
  );
  listener!({
    method: "session.subagentEvents",
    params: {
      sessionId: "session",
      drains: [
        {
          sessionId: "child",
          parentToolCallId: "delegate",
          events: [{ kind: "assistant-chunk", text: "Child reply." }],
        },
      ],
    },
  });
  listener!({
    method: "runtime.event",
    params: {
      sessionId: "session",
      presentationSequence: 1,
      event: { kind: "assistant-chunk", text: "Parent reply." },
    },
  });
  assert.deepEqual(runtime.drainEvents(), [{ kind: "assistant-chunk", text: "Parent reply." }]);
  assert.deepEqual(runtime.drainActiveChildSessionEvents(), [
    {
      sessionId: "child",
      parentToolCallId: "delegate",
      events: [{ kind: "assistant-chunk", text: "Child reply." }],
    },
  ]);
});

test("native session archives refresh independently and retain their latest summaries", async () => {
  let listener: ((notification: any) => void) | undefined;
  let listedSessions: any[] = [];
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const nativeArchive: any = {
    summary: {
      sessionId,
      parentToolCallId: "delegate-native",
      title: "Native continuation",
      status: "running",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 1,
    },
    llmHistory: [
      {
        role: "user",
        content: "<user_message_at>2026-11-06T01:00:00.000+08:00</user_message_at>\nNative prompt",
      },
    ],
  };
  const runtime = new RemoteDesktopRuntime(
    {
      onNotification(callback: (notification: any) => void) {
        listener = callback;
        return () => {};
      },
      async call(method: string) {
        if (method === "session.exportArchive") {
          return { messages: [], llmHistory: [], assistantAux: [] };
        }
        if (method === "session.subagentSessionArchive") return nativeArchive;
        if (method === "session.list") return { sessions: listedSessions };
        return { ok: true };
      },
    } as any,
    "parent",
    { messages: [], llmHistory: [], assistantAux: [] } as any,
  );
  await runtime.initializeFromSnapshot({
    childSessions: [nativeArchive.summary],
    isBusy: false,
  } as any);
  await runtime.ensureChildSessionArchivesFresh();
  assert.equal(runtime.childSessionArchives()[0]?.summary.sessionId, sessionId);
  assert.equal(runtime.drainEvents().length, 0);
  assert.equal(await runtime.resolveUserSessionTarget("delegate-native"), undefined);
  listedSessions = [
    {
      sessionId,
      sessionKind: "default",
      workspaceRoot: "/workspace",
    },
  ];
  assert.equal(await runtime.resolveUserSessionTarget("delegate-native"), sessionId);
  listedSessions = [];

  nativeArchive.llmHistory.push({ role: "assistant", content: "Native reply" });
  listener!({
    method: "session.subagentEvents",
    params: {
      sessionId: "parent",
      drains: [
        {
          sessionId,
          parentToolCallId: "delegate-native",
          archive: nativeArchive,
          events: [{ kind: "assistant-chunk", text: "Native reply" }],
        },
      ],
    },
  });
  assert.equal(runtime.drainEvents().length, 0);
  assert.equal(runtime.drainActiveChildSessionEvents().length, 1);

  nativeArchive.summary = {
    ...nativeArchive.summary,
    status: "completed",
    finalOutput: "Native reply",
    completedAtUnixMs: 2,
    updatedAtUnixMs: 2,
  };
  listener!({
    method: "session.snapshot",
    params: {
      sessionId: "parent",
      snapshot: { childSessions: [nativeArchive.summary], isBusy: false },
    },
  });
  assert.equal(runtime.childSessionArchives()[0]?.summary.status, "completed");
  await runtime.ensureChildSessionArchivesFresh();
  assert.equal(runtime.childSessionArchives().length, 1);
  assert.equal(runtime.childSessionArchives()[0]?.summary.status, "completed");
  assert.equal(runtime.childSessionArchives()[0]?.llmHistory.length, 2);
});

test("native archives retain separate parent links for continued sessions", async () => {
  const sessionId = "00000000-0000-4000-8000-000000000002";
  const summaries = ["delegate-first", "delegate-second"].map((parentToolCallId) => ({
    sessionId,
    parentToolCallId,
    title: "Shared native session",
    status: "completed",
    startedAtUnixMs: 1,
    updatedAtUnixMs: 1,
  }));
  const runtime = new RemoteDesktopRuntime(
    {
      onNotification: () => () => {},
      async call(method: string, params: any) {
        if (method === "session.exportArchive") {
          return { messages: [], llmHistory: [], assistantAux: [] };
        }
        if (method === "session.subagentSessionArchive") {
          const summary = summaries.find(
            (candidate) => candidate.parentToolCallId === params.parentToolCallId,
          );
          return {
            summary,
            llmHistory: [{ role: "user", content: "Shared prompt" }],
          };
        }
        return { ok: true };
      },
    } as any,
    "parent",
    { messages: [], llmHistory: [], assistantAux: [] } as any,
  );
  await runtime.initializeFromSnapshot({ childSessions: summaries, isBusy: false } as any);
  await runtime.ensureChildSessionArchivesFresh();
  assert.equal(runtime.childSessionArchives().length, 2);
  assert.deepEqual(
    runtime.childSessionArchives().map((entry) => entry.summary.parentToolCallId),
    ["delegate-first", "delegate-second"],
  );
});

test("queued session.turnFinished notifications do not clear active busy state or refresh archive", async () => {
  let notify!: (notification: { method: string; params: Record<string, unknown> }) => void;
  let exportCalls = 0;
  const runtime = new RemoteDesktopRuntime(
    {
      onNotification: (
        listener: (n: { method: string; params: Record<string, unknown> }) => void,
      ) => {
        notify = listener;
        return () => {};
      },
      async call(method: string) {
        if (method === "session.exportArchive") {
          exportCalls += 1;
          return { messages: [], llmHistory: [], assistantAux: [] };
        }
        return { ok: true };
      },
    } as any,
    "sess-queued-cancel",
    { messages: [], llmHistory: [], assistantAux: [] } as any,
  );
  await runtime.initializeFromSnapshot({ isBusy: true } as any);
  const exportsAfterInit = exportCalls;

  notify({
    method: "session.turnFinished",
    params: {
      sessionId: "sess-queued-cancel",
      stopReason: "cancelled",
      clientTurnId: "queued-turn-b",
      queued: true,
    },
  });

  assert.equal(runtime.isBusy(), true);
  assert.equal(exportCalls, exportsAfterInit);

  notify({
    method: "session.turnFinished",
    params: {
      sessionId: "sess-queued-cancel",
      stopReason: "completed",
      clientTurnId: "active-turn-a",
      result: { kind: "completed", assistantText: "Done", toolExecutions: [] },
    },
  });

  assert.equal(runtime.isBusy(), false);
  assert.equal(exportCalls, exportsAfterInit + 1);
});
