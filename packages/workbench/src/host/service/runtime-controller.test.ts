import { expect, it, vi } from "vitest";
import { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import type { ServerNotificationListener } from "@spiritagent/sessions/host/server-connector";
import { createEmptySessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  type SessionTurnOrchestratorContext,
  submitUserTurnAfterInitializedCommand,
  tickSessionCommand,
} from "@spiritagent/sessions/host/session-turn-orchestrator";
import { RuntimeController } from "./runtime-controller.js";
import type { WorkbenchServiceContext } from "./service-context.js";

function projectionHarness() {
  const bundle = createEmptySessionBundle("/workspace", { id: "session" });
  const controller = new RuntimeController({
    setLastRuntimeError: () => {},
  } as unknown as WorkbenchServiceContext);
  vi.spyOn(controller, "requestThrottledLiveSnapshotEmit").mockImplementation(() => {});
  let notify!: ServerNotificationListener;
  const archive = { llmHistory: [], messages: [], assistantAux: [] };
  const runtime = new RemoteDesktopRuntime(
    {
      call: async <T>() => archive as T,
      onNotification(listener) {
        notify = listener;
        return () => {};
      },
      onDisconnect: () => () => {},
      close: () => {},
    },
    bundle.id,
    archive,
    undefined,
    undefined,
    undefined,
    (input) => controller.projectRemoteUserTurn(bundle, input),
  );
  bundle.runtime = runtime;
  const ctx = {
    requireState: () => ({ workspaceRoot: bundle.workspaceRoot }),
    clearAssistantContinuationMarkers: () => controller.clearAssistantContinuationMarkers(bundle),
    resetStreamingPlacementState: () => controller.resetStreamingPlacementState(false, bundle),
    allocateMessageId: () => controller.allocateMessageId(bundle),
    dispatchUserMessageExtensionEvent: async () => {},
    refreshArchiveFromRuntime: () => controller.refreshArchiveFromRuntime(bundle),
    refreshTodoSnapshotForBundle: async () => {},
    buildSnapshot: () => ({}),
    orchestrationFor: () => controller.orchestrationFor(bundle),
    bundleNeedsRuntimeProjection: () => runtime.needsProjection(),
    requestLiveSnapshotEmit: () => {},
    syncSubagentToolStreamingOutput: () => {},
    persistSessionBundle: async () => {},
    flushDeferredRuntimeRefreshIfIdle: async () => {},
  } as unknown as SessionTurnOrchestratorContext;
  const emit = (method: string, params: Record<string, unknown>) =>
    notify({ method, params: { sessionId: bundle.id, ...params } });
  const answer = (text: string, finishReason: "length" | "stop") => {
    emit("runtime.event", { event: { kind: "begin-assistant-response" } });
    emit("runtime.event", { event: { kind: "assistant-chunk", text } });
    emit("runtime.event", { event: { kind: "assistant-response-completed" } });
    emit("session.turnFinished", {
      stopReason: "completed",
      result: { kind: "completed", assistantText: text, finishReason, toolExecutions: [] },
    });
  };
  return {
    bundle,
    runtime,
    emit,
    answer,
    ctx,
    tick: (light = false) => tickSessionCommand(ctx, bundle, { light }),
  };
}

it("settles a remote result before a local submission can open another turn", async () => {
  const { bundle, ctx, emit, answer } = projectionHarness();
  emit("session.userTurnSubmitted", { text: "Remote" });
  answer("Partial", "length");
  await submitUserTurnAfterInitializedCommand(ctx, "Local", { bundle });
  expect(bundle.messages.map((row) => [row.content, row.turnOutcome])).toEqual([
    ["Remote", undefined],
    ["Partial", "incomplete"],
    ["Local", undefined],
  ]);
});

it("projects queued finishes in order before synchronizing an idle session", async () => {
  const { bundle, runtime, emit, answer, tick } = projectionHarness();
  emit("session.userTurnSubmitted", { text: "First" });
  answer("Partial", "length");
  emit("session.userTurnSubmitted", { text: "Second" });
  answer("Done", "stop");
  expect(runtime.isBusy()).toBe(false);
  await tick(true);
  await tick(true);
  expect(bundle.messages.map((row) => row.content)).toEqual(["First", "Partial"]);
  expect(runtime.needsProjection()).toBe(true);
  await tick();
  expect(bundle.messages.map((row) => [row.content, row.turnOutcome])).toEqual([
    ["First", undefined],
    ["Partial", "incomplete"],
    ["Second", undefined],
    ["Done", "completed"],
  ]);
  expect(runtime.needsProjection()).toBe(false);
});

it("keeps a tool and a delivered thread message in one turn but opens a new turn on wake", async () => {
  const { bundle, emit, answer, tick } = projectionHarness();
  const sender = { kind: "thread", threadId: "source", title: "Source" };
  emit("session.userTurnSubmitted", { text: "Start" });
  await tick();
  const timeline = bundle.messageTimeline;
  timeline.beginAssistantSegment();
  timeline.upsertToolMessage("read", {
    toolCallId: "read",
    toolName: "read_file",
    phase: "succeeded",
    headline: "Read",
    detailLines: [],
  });
  emit("session.userTurnSubmitted", { text: "Update", sender, inTurn: true });
  answer("Handled", "stop");
  emit("session.userTurnSubmitted", { text: "Wake", sender });
  answer("Partial", "length");
  await tick();
  expect(timeline.persistableTurnCount()).toBe(2);
  expect(
    bundle.messages.map((row) => [
      row.tool?.toolCallId ?? row.content,
      row.sender,
      row.turnOutcome,
    ]),
  ).toEqual([
    ["Start", undefined, undefined],
    ["read", undefined, "completed"],
    ["Update", sender, undefined],
    ["Handled", undefined, "completed"],
    ["Wake", sender, undefined],
    ["Partial", undefined, "incomplete"],
  ]);
});
