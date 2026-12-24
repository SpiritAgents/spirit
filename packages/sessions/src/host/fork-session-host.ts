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
  isConversationBusy(): boolean;
  isActiveSessionReadOnly(): boolean;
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

export async function forkSessionCommand(
  ctx: ForkSessionHostContext,
  request: ForkSessionRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    ctx.clearSubagentViewerTarget();

    const targetSessionId = request.sessionId?.trim();
    const sourceBundle = targetSessionId
      ? ctx.sessionRegistry().get(targetSessionId)
      : ctx.sessionRegistry().getActive();
    if (!sourceBundle?.activeSession) {
      throw new Error(targetSessionId ? "Session not found." : i18n.t("error.hostNotInitialized"));
    }

    const isSourceForeground = ctx.sessionRegistry().getActive() === sourceBundle;
    if (
      sourceBundle.activeSession.readOnly ||
      (isSourceForeground && ctx.isActiveSessionReadOnly())
    ) {
      throw new Error(i18n.t("error.forkReadOnlySession"));
    }
    if (isSessionBundleBusy(sourceBundle) || (isSourceForeground && ctx.isConversationBusy())) {
      throw new Error(i18n.t("error.runtimeBusy"));
    }
    await persistForkSource(ctx, sourceBundle);

    const { sessionId: forkSessionId, displayName: forkDisplayName } = await forkDaemonSession({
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
    const forkBundle = await ensureStoredSessionBundleRegistered(ctx, forkSessionId);
    if (!forkBundle) {
      throw new Error(i18n.t("error.hostNotInitialized"));
    }
    forkBundle.activeModel = sourceBundle.activeModel;

    ctx.sessionRegistry().activate(forkBundle);
    await finishSessionActivationCommand(ctx, forkBundle, { sessionStartSource: "open" });

    ctx.notifySessionListUpdated?.();
    ctx.setLastRuntimeError("");
    ctx.scheduleSessionExtensionWarmup({
      type: "onSessionOpened",
      detail: { sessionId: forkBundle.id, displayName: forkDisplayName },
    });
    return ctx.buildSnapshot();
  });
}
