import { describe, expect, it, onTestFinished } from "vitest";

import {
  closeSharedDesktopServerClient,
  openRemoteDesktopRuntime,
  parseSessionTurnFinishedNotification,
  RemoteDesktopRuntime,
} from "./remote-runtime.js";
import { configureServerConnector, resetServerConnectorForTests } from "./server-connector.js";

it("preserves a managed turn's model and revoked approval on attach, then syncs when idle", async () => {
  let locked = true;
  const replacements: unknown[] = [];
  const approvals: unknown[] = [];
  const sessionId = "session";
  const workspaceRoot = "/workspace";
  const archive = { messages: [], assistantAux: [], llmHistory: [] };
  const call = (method: string, params?: unknown) => {
    const snapshot = { isBusy: locked, approvalLevel: "default", childSessions: [] };
    switch (method) {
      case "session.create":
        return { sessionId };
      case "session.attach":
        return {
          session: { sessionId, workspaceRoot, configLocked: locked, model: "running" },
          snapshot,
        };
      case "session.exportArchive":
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
      archive,
      modelRef,
      approvalLevel: "bypass-approval",
      refreshDaemonConfig: true,
    });
  const viewer = await attach();
  expect(viewer.isBusy()).toBe(true);
  expect(replacements).toEqual([]);
  expect(approvals).toEqual([]);
  await viewer.setApprovalLevel("bypass-approval");
  expect(approvals).toEqual([{ sessionId, approvalLevel: "bypass-approval" }]);
  await viewer.close();
  locked = false;
  const idle = await attach();
  expect(replacements).toEqual([{ sessionId, modelRef }]);
  expect(approvals).toHaveLength(2);
  await idle.close();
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
      { llmHistory: [], messages: [], assistantAux: [] },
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
        if (method === "session.exportArchive") {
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

    const runtime = new RemoteDesktopRuntime(fakeClient as never, "sess-parent", {
      llmHistory: [],
      messages: [],
      assistantAux: [],
    });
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
