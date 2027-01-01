import { resolveEffectivePaneActiveModel } from "./active-model-sync.js";

import type { SessionEndHookInput, SessionStartHookInput } from "@spiritagent/agent-core";

import type {
  ConversationMessageSnapshot,
  DesktopGitSnapshot,
  DesktopSnapshot,
} from "@spiritagent/api/types";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import type { SessionRegistry } from "./session-registry.js";
import type { DesktopConfigFile, DesktopWorkspaceBinding } from "./storage.js";
import { markClientStatePersisted, markTimelinesPersisted } from "./session-persistence.js";
import { loadSessionView, type StoredSessionView } from "./daemon-sessions.js";
import { prepareStoredSession } from "./sessions.js";
import type { DesktopMessageTimeline } from "./message-timeline.js";
import { sameWorkspaceRoot } from "./service-utils.js";
import type { HostExtensionEvent } from "@spiritagent/extensions";
import { cancelPendingWorktreeBootstrapOnBundle } from "./worktree-bootstrap-orchestrator.js";
import { resolveStoredSessionWorkspaceRoot } from "./resolve-session-workspace-root.js";

interface ActivationState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  config: DesktopConfigFile;
  git: DesktopGitSnapshot;
}

export interface SessionActivationContext {
  runSerialized<T>(work: () => Promise<T>, label?: string): Promise<T>;
  ensureInitialized(
    workspaceRootOverride?: string,
    options?: {
      fastPath?: boolean;
      preserveRecentWorkspaces?: boolean;
      deferRuntimeRefresh?: boolean;
    },
  ): Promise<void>;
  requireState(): ActivationState;
  isInitialized(): boolean;
  currentWorkspaceRoot(): string | undefined;
  currentRuntime(): RemoteDesktopRuntime | undefined;
  sessionRegistry(): SessionRegistry;
  persistSessionBundle(bundle: SessionBundle): Promise<void>;
  /** Prepares a new empty session for use: tool executor and todo snapshot. */
  prepareNewSessionBundle(bundle: SessionBundle): Promise<void>;
  resetStreamingPlacementState(full: boolean, bundle: SessionBundle): void;
  createMessageTimelineFromMessages(
    messages: ConversationMessageSnapshot[],
  ): DesktopMessageTimeline;
  refreshHostMetadata(): Promise<void>;
  syncHostWorkspaceRootToActiveBundle(bundle: SessionBundle): Promise<boolean>;
  syncHostActiveModelToActiveBundle(bundle: SessionBundle): Promise<boolean>;
  tickSession(bundle: SessionBundle): Promise<void>;
  syncActiveRuntimePointer(): void;
  refreshTodoSnapshotForBundle(bundle: SessionBundle): Promise<void>;
  flushDeferredRuntimeRefreshIfIdle(bundle?: SessionBundle): Promise<void>;
  ensureToolExecutor(bundle: SessionBundle): Promise<unknown>;
  refreshRuntimeForBundle(bundle: SessionBundle): Promise<void>;
  setLastRuntimeError(error: string): void;
  scheduleSessionExtensionWarmup(event: HostExtensionEvent): void;
  buildSnapshot(): DesktopSnapshot;
  runSessionEndForBundle?(
    bundle: SessionBundle,
    reason: SessionEndHookInput["reason"],
  ): Promise<void>;
  runSessionStartForBundle?(
    bundle: SessionBundle,
    source: SessionStartHookInput["source"],
  ): Promise<void>;
}

/** Loads a stored session from the daemon into the registry; the foreground does not change. */
async function loadSessionBundle(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<SessionBundle> {
  const document = await loadSessionView(sessionId);
  const workspaceRoot = await resolveStoredSessionWorkspaceRoot({
    workspaceRoot: document.workspaceRoot,
    gitBranch: document.gitBranch,
  });
  const sameWorkspace =
    ctx.isInitialized() &&
    Boolean(ctx.currentWorkspaceRoot()) &&
    sameWorkspaceRoot(ctx.currentWorkspaceRoot()!, workspaceRoot);
  await ctx.ensureInitialized(workspaceRoot, {
    ...(sameWorkspace ? { fastPath: true } : { deferRuntimeRefresh: true }),
    preserveRecentWorkspaces: true,
  });
  return registerStoredSessionBundle(ctx.sessionRegistry(), workspaceRoot, document, (messages) =>
    ctx.createMessageTimelineFromMessages(messages),
  );
}

export function registerStoredSessionBundle(
  registry: SessionRegistry,
  workspaceRoot: string,
  document: StoredSessionView,
  createTimeline: (messages: ConversationMessageSnapshot[]) => DesktopMessageTimeline,
): SessionBundle {
  const { state, messageTimeline } = prepareStoredSession(document);
  const bundle = registry.registerRestored(
    workspaceRoot,
    state,
    (messages) => messageTimeline ?? createTimeline(messages),
  );
  if (!bundle.runtime) {
    if (document.desktopMessageTimeline.length > 0) {
      markTimelinesPersisted(bundle);
    }
    markClientStatePersisted(bundle);
  }
  return bundle;
}

/** The loaded bundle of a session, loading it from the daemon when needed. */
export async function ensureStoredSessionBundleRegistered(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<SessionBundle> {
  return ctx.sessionRegistry().get(sessionId) ?? loadSessionBundle(ctx, sessionId);
}

export async function resetSessionCommand(ctx: SessionActivationContext): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });

    const state = ctx.requireState();
    const leaving = ctx.sessionRegistry().getActive();
    if (leaving && !leaving.draft) {
      await ctx.runSessionEndForBundle?.(leaving, "switch");
      await ctx.persistSessionBundle(leaving);
    }
    const bundle = ctx.sessionRegistry().beginNewActive(state.workspaceRoot);
    ctx.syncActiveRuntimePointer();
    await ctx.prepareNewSessionBundle(bundle);
    ctx.resetStreamingPlacementState(true, bundle);
    await finishSessionActivationCommand(ctx, bundle, { sessionStartSource: "startup" });
    ctx.setLastRuntimeError("");
    ctx.scheduleSessionExtensionWarmup({
      type: "onSessionReset",
      detail: {
        workspaceRoot: state.workspaceRoot,
      },
    });
    return ctx.buildSnapshot();
  });
}

export async function openSessionCommand(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    const leaving = ctx.sessionRegistry().getActive();
    if (leaving && !leaving.draft) {
      cancelPendingWorktreeBootstrapOnBundle(leaving);
      await ctx.runSessionEndForBundle?.(leaving, "switch");
      await ctx.persistSessionBundle(leaving);
    }

    const loaded = ctx.sessionRegistry().get(sessionId);
    if (loaded) {
      await ctx.ensureInitialized(loaded.workspaceRoot, { fastPath: true });
    }
    const bundle = loaded ?? (await loadSessionBundle(ctx, sessionId));
    ctx.sessionRegistry().activate(bundle);
    const sessionStartSource: SessionStartHookInput["source"] =
      bundle.messages.length > 0 || !bundle.draft ? "resume" : "open";
    await finishSessionActivationCommand(ctx, bundle, { sessionStartSource });
    ctx.setLastRuntimeError("");
    if (!bundle.draft) {
      ctx.scheduleSessionExtensionWarmup({
        type: "onSessionOpened",
        detail: {
          sessionId: bundle.id,
          displayName: bundle.activeSession?.displayName ?? "",
        },
      });
    }
    return ctx.buildSnapshot();
  });
}

export function runtimeActivationSignature(
  ctx: SessionActivationContext,
  bundle: SessionBundle,
): string {
  const state = ctx.requireState();
  return JSON.stringify({
    model: resolveEffectivePaneActiveModel(bundle, state),
    workspaceRoot: bundle.workspaceRoot || state.workspaceRoot,
    approvalLevel: bundle.approvalLevel,
  });
}

function isBundleRuntimeFresh(ctx: SessionActivationContext, bundle: SessionBundle): boolean {
  if (!bundle.runtime || bundle.runtime.isBusy()) {
    return false;
  }
  if (!bundle.runtimeActivationSignature) {
    return false;
  }
  return bundle.runtimeActivationSignature === runtimeActivationSignature(ctx, bundle);
}

/** After registry switch: wire runtime for new loads, resume in-flight runs without resetting timeline. */
export async function finishSessionActivationCommand(
  ctx: SessionActivationContext,
  bundle: SessionBundle,
  options?: { sessionStartSource?: SessionStartHookInput["source"] },
): Promise<void> {
  const adoptedWorkspaceRoot = await ctx.syncHostWorkspaceRootToActiveBundle(bundle);
  if (!adoptedWorkspaceRoot) {
    await ctx.refreshHostMetadata();
  }
  await ctx.syncHostActiveModelToActiveBundle(bundle);
  if (bundle.runtime?.isBusy()) {
    await ctx.tickSession(bundle);
    ctx.syncActiveRuntimePointer();
    return;
  }
  ctx.resetStreamingPlacementState(true, bundle);
  if (isBundleRuntimeFresh(ctx, bundle)) {
    await ctx.refreshTodoSnapshotForBundle(bundle);
    await ctx.flushDeferredRuntimeRefreshIfIdle(bundle);
    ctx.syncActiveRuntimePointer();
    if (options?.sessionStartSource) {
      await ctx.runSessionStartForBundle?.(bundle, options.sessionStartSource);
    }
    return;
  }
  await ctx.refreshTodoSnapshotForBundle(bundle);
  await ctx.refreshRuntimeForBundle(bundle);
  ctx.syncActiveRuntimePointer();
  if (options?.sessionStartSource) {
    await ctx.runSessionStartForBundle?.(bundle, options.sessionStartSource);
  }
}
