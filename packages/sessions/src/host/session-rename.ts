import i18n from "@spiritagent/i18n/host";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { SessionActivationContext } from "./session-activation.js";
import { updateDaemonSession } from "./daemon-sessions.js";

export interface SessionRenameContext extends SessionActivationContext {
  bundleRuntimeIsBusy(sessionId: string): boolean;
  notifySessionListUpdated(): void;
  emitLiveSnapshotUpdate(): void;
}

export async function renameSessionCommand(
  ctx: SessionRenameContext,
  sessionId: string,
  displayName: string,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });

    const id = sessionId.trim();
    if (!id) {
      throw new Error(i18n.t("error.invalidSessionId"));
    }

    const title = displayName.trim();
    if (!title) {
      throw new Error(i18n.t("error.emptyThreadDisplayName"));
    }

    if (ctx.bundleRuntimeIsBusy(id)) {
      throw new Error(i18n.t("error.cannotRenameBusyThread"));
    }

    await updateDaemonSession(id, { title });
    const bundle = ctx.sessionRegistry().get(id);
    if (bundle?.activeSession) {
      bundle.activeSession.displayName = title;
    }
    if (ctx.sessionRegistry().activeSessionId() === id) {
      ctx.emitLiveSnapshotUpdate();
    }
    ctx.notifySessionListUpdated();
    ctx.setLastRuntimeError("");
    return ctx.buildSnapshot();
  });
}
