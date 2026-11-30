import type {
  BeginSplitPaneSessionRequest,
  CloseSplitPaneSessionRequest,
  DesktopSnapshot,
  FocusPaneSessionRequest,
  SyncSplitPaneSessionsRequest,
  SetVisiblePaneSessionsRequest,
} from "../types.js";
import {
  ensureStoredSessionBundleRegistered,
  finishSessionActivationCommand,
  type SessionActivationContext,
} from "./session-activation.js";
import type { SessionBundle } from "./session-bundle.js";
import { releaseSessionBundle } from "./session-release.js";
import { isSessionNotFound } from "./daemon-sessions.js";
import {
  ensureVisiblePaneActiveModels,
  freezePaneActiveModelIfNeeded,
} from "./active-model-sync.js";

export interface SessionSplitHostContext extends SessionActivationContext {
  visiblePaneSessionPaths(): readonly string[];
  setVisiblePaneSessionPaths(paths: readonly string[]): void;
}

function sessionIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** Closing an empty split pane may remove the foreground bundle; repoint before buildSnapshot. */
export async function ensureActiveFromVisiblePanePaths(
  ctx: SessionSplitHostContext,
  visiblePaths: readonly string[],
): Promise<void> {
  const registry = ctx.sessionRegistry();
  if (registry.hasActive()) {
    return;
  }

  for (const sessionId of visiblePaths) {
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
): Promise<{ sessionPath: string; snapshot?: DesktopSnapshot }> {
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
    const sessionPath = bundle.id;

    if (request.deferSnapshot) {
      await ctx.prepareNewSessionBundle(bundle);
      return { sessionPath };
    }

    const visible = sessionIds([...ctx.visiblePaneSessionPaths(), sessionPath]);
    ctx.setVisiblePaneSessionPaths(visible);
    ensureVisiblePaneActiveModels(
      visible
        .map((entry) => registry.get(entry))
        .filter((entry): entry is SessionBundle => Boolean(entry)),
      state,
    );
    await ctx.prepareNewSessionBundle(bundle);

    return {
      sessionPath,
      snapshot: ctx.buildSnapshot(),
    };
  });
}

/**
 * Loads the sessions of the visible panes. A pane whose session the daemon does not hold was
 * showing a draft that was never stored (or a session deleted since): it gets a fresh draft
 * under the same ID, so the layout that refers to it stays valid.
 */
async function registerVisiblePaneSessions(
  ctx: SessionSplitHostContext,
  visible: readonly string[],
): Promise<void> {
  ctx.setVisiblePaneSessionPaths(visible);
  for (const sessionId of visible) {
    try {
      await ensureStoredSessionBundleRegistered(ctx, sessionId);
    } catch (error) {
      if (!isSessionNotFound(error)) {
        continue;
      }
      // The pane is known only by its session here, so the session ID stands in for the pane ID.
      const bundle = ctx
        .sessionRegistry()
        .beginPaneSession(ctx.requireState().workspaceRoot, sessionId, "default", sessionId);
      await ctx.prepareNewSessionBundle(bundle);
    }
  }
}

export async function setVisiblePaneSessionsCommand(
  ctx: SessionSplitHostContext,
  request: SetVisiblePaneSessionsRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const visible = sessionIds(request.sessionPaths);
    await registerVisiblePaneSessions(ctx, visible);
    await ensureActiveFromVisiblePanePaths(ctx, visible);
    return ctx.buildSnapshot();
  });
}

/** Register visible pane bundles, optionally focus one path, return a single snapshot. */
export async function syncSplitPaneSessionsCommand(
  ctx: SessionSplitHostContext,
  request: SyncSplitPaneSessionsRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    const visible = sessionIds(request.sessionPaths);
    const registry = ctx.sessionRegistry();

    await registerVisiblePaneSessions(ctx, visible);

    const focusSessionId = request.focusSessionPath?.trim();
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
      await ensureActiveFromVisiblePanePaths(ctx, visible);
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
    const sessionId = request.sessionPath.trim();
    if (!sessionId) {
      throw new Error("Split pane session is required.");
    }
    const registry = ctx.sessionRegistry();
    const previous = registry.getActive();
    if (previous && ctx.visiblePaneSessionPaths().length > 1) {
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
    const sessionId = request.sessionPath.trim();
    const registry = ctx.sessionRegistry();
    const bundle = registry.get(sessionId);
    // A draft has nothing to keep. Any other session stays loaded and stored; a closed side
    // chat can still be reopened from a quote that refers to it.
    if (bundle?.draft) {
      registry.remove(sessionId);
      await releaseSessionBundle(bundle);
    }

    const nextVisible = ctx.visiblePaneSessionPaths().filter((entry) => entry !== sessionId);
    ctx.setVisiblePaneSessionPaths(nextVisible);
    await ensureActiveFromVisiblePanePaths(ctx, nextVisible);
    return ctx.buildSnapshot();
  });
}
