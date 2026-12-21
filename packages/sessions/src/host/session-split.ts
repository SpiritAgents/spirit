import type { StoredSessionDocument } from "@spiritagent/api/stored-sessions";
import type {
  BeginSplitPaneSessionRequest,
  CloseSplitPaneSessionRequest,
  DesktopSnapshot,
  FocusPaneSessionRequest,
  SyncSplitPaneSessionsRequest,
  SetVisiblePaneSessionsRequest,
} from "@spiritagent/api/types";
import {
  ensureStoredSessionBundleRegistered,
  finishSessionActivationCommand,
  type SessionActivationContext,
} from "./session-activation.js";
import type { SessionBundle } from "./session-bundle.js";
import { releaseSessionBundle } from "./session-release.js";
import { isSessionNotFound, loadDaemonSession } from "./daemon-sessions.js";
import { resolveStoredSessionWorkspaceRoot } from "./resolve-session-workspace-root.js";
import { sameWorkspaceRoot } from "./service-utils.js";
import { markClientStatePersisted, markTimelinesPersisted } from "./session-persistence.js";
import { isEphemeralDebugSessionId, restoreStoredSessionState } from "./sessions.js";
import {
  ensureVisiblePaneActiveModels,
  freezePaneActiveModelIfNeeded,
} from "./active-model-sync.js";

export interface SessionSplitHostContext extends SessionActivationContext {
  visiblePaneSessionIds(): readonly string[];
  setVisiblePaneSessionIds(sessionIds: readonly string[]): void;
}

function sessionIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** Closing an empty split pane may remove the foreground bundle; repoint before buildSnapshot. */
export async function ensureActiveFromVisiblePaneSessions(
  ctx: SessionSplitHostContext,
  visibleSessionIds: readonly string[],
): Promise<void> {
  const registry = ctx.sessionRegistry();
  if (registry.hasActive()) {
    return;
  }

  for (const sessionId of visibleSessionIds) {
    let bundle = registry.get(sessionId);
    if (!bundle) {
      try {
        bundle = (await ensureStoredSessionBundleRegistered(ctx, sessionId)) ?? undefined;
      } catch {
        // Persisted layout may reference a deleted session.
      }
    }
    if (bundle) {
      registry.activate(bundle);
      ctx.syncActiveRuntimePointer();
      return;
    }
  }

  registry.ensureDraft(ctx.requireState().workspaceRoot);
  ctx.syncActiveRuntimePointer();
}

export async function beginSplitPaneSessionCommand(
  ctx: SessionSplitHostContext,
  request: BeginSplitPaneSessionRequest,
): Promise<{ sessionId: string; snapshot?: DesktopSnapshot }> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const paneId = request.paneId.trim();
    if (!paneId) {
      throw new Error("Split pane id is required.");
    }

    const state = ctx.requireState();
    const registry = ctx.sessionRegistry();
    const bundle = registry.beginPaneSession(state.workspaceRoot, paneId, "default");
    bundle.activeModel = state.config.activeModel;
    const sessionId = bundle.id;

    if (request.deferSnapshot) {
      await ctx.prepareNewSessionBundle(bundle);
      return { sessionId };
    }

    const visible = sessionIds([...ctx.visiblePaneSessionIds(), sessionId]);
    ctx.setVisiblePaneSessionIds(visible);
    ensureVisiblePaneActiveModels(
      visible
        .map((entry) => registry.get(entry))
        .filter((entry): entry is SessionBundle => Boolean(entry)),
      state,
    );
    await ctx.prepareNewSessionBundle(bundle);

    return {
      sessionId,
      snapshot: ctx.buildSnapshot(),
    };
  });
}

type PrefetchedPaneSession =
  | { kind: "cached" }
  | { kind: "loaded"; document: StoredSessionDocument; workspaceRoot: string }
  | { kind: "not-found" }
  | { kind: "error" };

/**
 * Loads the sessions of the visible panes. A pane whose session the daemon does not hold was
 * showing a draft that was never stored (or a session deleted since): it gets a fresh draft
 * under the same ID, so the layout that refers to it stays valid.
 */
async function registerVisiblePaneSessions(
  ctx: SessionSplitHostContext,
  visible: readonly string[],
): Promise<void> {
  ctx.setVisiblePaneSessionIds(visible);
  const registry = ctx.sessionRegistry();
  const prefetched = await Promise.all(
    visible.map(async (sessionId): Promise<PrefetchedPaneSession> => {
      if (registry.get(sessionId) || isEphemeralDebugSessionId(sessionId)) {
        return { kind: "cached" };
      }
      try {
        const document = await loadDaemonSession(sessionId);
        const workspaceRoot = await resolveStoredSessionWorkspaceRoot({
          workspaceRoot: document.workspaceRoot,
          gitBranch: document.gitBranch,
        });
        return { kind: "loaded", document, workspaceRoot };
      } catch (error) {
        return isSessionNotFound(error) ? { kind: "not-found" } : { kind: "error" };
      }
    }),
  );

  for (let index = 0; index < visible.length; index += 1) {
    const sessionId = visible[index]!;
    const outcome = prefetched[index]!;
    if (outcome.kind === "cached" || outcome.kind === "error") {
      continue;
    }
    if (outcome.kind === "not-found") {
      if (registry.get(sessionId)) {
        continue;
      }
      // The pane is known only by its session here, so the session ID stands in for the pane ID.
      const bundle = registry.beginPaneSession(
        ctx.requireState().workspaceRoot,
        sessionId,
        "default",
        sessionId,
      );
      await ctx.prepareNewSessionBundle(bundle);
      continue;
    }
    try {
      const sameWorkspace =
        ctx.isInitialized() &&
        Boolean(ctx.currentWorkspaceRoot()) &&
        sameWorkspaceRoot(ctx.currentWorkspaceRoot()!, outcome.workspaceRoot);
      await ctx.ensureInitialized(outcome.workspaceRoot, {
        ...(sameWorkspace ? { fastPath: true } : { deferRuntimeRefresh: true }),
        preserveRecentWorkspaces: true,
      });
      if (registry.get(sessionId)) {
        continue;
      }
      const bundle = registry.registerRestored(
        outcome.workspaceRoot,
        restoreStoredSessionState(outcome.document),
        (messages, timeline) => ctx.createMessageTimelineFromMessages(messages, timeline),
      );
      if (!bundle.runtime) {
        if (outcome.document.desktopMessageTimeline.length > 0) {
          markTimelinesPersisted(bundle);
        }
        markClientStatePersisted(bundle);
      }
    } catch {
      // Preserve partial-failure isolation across panes.
    }
  }
}

export async function setVisiblePaneSessionsCommand(
  ctx: SessionSplitHostContext,
  request: SetVisiblePaneSessionsRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const visible = sessionIds(request.sessionIds);
    await registerVisiblePaneSessions(ctx, visible);
    await ensureActiveFromVisiblePaneSessions(ctx, visible);
    return ctx.buildSnapshot();
  });
}

/** Register visible pane bundles, optionally focus one session, return a single snapshot. */
export async function syncSplitPaneSessionsCommand(
  ctx: SessionSplitHostContext,
  request: SyncSplitPaneSessionsRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const visible = sessionIds(request.sessionIds);
    const registry = ctx.sessionRegistry();

    await registerVisiblePaneSessions(ctx, visible);

    const focusSessionId = request.focusSessionId?.trim();
    if (focusSessionId) {
      const bundle = registry.get(focusSessionId);
      if (!bundle) {
        throw new Error("Session not found.");
      }
      ctx.clearSubagentViewerTarget();
      if (registry.getActive() !== bundle) {
        registry.activate(bundle);
        await finishSessionActivationCommand(ctx, bundle);
      }
    } else {
      await ensureActiveFromVisiblePaneSessions(ctx, visible);
    }

    return ctx.buildSnapshot();
  });
}

/** Switch foreground bundle within an existing split group without full session navigation. */
export async function focusPaneSessionCommand(
  ctx: SessionSplitHostContext,
  request: FocusPaneSessionRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const sessionId = request.sessionId.trim();
    if (!sessionId) {
      throw new Error("Split pane session is required.");
    }
    const registry = ctx.sessionRegistry();
    const previous = registry.getActive();
    if (previous && ctx.visiblePaneSessionIds().length > 1) {
      freezePaneActiveModelIfNeeded(previous, ctx.requireState());
    }
    const bundle = registry.get(sessionId);
    if (!bundle) {
      throw new Error("Session not found.");
    }
    ctx.clearSubagentViewerTarget();
    if (registry.getActive() !== bundle) {
      registry.activate(bundle);
      await finishSessionActivationCommand(ctx, bundle);
    }
    return ctx.buildSnapshot();
  });
}

export async function closeSplitPaneSessionCommand(
  ctx: SessionSplitHostContext,
  request: CloseSplitPaneSessionRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const sessionId = request.sessionId.trim();
    const registry = ctx.sessionRegistry();
    const bundle = registry.get(sessionId);
    // A draft has nothing to keep. Any other session stays loaded and stored; a closed side
    // chat can still be reopened from a quote that refers to it.
    if (bundle?.draft) {
      registry.remove(sessionId);
      await releaseSessionBundle(bundle);
    }

    const nextVisible = ctx.visiblePaneSessionIds().filter((entry) => entry !== sessionId);
    ctx.setVisiblePaneSessionIds(nextVisible);
    await ensureActiveFromVisiblePaneSessions(ctx, nextVisible);
    return ctx.buildSnapshot();
  });
}
