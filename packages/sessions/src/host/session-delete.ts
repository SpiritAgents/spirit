import i18n from "@spiritagent/i18n/host";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import {
  ensureStoredSessionBundleRegistered,
  finishSessionActivationCommand,
  type SessionActivationContext,
} from "./session-activation.js";
import type { SessionBundle } from "./session-bundle.js";
import type { SessionSplitHostContext } from "./session-split.js";
import { isEphemeralDebugSessionId } from "./sessions.js";
import { deleteDaemonSession } from "./daemon-sessions.js";

export interface SessionDeleteContext
  extends
    SessionActivationContext,
    Pick<SessionSplitHostContext, "visiblePaneSessionIds" | "setVisiblePaneSessionIds"> {
  removeEphemeralSession(sessionId: string): void;
  bundleRuntimeIsBusy(sessionId: string): boolean;
  /** Detaches from the bundle's daemon session before the session is deleted. */
  disposeSessionRuntime(bundle: SessionBundle): Promise<void>;
}

export async function deleteSessionCommand(
  ctx: SessionDeleteContext,
  sessionId: string,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });

    const deletedId = sessionId.trim();
    if (!deletedId) {
      throw new Error(i18n.t("error.invalidSessionId"));
    }

    if (ctx.bundleRuntimeIsBusy(deletedId)) {
      throw new Error(i18n.t("error.cannotDeleteBusyThread"));
    }

    const state = ctx.requireState();
    const registry = ctx.sessionRegistry();
    const activeId = registry.activeSessionId();
    const wasActive = activeId === deletedId;
    const closingBundle = wasActive ? registry.getActive() : undefined;

    if (closingBundle) {
      await ctx.runSessionEndForBundle?.(closingBundle, "close");
    }

    const visibleSessionIds = ctx.visiblePaneSessionIds();
    const deletedFromMultiPane =
      visibleSessionIds.length > 1 && visibleSessionIds.some((entry) => entry === deletedId);
    const nextVisible = deletedFromMultiPane
      ? visibleSessionIds.filter((entry) => entry !== deletedId)
      : visibleSessionIds;
    const needsSuccessor = wasActive || !registry.hasActive();

    // Preload the successor: finish loading it before removing the old bundle,
    // so that "remove old bundle → establish new active" below completes atomically and synchronously,
    // avoiding a dangling activeId across an await (the throttled snapshot timer firing in the await gap would crash in requireActive).
    let successor: SessionBundle | undefined;
    if (needsSuccessor && deletedFromMultiPane) {
      for (const visibleId of nextVisible) {
        let candidate = registry.get(visibleId);
        if (!candidate) {
          try {
            candidate = (await ensureStoredSessionBundleRegistered(ctx, visibleId)) ?? undefined;
          } catch {
            // the persisted layout may reference a deleted session
          }
        }
        if (candidate) {
          successor = candidate;
          break;
        }
      }
    }

    const deletedBundle = registry.get(deletedId);
    if (deletedBundle) {
      await ctx.disposeSessionRuntime(deletedBundle);
    }

    // —— atomic section start: remove the old bundle and synchronously establish the new active; no await allowed in between ——
    registry.remove(deletedId);
    if (deletedFromMultiPane) {
      ctx.setVisiblePaneSessionIds(nextVisible);
    }
    let newActive: SessionBundle | undefined;
    let newActiveIsFreshDraft = false;
    if (needsSuccessor) {
      ctx.clearSubagentViewerTarget();
      if (deletedFromMultiPane && successor) {
        newActive = registry.activate(successor);
      } else if (deletedFromMultiPane) {
        newActive = registry.ensureDraft(state.workspaceRoot);
      } else {
        newActive = registry.beginNewActive(state.workspaceRoot);
        newActiveIsFreshDraft = true;
      }
      ctx.syncActiveRuntimePointer();
    }
    // —— atomic section end: activeId is valid again; safe to cross awaits ——

    if (newActive) {
      if (newActiveIsFreshDraft) {
        await ctx.prepareNewSessionBundle(newActive);
        ctx.resetStreamingPlacementState(true, newActive);
      }
      await finishSessionActivationCommand(ctx, newActive);
    }
    if (isEphemeralDebugSessionId(deletedId)) {
      ctx.removeEphemeralSession(deletedId);
    } else if (deletedBundle?.storedInDaemon !== false) {
      await deleteDaemonSession(deletedId);
    }

    ctx.setLastRuntimeError("");
    return ctx.buildSnapshot();
  });
}
