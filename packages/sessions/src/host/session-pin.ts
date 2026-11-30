import i18n from "../lib/i18n-host.js";
import type { DesktopSnapshot } from "../types.js";
import type { SessionActivationContext } from "./session-activation.js";
import { updateDaemonSession } from "./daemon-sessions.js";

export interface SessionPinContext extends SessionActivationContext {
  notifySessionListUpdated(): void;
  emitLiveSnapshotUpdate(): void;
}

export async function setSessionPinnedCommand(
  ctx: SessionPinContext,
  sessionId: string,
  pinned: boolean,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });

    const id = sessionId.trim();
    if (!id) {
      throw new Error(i18n.t("error.invalidSessionPath"));
    }

    const stored = await updateDaemonSession(id, { pinned });
    const bundle = ctx.sessionRegistry().get(id);
    if (bundle) {
      bundle.pinnedAtUnixMs = stored.pinnedAtUnixMs;
    }
    if (ctx.sessionRegistry().activeSessionId() === id) {
      ctx.emitLiveSnapshotUpdate();
    }
    ctx.notifySessionListUpdated();
    ctx.setLastRuntimeError("");
    return ctx.buildSnapshot();
  });
}
