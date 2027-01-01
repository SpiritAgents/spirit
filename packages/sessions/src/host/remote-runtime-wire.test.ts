import { describe, expect, it, onTestFinished } from "vitest";

import {
  closeSharedDesktopServerClient,
  openRemoteDesktopRuntime,
  parseSessionTurnFinishedNotification,
  RemoteDesktopRuntime,
  type RemoteUserTurn,
} from "./remote-runtime.js";
import { configureServerConnector, resetServerConnectorForTests } from "./server-connector.js";

it.each(["managed", "ordinary"])(
  "preserves a busy %s turn's model and revoked approval on attach, then syncs when idle",
  async (kind) => {
    let busy = true;
    let deferred = 0;
    const replacements: unknown[] = [];
    const approvals: unknown[] = [];
    const sessionId = "session";
    const workspaceRoot = "/workspace";
    const archive = { messages: [], assistantAux: [], llmHistory: [] };
    const call = (method: string, params?: unknown) => {
      const snapshot = { isBusy: busy, approvalLevel: "default", childSessions: [] };
      switch (method) {
        case "session.create":
          return { sessionId };
        case "session.attach":
          return {
            session: {
              sessionId,
              workspaceRoot,
              isBusy: busy,
              model: "running",
              ...(kind === "managed" && busy ? { configLocked: true } : {}),
            },
            snapshot,
          };
        case "session.readPresentation":
          return archive;
        case "session.replaceConfig":
          replacements.push(params);
          return { ok: true };
        case "session.setApprovalLevel":
          approvals.push(params);
          return { ok: true };
        case "session.poll":
          return { snapshot };
        default:
          return {};
      }
    };
    configureServerConnector(async () => ({
      client: {
        call: async <T>(method: string, params?: unknown) => call(method, params) as T,
        onDisconnect: () => () => {},
        onNotification: () => () => {},
        close: () => {},
      },
    }));
    onTestFinished(async () => {
      await closeSharedDesktopServerClient();
      resetServerConnectorForTests();
    });
    const modelRef = { providerId: "fixture", name: "selected" };
    const attach = () =>
      openRemoteDesktopRuntime({
        dataDir: "/data",
        sessionId,
        workspaceRoot,
        modelRef,
        approvalLevel: "bypass-approval",
        refreshDaemonConfig: true,
        onConfigDeferred: () => {
          deferred++;
        },
      });
    const viewer = await attach();
    expect(viewer.isBusy()).toBe(true);
    expect(deferred).toBe(1);
    expect(replacements).toEqual([]);
    expect(approvals).toEqual([]);
    await viewer.setApprovalLevel("bypass-approval");
    expect(approvals).toEqual([{ sessionId, approvalLevel: "bypass-approval" }]);
    await viewer.close();
    busy = false;
    const idle = await attach();
    expect(deferred).toBe(1);
    expect(replacements).toEqual([{ sessionId, modelRef }]);
    expect(approvals).toHaveLength(2);
    await idle.close();
  },
);

it("adopts a thread selection on passive attach, preserves its options on refresh and allows deliberate edits", async () => {
  const replacements: unknown[] = [];
  const sessionId = "thread";
  const workspaceRoot = "/workspace";
  const archive = { messages: [], assistantAux: [], llmHistory: [] };
  const selected = { providerId: "other", name: "chosen" };
  const threadModel = { ...selected, options: { thinkingEnabled: false, serviceTier: "fast" } };
  const snapshot = { isBusy: false, approvalLevel: "default", childSessions: [], threadModel };
  const call = (method: string, params?: unknown) => {
    switch (method) {
      case "session.create":
        return { sessionId };
      case "session.attach":
        return {
          session: {
            sessionId,
            workspaceRoot,
            model: selected.name,
            providerId: selected.providerId,
          },
          snapshot,
        };
      case "session.readPresentation":
        return archive;
      case "session.replaceConfig":
        replacements.push(params);
        return { ok: true };
      case "session.poll":
        return { snapshot };
      default:
        return {};
    }
  };
  configureServerConnector(async () => ({
    client: {
      call: async <T>(method: string, params?: unknown) => call(method, params) as T,
      onDisconnect: () => () => {},
      onNotification: () => () => {},
      close: () => {},
    },
  }));
  onTestFinished(async () => {
    await closeSharedDesktopServerClient();
    resetServerConnectorForTests();
  });
  const modelRef = { providerId: "primary", name: "default" };
  const options = {
    dataDir: "/data",
    sessionId,
    workspaceRoot,
    modelRef,
    approvalLevel: "default" as const,
  };
  const viewer = await openRemoteDesktopRuntime(options);
  expect(viewer.threadModel).toEqual(threadModel);
  expect(replacements).toEqual([]);
  await viewer.close();
  // The daemon may have switched a stored thread since the viewer last saw it.
  const stalePreferenceEdit = await openRemoteDesktopRuntime({
    ...options,
    refreshDaemonConfig: true,
    resetThreadOptions: true,
  });
  expect(stalePreferenceEdit.threadModel).toEqual(threadModel);
  expect(replacements).toEqual([]);
  await stalePreferenceEdit.close();
  for (const edit of [
    { modelRef: selected },
    { modelRef: selected, resetThreadOptions: true },
    { modelRef },
  ]) {
    const runtime = await openRemoteDesktopRuntime({
      ...options,
      refreshDaemonConfig: true,
      ...edit,
    });
    await runtime.close();
  }
  expect(replacements).toEqual([
    { sessionId, modelRef: selected, preserveThreadModel: true },
    { sessionId, modelRef: selected },
    { sessionId, modelRef },
  ]);
});

describe("parseSessionTurnFinishedNotification", () => {
  it("parses valid completed, failed, and cancelled notifications", () => {
    const completed = parseSessionTurnFinishedNotification({
      sessionId: "sess-1",
      stopReason: "completed",
      result: {
        kind: "completed",
        assistantText: "All set.",
        toolExecutions: [
          {
            toolCallId: "tc-1",
            toolName: "read_file",
            request: { name: "read_file", path: "README.md" },
            output: "ok",
            failed: false,
          },
          {
            toolCallId: "tc-2",
            toolName: "fetch_mcp_resource",
            request: { kind: "fetchMcpResource", server: "docs", uri: "file:///README.md" },
            output: "resource body",
            failed: false,
          },
          // Malformed entry is filtered out instead of crashing or leaking invalid shape
          { toolCallId: 123, request: null },
        ],
      },
    });
    expect(completed).toBeDefined();
    expect(completed?.result?.kind).toBe("completed");
    if (completed?.result?.kind === "completed") {
      expect(completed.result.assistantText).toBe("All set.");
      expect(completed.result.toolExecutions).toHaveLength(2);
      expect(completed.result.toolExecutions[0]?.toolCallId).toBe("tc-1");
      expect(completed.result.toolExecutions[1]?.toolCallId).toBe("tc-2");
    }

    const failed = parseSessionTurnFinishedNotification({
      sessionId: "sess-2",
      stopReason: "failed",
      result: {
        kind: "failed",
        error: "rate limited",
        providerError: {
          code: "rate_limit",
          status: 429,
          requestId: "req-1",
          providerId: "demo",
        },
        toolExecutions: [],
      },
    });
    expect(failed?.result?.kind).toBe("failed");
    if (failed?.result?.kind === "failed") {
      expect(failed.result.providerError).toEqual({
        code: "rate_limit",
        status: 429,
        requestId: "req-1",
        providerId: "demo",
      });
    }

    const failedMalformedDetail = parseSessionTurnFinishedNotification({
      sessionId: "sess-2b",
      stopReason: "failed",
      result: {
        kind: "failed",
        error: "upstream error",
        providerError: { status: "not-a-number" },
        toolExecutions: [],
      },
    });
    expect(failedMalformedDetail?.result?.kind).toBe("failed");
    if (failedMalformedDetail?.result?.kind === "failed") {
      expect(failedMalformedDetail.result.providerError).toBeUndefined();
    }

    const cancelled = parseSessionTurnFinishedNotification({
      sessionId: "sess-3",
      stopReason: "cancelled",
      clientTurnId: "turn-queued-1",
      queued: true,
    });
    expect(cancelled).toEqual({
      sessionId: "sess-3",
      stopReason: "cancelled",
      clientTurnId: "turn-queued-1",
      queued: true,
    });
  });

  it("rejects malformed stopReason or missing sessionId", () => {
    expect(parseSessionTurnFinishedNotification({ stopReason: "completed" })).toBeUndefined();
    expect(
      parseSessionTurnFinishedNotification({ sessionId: "sess-1", stopReason: "bogus" }),
    ).toBeUndefined();
  });
});

describe("RemoteDesktopRuntime event draining and subagent archive refresh (SESS-23)", () => {
  function setupProjection() {
    let notify!: (notification: { method: string; params?: unknown }) => void;
    const users: RemoteUserTurn[] = [];
    const runtime = new RemoteDesktopRuntime(
      {
        call: async <T>() => ({}) as T,
        onNotification(listener) {
          notify = listener;
          return () => {};
        },
        onDisconnect: () => () => {},
        close: () => {},
      },
      "session",
      {},
      undefined,
      undefined,
      undefined,
      (input) => users.push(input),
    );
    onTestFinished(() => runtime.dispose());
    const emit = (method: string, params: Record<string, unknown>) =>
      notify({ method, params: { sessionId: "session", ...params } });
    const finish = (assistantText: string, finishReason: string) =>
      emit("session.turnFinished", {
        stopReason: "completed",
        result: { kind: "completed", assistantText, finishReason, toolExecutions: [] },
      });
    return { runtime, users, emit, finish };
  }

  it("keeps each result behind its events and ahead of the next user even across light drains", () => {
    const { runtime, users, emit, finish } = setupProjection();
    const chunk = { kind: "assistant-chunk", text: "Partial" };
    emit("runtime.event", { presentationSequence: 1, event: chunk });
    finish("Partial", "length");
    emit("session.userTurnSubmitted", { presentationSequence: 2, text: "Next" });
    const next = { kind: "assistant-chunk", text: "Done" };
    emit("runtime.event", { presentationSequence: 3, event: next });
    finish("Done", "stop");

    expect(runtime.isBusy()).toBe(false);
    expect(runtime.takeCompletedTurnResult()).toBeUndefined();
    expect(runtime.drainEvents()).toEqual([chunk]);
    expect(runtime.drainEvents()).toEqual([]);
    expect(users).toEqual([]);
    expect(runtime.presentationSequence()).toBe(1);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ finishReason: "length" });
    expect(runtime.takeCompletedTurnResult()).toBeUndefined();
    expect(runtime.drainEvents()).toEqual([next]);
    expect(users.map((user) => user.text)).toEqual(["Next"]);
    expect(runtime.presentationSequence()).toBe(3);
    expect(runtime.needsProjection()).toBe(true);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ finishReason: "stop" });
    expect(runtime.needsProjection()).toBe(false);
  });

  it("holds a same-batch background notification behind the preceding failure without a user row", () => {
    const { runtime, emit, finish } = setupProjection();
    emit("session.turnFinished", {
      stopReason: "failed",
      result: { kind: "failed", error: "Failed", toolExecutions: [] },
    });
    const notice = { kind: "background-task-notification", content: "Task completed" };
    emit("runtime.event", { presentationSequence: 1, event: notice });
    finish("Acknowledged", "stop");
    expect(runtime.drainEvents()).toEqual([]);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ kind: "failed", error: "Failed" });
    expect(runtime.drainEvents()).toEqual([notice]);
    expect(runtime.takeCompletedTurnResult()).toMatchObject({ assistantText: "Acknowledged" });
    expect(runtime.needsProjection()).toBe(false);
  });

  it("preserves explicit in-turn delivery without inferring it from the sender", () => {
    const { runtime, users, emit } = setupProjection();
    const sender = { kind: "thread", threadId: "source" };
    emit("session.userTurnSubmitted", { text: "Wake", sender });
    emit("session.userTurnSubmitted", { text: "Update", sender, inTurn: true });
    runtime.drainEvents();
    expect(users).toEqual([
      { text: "Wake", sender, explicitWorkspaceFiles: [] },
      { text: "Update", sender, inTurn: true, explicitWorkspaceFiles: [] },
    ]);
  });

  it("preserves incomplete output and ignores result-less or queued finishes", () => {
    const { runtime, emit } = setupProjection();
    function finish(params: Record<string, unknown>) {
      emit("session.turnFinished", { stopReason: "completed", ...params });
      return runtime.takeCompletedTurnResult();
    }
    const result = {
      kind: "completed",
      assistantText: "Partial answer",
      finishReason: "length",
      toolExecutions: [],
    };
    expect(finish({ result })).toMatchObject({
      kind: "completed",
      assistantText: result.assistantText,
      finishReason: "length",
    });
    expect(finish({ result: { ...result, finishReason: "unknown" } })).toMatchObject({
      finishReason: "other",
    });
    expect(finish({})).toBeUndefined();
    expect(finish({ stopReason: "cancelled" })).toBeUndefined();
    expect(finish({ queued: true, result })).toBeUndefined();
    const complete = finish({ result: { ...result, finishReason: undefined } });
    expect(complete?.kind).toBe("completed");
    if (complete?.kind === "completed") expect(complete.finishReason).toBeUndefined();
  });

  it("drains queued events in order across userTurn barriers and handles re-entrant drains safely", () => {
    let notify!: (notification: { method: string; params?: unknown }) => void;
    const remoteUserTurns: string[] = [];
    const reentrantEvents: string[] = [];
    let runtime!: RemoteDesktopRuntime;

    const fakeClient = {
      call: async () => ({}),
      onNotification: (listener: (notification: { method: string; params?: unknown }) => void) => {
        notify = listener;
        return () => {};
      },
      onDisconnect: () => () => {},
      close: () => {},
    };

    runtime = new RemoteDesktopRuntime(
      fakeClient as never,
      "sess-drain",
      {},
      undefined,
      undefined,
      undefined,
      (turn) => {
        remoteUserTurns.push(turn.text);
        if (turn.text === "reentrant-turn") {
          for (const ev of runtime.drainEvents()) {
            if (ev.kind === "assistant-chunk") reentrantEvents.push(ev.text);
          }
        }
      },
    );

    notify({
      method: "runtime.event",
      params: {
        sessionId: "sess-drain",
        presentationSequence: 1,
        event: { kind: "assistant-chunk", text: "a" },
      },
    });
    notify({
      method: "runtime.event",
      params: {
        sessionId: "sess-drain",
        presentationSequence: 2,
        event: { kind: "assistant-chunk", text: "b" },
      },
    });
    notify({
      method: "session.userTurnSubmitted",
      params: {
        sessionId: "sess-drain",
        presentationSequence: 3,
        text: "reentrant-turn",
        explicitWorkspaceFiles: [],
      },
    });
    notify({
      method: "runtime.event",
      params: {
        sessionId: "sess-drain",
        presentationSequence: 4,
        event: { kind: "assistant-chunk", text: "c" },
      },
    });

    expect(runtime.needsProjection()).toBe(true);
    // First drain stops at the userTurn barrier after yielding chunks a and b.
    const batch1 = runtime.drainEvents();
    expect(batch1.map((e) => (e.kind === "assistant-chunk" ? e.text : e.kind))).toEqual(["a", "b"]);
    expect(runtime.needsProjection()).toBe(true);

    // Second drain processes userTurn (whose callback re-entrantly drains chunk c) without duplicating.
    const batch2 = runtime.drainEvents();
    expect(remoteUserTurns).toEqual(["reentrant-turn"]);
    expect(reentrantEvents).toEqual(["c"]);
    expect(batch2).toEqual([]);
    expect(runtime.needsProjection()).toBe(false);
  });

  it("refreshes native links in snapshot order and keeps separate calls to the same child", () => {
    const { runtime, emit } = setupProjection();
    const first = {
      sessionId: "00000000-0000-4000-8000-000000000001",
      parentToolCallId: "first",
      title: "Inspect",
      status: "running",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 1,
    };
    const second = { ...first, parentToolCallId: "second" };
    const other = { ...first, sessionId: "local" };
    emit("session.subagentEvents", {
      drains: [first, second, other].map((summary) => ({
        sessionId: summary.sessionId,
        parentToolCallId: summary.parentToolCallId,
        archive: { summary, llmHistory: [] },
      })),
    });
    const completed = { ...first, status: "completed", updatedAtUnixMs: 2 };
    const localUpdate = { ...other, title: "Local update" };
    emit("session.snapshot", {
      snapshot: { isBusy: true, childSessions: [first, localUpdate, second, completed] },
    });
    expect(runtime.childSessions()).toEqual([completed, localUpdate, second, completed]);
    expect(runtime.childSessionArchives().map((entry) => entry.summary)).toEqual([
      completed,
      second,
      other,
    ]);
  });

  it("fetches native subagent archives concurrently in ensureChildSessionArchivesFresh", async () => {
    const childIds = [
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000003",
    ];
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    const fakeClient = {
      call: async (method: string, params?: Record<string, unknown>) => {
        if (method === "session.readPresentation") {
          return { llmHistory: [], messages: [], assistantAux: [], subagentSessions: [] };
        }
        if (method === "session.subagentSessionArchive") {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise<void>((resolve) => {
            resolvers.push(() => {
              inFlight -= 1;
              resolve();
            });
            if (resolvers.length === childIds.length) {
              // Resolve in reverse order to verify deterministic upsert order.
              for (const fn of [...resolvers].reverse()) fn();
            }
          });
          return {
            summary: {
              sessionId: params?.["subagentSessionId"],
              parentToolCallId: params?.["parentToolCallId"],
              title: `Child ${params?.["parentToolCallId"]}`,
              status: "completed",
            },
            llmHistory: [{ role: "user", content: "hi" }],
          };
        }
        return {};
      },
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      close: () => {},
    };

    const runtime = new RemoteDesktopRuntime(fakeClient as never, "sess-parent", {});
    (runtime as unknown as { snapshot: Record<string, unknown> }).snapshot = {
      ...(runtime as unknown as { snapshot: Record<string, unknown> }).snapshot,
      childSessions: childIds.map((sessionId, idx) => ({
        sessionId,
        parentToolCallId: `ptc-${idx}`,
        title: `Child ${idx}`,
        status: "running",
      })),
    };

    await runtime.ensureChildSessionArchivesFresh();
    expect(maxInFlight).toBe(3);
    expect(runtime.childSessionArchives().map((a) => a.summary.sessionId)).toEqual(childIds);
  });
});
