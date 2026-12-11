import { randomUUID } from "node:crypto";

import {
  buildAutomationTriggerMessage,
  createHostAutomationStore,
  defaultAutomationRunTriggerContext,
  type HostAutomationDefinition,
  type HostAutomationRun,
} from "@spiritagent/automations";
import { createSessionId } from "@spiritagent/sessions/session-id";

import type { SessionLifecycleEvent } from "../session-manager.js";
import { optionalBoolean, requireNonEmptyString } from "./params.js";
import type { HostRpcHandlerMap } from "./types.js";

const AUTOMATION_RUN_MAX_GUARD_ROUNDS = 200;

async function resolveAutomationBySelector(
  store: ReturnType<typeof createHostAutomationStore>,
  selector: string,
): Promise<HostAutomationDefinition> {
  const trimmed = selector.trim();
  const summaries = await store.listSummaries();
  const exactIdMatch = summaries.find((item) => item.id === trimmed);
  if (exactIdMatch) {
    const resolved = await store.get(exactIdMatch.id);
    if (resolved) {
      return resolved.definition;
    }
  }
  const lower = trimmed.toLowerCase();
  const matches = summaries.filter(
    (item) => item.id.startsWith(trimmed) || item.title.toLowerCase() === lower,
  );
  if (matches.length === 1) {
    const resolved = await store.get(matches[0]!.id);
    if (resolved) {
      return resolved.definition;
    }
  }
  if (matches.length > 1) {
    throw new Error(`Multiple automations match "${trimmed}". Specify the full automation ID.`);
  }
  throw new Error(`Automation not found: ${trimmed}`);
}

export const automationHandlers: HostRpcHandlerMap = {
  "host.listAutomations": async (_params, ctx) => {
    const store = createHostAutomationStore(ctx.spiritDataDir);
    return { items: await store.listSummaries() };
  },

  "host.toggleAutomation": async (params, ctx) => {
    const selector = requireNonEmptyString(params, "id");
    const store = createHostAutomationStore(ctx.spiritDataDir);
    const target = await resolveAutomationBySelector(store, selector);
    const requestedEnabled = optionalBoolean(params, "enabled");
    const nextEnabled = requestedEnabled !== undefined ? requestedEnabled : !target.enabled;
    const updated = await store.update(target.id, { enabled: nextEnabled });
    return {
      id: updated.id,
      title: updated.title,
      enabled: updated.enabled,
    };
  },

  "host.runAutomation": async (params, ctx) => {
    const selector = requireNonEmptyString(params, "id");
    const store = createHostAutomationStore(ctx.spiritDataDir);
    const target = await resolveAutomationBySelector(store, selector);
    const activeRun = await store.getActiveRun(target.id);
    if (activeRun) {
      throw new Error(`Automation "${target.title}" already has an active run (${activeRun.id}).`);
    }
    const runId = randomUUID();
    const startedAtUnixMs = Date.now();
    const sessionId = createSessionId();
    await store.addRun(target.id, {
      id: runId,
      automationId: target.id,
      sessionId,
      status: "running",
      startedAtUnixMs,
    });
    let sessionCreated = false;
    let stopWatching: (() => void) | undefined;
    let settled = false;
    let guardRounds = 0;

    const settleRun = (
      patch: Partial<Pick<HostAutomationRun, "status" | "completedAtUnixMs" | "error">>,
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      stopWatching?.();
      stopWatching = undefined;
      void (async () => {
        try {
          await ctx.sessions.closeSession?.(sessionId);
        } catch {
          // Best-effort disposal of the temporary automation session.
        }
        try {
          await store.updateRun(target.id, runId, patch);
        } catch {
          // Best-effort run state persistence.
        }
      })();
    };

    const handleLifecycleEvent = (event: SessionLifecycleEvent): void => {
      if (settled) {
        return;
      }
      if (event.kind === "approval-requested") {
        if (target.approvalLevel === "bypass-approval") {
          guardRounds += 1;
          if (guardRounds > AUTOMATION_RUN_MAX_GUARD_ROUNDS) {
            settleRun({
              status: "failed",
              completedAtUnixMs: Date.now(),
              error: "Automation run exceeded maximum auto-approval rounds.",
            });
            return;
          }
          void ctx.sessions
            .replyPendingApproval(sessionId, { kind: "allow" }, event.requestId)
            .catch((error: unknown) => {
              settleRun({
                status: "failed",
                completedAtUnixMs: Date.now(),
                error: error instanceof Error ? error.message : String(error),
              });
            });
          return;
        }
        settleRun({ status: "blocked" });
        return;
      }
      if (event.kind === "questions-requested") {
        if (target.approvalLevel === "bypass-approval") {
          guardRounds += 1;
          if (guardRounds > AUTOMATION_RUN_MAX_GUARD_ROUNDS) {
            settleRun({
              status: "failed",
              completedAtUnixMs: Date.now(),
              error: "Automation run exceeded maximum auto-continue rounds.",
            });
            return;
          }
          void ctx.sessions
            .replyPendingQuestions(sessionId, { status: "skipped" }, event.requestId)
            .catch((error: unknown) => {
              settleRun({
                status: "failed",
                completedAtUnixMs: Date.now(),
                error: error instanceof Error ? error.message : String(error),
              });
            });
          return;
        }
        settleRun({ status: "blocked" });
        return;
      }
      if (event.kind === "turn-finished") {
        if (event.stopReason === "completed") {
          settleRun({
            status: "completed",
            completedAtUnixMs: Date.now(),
          });
        } else if (event.stopReason === "failed") {
          settleRun({
            status: "failed",
            completedAtUnixMs: Date.now(),
            error: event.result?.kind === "failed" ? event.result.error : "Automation run failed.",
          });
        } else {
          settleRun({
            status: "failed",
            completedAtUnixMs: Date.now(),
            error: "Automation run was cancelled.",
          });
        }
        return;
      }
      if (event.kind === "closed") {
        settleRun({
          status: "failed",
          completedAtUnixMs: Date.now(),
          error: "Automation session was closed before completion.",
        });
      }
    };

    try {
      await ctx.sessions.createSession({
        workspaceRoot: target.workspaceRoot,
        hostKind: "cli",
        sessionId,
        title: `${target.title} · ${new Date(startedAtUnixMs).toISOString().slice(0, 16).replace("T", " ")}`,
        sessionKind: "automation",
        origin: { automationId: target.id, automationRunId: runId },
        modelRef: target.modelRef,
        ...(target.effort ? { effort: target.effort } : {}),
        approvalLevel: target.approvalLevel,
      });
      sessionCreated = true;
      stopWatching = ctx.sessions.watchSessionLifecycle?.(sessionId, handleLifecycleEvent);
      const triggerContext = defaultAutomationRunTriggerContext(target);
      const prompt = buildAutomationTriggerMessage({
        overview: target.overview,
        trigger: target.trigger,
        context: triggerContext,
      });
      await ctx.sessions.submitUserTurn(sessionId, { text: prompt });
      return {
        automationId: target.id,
        title: target.title,
        runId,
        sessionId,
        status: "running",
      };
    } catch (err) {
      settled = true;
      stopWatching?.();
      stopWatching = undefined;
      if (sessionCreated) {
        await ctx.sessions.closeSession?.(sessionId)?.catch(() => {});
      }
      const message = err instanceof Error ? err.message : String(err);
      await store.updateRun(target.id, runId, {
        status: "failed",
        completedAtUnixMs: Date.now(),
        error: message,
      });
      throw err;
    }
  },
};
