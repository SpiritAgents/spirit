import i18n from "@spiritagent/i18n/host";
import type { ForkSessionRequest } from "@spiritagent/api/types";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { isSessionBundleBusy, type SessionBundle } from "./session-bundle.js";
import type { SessionActivationContext } from "./session-activation.js";
import {
  ensureStoredSessionBundleRegistered,
  finishSessionActivationCommand,
} from "./session-activation.js";
import { forkDaemonSession } from "./daemon-sessions.js";

export interface ForkSessionHostContext extends SessionActivationContext {
  notifySessionListUpdated?(): void;
}

export async function persistForkSource(
  ctx: Pick<SessionActivationContext, "persistSessionBundle" | "runSessionEndForBundle">,
  source: SessionBundle,
): Promise<void> {
  await ctx.runSessionEndForBundle?.(source, "switch");
  await ctx.persistSessionBundle(source);
  const runtime = source.runtime;
  // Persistence queues timeline writes optimistically. A failed write invalidates
  // the fingerprints, so retry once with every turn before resolving message IDs.
  await runtime?.timelinePushesSettled();
  if (runtime && !source.persisted.timeline) {
    await ctx.persistSessionBundle(source);
    await runtime.timelinePushesSettled();
  }
  if (!source.persisted.timeline) {
    throw new Error("Could not save the conversation before forking.");
  }
}

/** Copies a session in the daemon and loads the copy; the foreground does not change. */
export async function forkSessionBundle(
  ctx: SessionActivationContext,
  sourceBundle: SessionBundle | undefined,
  request: ForkSessionRequest,
): Promise<SessionBundle> {
  if (!sourceBundle?.activeSession) {
    throw new Error("Session not found.");
  }
  if (sourceBundle.activeSession.readOnly) {
    throw new Error(i18n.t("error.forkReadOnlySession"));
  }
  if (
    isSessionBundleBusy(sourceBundle) ||
    sourceBundle.runtime?.currentPendingApproval() !== undefined ||
    sourceBundle.runtime?.currentPendingQuestions() !== undefined
  ) {
    throw new Error(i18n.t("error.runtimeBusy"));
  }
  await persistForkSource(ctx, sourceBundle);

  const { sessionId } = await forkDaemonSession({
    sessionId: sourceBundle.id,
    ...(request.messageId !== undefined
      ? {
          anchor: {
            messageId: request.messageId,
            ...(request.listIndex !== undefined ? { listIndex: request.listIndex } : {}),
          },
        }
      : {}),
  });
  const forkBundle = await ensureStoredSessionBundleRegistered(ctx, sessionId);
  if (!forkBundle) {
    throw new Error(i18n.t("error.hostNotInitialized"));
  }
  forkBundle.activeModel = sourceBundle.activeModel;
  return forkBundle;
}

export async function forkSessionCommand(
  ctx: ForkSessionHostContext,
  request: ForkSessionRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });

    const targetSessionId = request.sessionId?.trim();
    const registry = ctx.sessionRegistry();
    const forkBundle = await forkSessionBundle(
      ctx,
      targetSessionId ? registry.get(targetSessionId) : registry.getActive(),
      request,
    );

    registry.activate(forkBundle);
    await finishSessionActivationCommand(ctx, forkBundle, { sessionStartSource: "open" });

    ctx.notifySessionListUpdated?.();
    ctx.setLastRuntimeError("");
    ctx.scheduleSessionExtensionWarmup({
      type: "onSessionOpened",
      detail: {
        sessionId: forkBundle.id,
        displayName: forkBundle.activeSession?.displayName ?? "",
      },
    });
    return ctx.buildSnapshot();
  });
}
