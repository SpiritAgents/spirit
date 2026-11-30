import { randomUUID } from "node:crypto";

import type { JsonObject } from "@spiritagent/agent-core";

import {
  buildAutomationTriggerMessage,
  createHostAutomationStore,
  defaultAutomationRunTriggerContext,
  type AutomationRunTriggerContext,
  type HostAutomationDefinition,
  type HostAutomationRun,
} from "@spiritagent/automations";
import {
  AutomationConversationProjection,
  runAutomationStreamingTurn,
} from "./automation-conversation-projection.js";

import {
  createAutomationRuntime,
  disposeAutomationRuntime,
  type AutomationRuntimeHandle,
} from "./automation-runtime.js";
import { normalizeTimelineSnapshotForPersistence } from "@spiritagent/sessions/host/chat-schema";
import {
  createPersistedSessionState,
  pushChangedTimelines,
} from "@spiritagent/sessions/host/session-persistence";
import { modelExistsInProvider, modelRefKey } from "@spiritagent/config";
import {
  resolveApiKeyForConfigModel,
  spiritDataDir,
  type DesktopConfigFile,
} from "@spiritagent/sessions/host/storage";
import type { DesktopHostRuntime } from "@spiritagent/sessions/host/runtime";
import { latestTurnFinalReply } from "@spiritagent/sessions/host/turn-final-reply";
import { createSessionId } from "@spiritagent/sessions/session-id";

export const AUTOMATION_RUN_MAX_GUARD_ROUNDS = 200;

export interface RunDesktopAutomationOnceInput {
  definition: HostAutomationDefinition;
  config: DesktopConfigFile;
  triggerContext?: AutomationRunTriggerContext;
  triggerEvent?: { id: string; checkpoint: JsonObject };
}

export interface RunDesktopAutomationOnceDeps {
  onRunUpdated?(automationId: string): void;
  onRunFinished?(
    definition: HostAutomationDefinition,
    run: HostAutomationRun,
    finalReply: string,
  ): void;
  notifySessionListUpdated?(): void;
  /** Called when the run's session has new stored content a host may be showing. */
  reloadSession?(sessionId: string): void | Promise<void>;
}

export async function runDesktopAutomationOnce(
  input: RunDesktopAutomationOnceInput,
  deps: RunDesktopAutomationOnceDeps,
): Promise<HostAutomationRun | undefined> {
  const store = createHostAutomationStore(spiritDataDir());
  const activeRun = await store.getActiveRun(input.definition.id);
  if (activeRun) {
    return undefined;
  }

  const runId = randomUUID();
  const startedAtUnixMs = Date.now();
  // `HostAutomationRun.sessionPath` holds the ID of the run's session.
  const sessionPath = createSessionId();

  let run: HostAutomationRun;
  if (input.triggerEvent) {
    const consumed = await store.consumeAutomationTriggerEvent(
      input.definition.id,
      {
        id: runId,
        automationId: input.definition.id,
        sessionPath,
        status: "running",
        startedAtUnixMs,
      },
      {
        eventId: input.triggerEvent.id,
        checkpoint: input.triggerEvent.checkpoint,
      },
    );
    if (!consumed.created) {
      return undefined;
    }
    run = consumed.run;
  } else {
    run = await store.addRun(input.definition.id, {
      id: runId,
      automationId: input.definition.id,
      sessionPath,
      status: "running",
      startedAtUnixMs,
    });
  }
  deps.onRunUpdated?.(input.definition.id);

  let runtimeHandle: AutomationRuntimeHandle | undefined;
  let projection: AutomationConversationProjection | undefined;
  const persisted = createPersistedSessionState();

  try {
    const modelRef = input.definition.modelRef;
    if (!modelExistsInProvider(input.config.providers, modelRef.providerId, modelRef.name)) {
      throw new Error(`Model not found: ${modelRefKey(modelRef)}`);
    }
    const apiKey = await resolveApiKeyForConfigModel(input.config, modelRef);
    if (!apiKey) {
      throw new Error(`Missing API key for model: ${modelRefKey(modelRef)}`);
    }

    const runtimeInput: Parameters<typeof createAutomationRuntime>[0] = {
      definition: input.definition,
      config: input.config,
      sessionId: sessionPath,
      runId,
      title: `${input.definition.title} · ${formatRunTimestamp(startedAtUnixMs)}`,
    };

    runtimeHandle = await createAutomationRuntime(runtimeInput);
    const runtime = runtimeHandle.runtime;
    const triggerContext =
      input.triggerContext ?? defaultAutomationRunTriggerContext(input.definition);
    const llmUserMessage = buildAutomationTriggerMessage({
      overview: input.definition.overview,
      trigger: input.definition.trigger,
      context: triggerContext,
    });

    projection = AutomationConversationProjection.create();
    projection.bindRuntime(runtime);
    projection.beginUserTurn(input.definition.overview);

    let result = await runAutomationStreamingTurn(runtime, projection, async () => {
      await runtime.startUserTurnStreaming(llmUserMessage);
      // The daemon lists the run's session from its first turn on.
      deps.notifySessionListUpdated?.();
    });

    for (let guard = 0; guard < AUTOMATION_RUN_MAX_GUARD_ROUNDS; guard += 1) {
      if (runtimeHandle.consumeTrustBlocked()) {
        run = await store.updateRun(input.definition.id, runId, { status: "blocked" });
        await persistAutomationSession(deps, sessionPath, runtime, projection, persisted);
        deps.onRunUpdated?.(input.definition.id);
        deps.notifySessionListUpdated?.();
        return run;
      }
      if (result.kind === "requires-approval") {
        if (input.definition.approvalLevel === "bypass-approval") {
          const requestId = result.approval.requestId;
          result = await runAutomationStreamingTurn(runtime, projection, async () => {
            await runtime.continuePendingApproval({ kind: "allow" }, requestId);
          });
          continue;
        }
        run = await store.updateRun(input.definition.id, runId, { status: "blocked" });
        await persistAutomationSession(deps, sessionPath, runtime, projection, persisted);
        deps.onRunUpdated?.(input.definition.id);
        deps.notifySessionListUpdated?.();
        return run;
      }
      if (result.kind === "requires-questions") {
        if (input.definition.approvalLevel === "bypass-approval") {
          const requestId = result.questions.requestId;
          result = await runAutomationStreamingTurn(runtime, projection, async () => {
            await runtime.continuePendingQuestions({ status: "skipped" }, requestId);
          });
          continue;
        }
        run = await store.updateRun(input.definition.id, runId, { status: "blocked" });
        await persistAutomationSession(deps, sessionPath, runtime, projection, persisted);
        deps.onRunUpdated?.(input.definition.id);
        deps.notifySessionListUpdated?.();
        return run;
      }
      if (result.kind === "failed") {
        throw new Error(result.error);
      }
      break;
    }

    if (result.kind !== "completed") {
      throw new Error(`Automation run did not complete: ${result.kind}`);
    }

    await persistAutomationSession(deps, sessionPath, runtime, projection, persisted);

    run = await store.updateRun(input.definition.id, runId, {
      status: "completed",
      completedAtUnixMs: Date.now(),
    });
    deps.onRunUpdated?.(input.definition.id);
    deps.notifySessionListUpdated?.();
    return run;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (runtimeHandle && projection) {
      try {
        await persistAutomationSession(
          deps,
          sessionPath,
          runtimeHandle.runtime,
          projection,
          persisted,
        );
      } catch {
        // Best-effort partial persist for failed runs.
      }
    }
    run = await store.updateRun(input.definition.id, runId, {
      status: "failed",
      completedAtUnixMs: Date.now(),
      error: message,
    });
    deps.onRunUpdated?.(input.definition.id);
    deps.notifySessionListUpdated?.();
    return run;
  } finally {
    if (run.status !== "running") {
      deps.onRunFinished?.(
        input.definition,
        run,
        projection ? latestTurnFinalReply(projection.toMessages()) : "",
      );
    }
    if (runtimeHandle) {
      await disposeAutomationRuntime(runtimeHandle);
    }
  }
}

/**
 * Stores the run's timeline in its session, the way any session's timeline is stored: the
 * turns that changed, and only once the runtime has settled.
 */
async function persistAutomationSession(
  deps: RunDesktopAutomationOnceDeps,
  sessionId: string,
  runtime: DesktopHostRuntime,
  projection: AutomationConversationProjection,
  persisted: ReturnType<typeof createPersistedSessionState>,
): Promise<void> {
  pushChangedTimelines(persisted, runtime, {
    timeline: normalizeTimelineSnapshotForPersistence(projection.timelineSnapshot()),
  });
  await runtime.timelinePushesSettled();
  await deps.reloadSession?.(sessionId);
}

function formatRunTimestamp(unixMs: number): string {
  const date = new Date(unixMs);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
