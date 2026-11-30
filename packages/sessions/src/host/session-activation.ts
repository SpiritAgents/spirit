import { resolveEffectivePaneActiveModel } from "./active-model-sync.js";

import type { SessionEndHookInput, SessionStartHookInput } from "@spiritagent/agent-core";

import { resolveDesktopAgentMode } from "@spiritagent/ui/composer";
import i18n from "../lib/i18n-host.js";
import type { ConversationMessageSnapshot, DesktopGitSnapshot, DesktopSnapshot } from "../types.js";
import type { DesktopHostRuntime } from "./runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import type { SessionRegistry } from "./session-registry.js";
import type { DesktopConfigFile, DesktopWorkspaceBinding } from "./storage.js";
import { markClientStatePersisted, markTimelinesPersisted } from "./session-persistence.js";
import { loadDaemonSession } from "./daemon-sessions.js";
import {
  isEphemeralDebugSessionPath,
  restoreEphemeralSessionState,
  restoreStoredSessionState,
  type EphemeralSessionRecord,
} from "./sessions.js";
import type { DesktopTimelineTurnSnapshot, DesktopMessageTimeline } from "./message-timeline.js";
import { basicInfoHostFromClientHost, currentApiBase, sameWorkspaceRoot } from "./service-utils.js";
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
  currentRuntime(): DesktopHostRuntime | undefined;
  sessionRegistry(): SessionRegistry;
  persistSessionBundle(bundle: SessionBundle): Promise<void>;
  /** Prepares a new empty session for use: tool executor and todo snapshot. */
  prepareNewSessionBundle(bundle: SessionBundle): Promise<void>;
  resetStreamingPlacementState(full: boolean, bundle: SessionBundle): void;
  findEphemeralSession(filePath: string): EphemeralSessionRecord | undefined;
  createMessageTimelineFromMessages(
    messages: ConversationMessageSnapshot[],
    timelineSnapshot?: DesktopTimelineTurnSnapshot[],
  ): DesktopMessageTimeline;
  syncPlanStateForBundle(bundle: SessionBundle): Promise<void>;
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
  buildSnapshotProjectedForBundle(bundle: SessionBundle): DesktopSnapshot;
  clearSubagentViewerTarget(): void;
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
  const document = await loadDaemonSession(sessionId);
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
  const bundle = ctx
    .sessionRegistry()
    .registerRestored(workspaceRoot, restoreStoredSessionState(document), (messages, timeline) =>
      ctx.createMessageTimelineFromMessages(messages, timeline),
    );
  if (!bundle.runtime) {
    markTimelinesPersisted(bundle);
    markClientStatePersisted(bundle);
  }
  return bundle;
}

/** The loaded bundle of a session, loading it from the daemon when needed. */
export async function ensureStoredSessionBundleRegistered(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<SessionBundle | null> {
  const existing = ctx.sessionRegistry().get(sessionId);
  if (existing) {
    return existing;
  }
  if (isEphemeralDebugSessionPath(sessionId)) {
    return null;
  }
  return loadSessionBundle(ctx, sessionId);
}

export async function resetSessionCommand(ctx: SessionActivationContext): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    ctx.clearSubagentViewerTarget();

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

async function registerEphemeralSessionBundle(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<SessionBundle> {
  const ephemeral = ctx.findEphemeralSession(sessionId);
  if (!ephemeral) {
    throw new Error(i18n.t("error.ephemeralSessionExpired"));
  }
  const sameWorkspace = Boolean(
    ctx.isInitialized() &&
    ctx.currentWorkspaceRoot() &&
    sameWorkspaceRoot(ctx.currentWorkspaceRoot()!, ephemeral.workspaceRoot),
  );
  await ctx.ensureInitialized(ephemeral.workspaceRoot, {
    preserveRecentWorkspaces: true,
    ...(sameWorkspace ? { fastPath: true } : { deferRuntimeRefresh: true }),
  });
  return ctx
    .sessionRegistry()
    .registerRestored(
      ephemeral.workspaceRoot,
      restoreEphemeralSessionState(ephemeral),
      (messages, timeline) => ctx.createMessageTimelineFromMessages(messages, timeline),
    );
}

export async function openSessionCommand(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    ctx.clearSubagentViewerTarget();

    const leaving = ctx.sessionRegistry().getActive();
    if (leaving && leaving.activeSession?.kind !== "ephemeral" && !leaving.draft) {
      cancelPendingWorktreeBootstrapOnBundle(leaving);
      await ctx.runSessionEndForBundle?.(leaving, "switch");
      await ctx.persistSessionBundle(leaving);
    }

    if (isEphemeralDebugSessionPath(sessionId)) {
      const bundle = await registerEphemeralSessionBundle(ctx, sessionId);
      ctx.sessionRegistry().activate(bundle);
      await finishSessionActivationCommand(ctx, bundle, { sessionStartSource: "open" });
      ctx.setLastRuntimeError("");
      return ctx.buildSnapshot();
    }

    const loaded = ctx.sessionRegistry().get(sessionId);
    if (loaded) {
      await ctx.ensureInitialized(loaded.workspaceRoot, { fastPath: true });
    }
    const bundle = loaded ?? (await loadSessionBundle(ctx, sessionId));
    ctx.sessionRegistry().activate(bundle);
    const sessionStartSource: SessionStartHookInput["source"] =
      bundle.messages.length > 0 || bundle.archiveHistory.length > 0 ? "resume" : "open";
    await finishSessionActivationCommand(ctx, bundle, { sessionStartSource });
    ctx.setLastRuntimeError("");
    if (!bundle.draft) {
      ctx.scheduleSessionExtensionWarmup({
        type: "onSessionOpened",
        detail: {
          filePath: bundle.id,
          displayName: bundle.activeSession?.displayName ?? "",
        },
      });
    }
    return ctx.buildSnapshot();
  });
}

/** Load or warm a session bundle without changing host foreground activation (remote web open). */
async function registerSessionBundleForOpen(
  ctx: SessionActivationContext,
  sessionId: string,
): Promise<SessionBundle> {
  if (isEphemeralDebugSessionPath(sessionId)) {
    return registerEphemeralSessionBundle(ctx, sessionId);
  }
  const loaded = ctx.sessionRegistry().get(sessionId);
  if (loaded) {
    await ctx.ensureInitialized(loaded.workspaceRoot, { fastPath: true });
    return loaded;
  }
  return loadSessionBundle(ctx, sessionId);
}

export async function openSessionBackgroundCommand(
  ctx: SessionActivationContext,
  filePath: string,
  options?: { clientHost?: import("../types.js").DesktopClientHost },
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    const bundle = await registerSessionBundleForOpen(ctx, filePath);
    const basicInfoHost = basicInfoHostFromClientHost(options?.clientHost);
    if (basicInfoHost) {
      bundle.basicInfoHost = basicInfoHost;
    }
    ctx.setLastRuntimeError("");
    return ctx.buildSnapshotProjectedForBundle(bundle);
  });
}

/** Create a new empty session for remote web without changing host foreground activation. */
export async function resetSessionBackgroundCommand(
  ctx: SessionActivationContext,
  options?: { clientHost?: import("../types.js").DesktopClientHost },
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });
    ctx.clearSubagentViewerTarget();
    const state = ctx.requireState();
    const bundle = ctx.sessionRegistry().beginNewBackground(state.workspaceRoot);
    const basicInfoHost = basicInfoHostFromClientHost(options?.clientHost);
    if (basicInfoHost) {
      bundle.basicInfoHost = basicInfoHost;
    }
    await ctx.prepareNewSessionBundle(bundle);
    ctx.setLastRuntimeError("");
    return ctx.buildSnapshotProjectedForBundle(bundle);
  });
}

export function runtimeActivationSignature(
  ctx: SessionActivationContext,
  bundle: SessionBundle,
): string {
  const state = ctx.requireState();
  return JSON.stringify({
    model: resolveEffectivePaneActiveModel(bundle, state),
    imageModel: state.config.imageGenerationModel ?? "",
    apiBase: currentApiBase(state.config),
    workspaceRoot: bundle.workspaceRoot || state.workspaceRoot,
    agentMode: resolveDesktopAgentMode(state.config),
    approvalLevel: bundle.approvalLevel,
    loopEnabled: bundle.loopEnabled,
  });
}

export function isBundleRuntimeFresh(
  ctx: SessionActivationContext,
  bundle: SessionBundle,
): boolean {
  if (!bundle.runtime || bundle.runtime.isBusy() || !bundle.runtimeTransport) {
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
    await ctx.syncPlanStateForBundle(bundle);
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
  await ctx.flushDeferredRuntimeRefreshIfIdle(bundle);
  ctx.syncActiveRuntimePointer();
  if (options?.sessionStartSource) {
    await ctx.runSessionStartForBundle?.(bundle, options.sessionStartSource);
  }
}
