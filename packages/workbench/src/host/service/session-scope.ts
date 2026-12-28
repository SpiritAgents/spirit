import type { DesktopGitSnapshot, DesktopWorkspaceBinding } from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";
import { resolveEffectivePaneActiveModel } from "@spiritagent/sessions/host/active-model-sync";
import {
  isNoWorkspaceSessionRoot,
  sameWorkspaceRoot,
} from "@spiritagent/sessions/host/service-utils";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import { normalizeWorkspaceBinding } from "@spiritagent/sessions/host/storage";

import type { HostState, WorkbenchServiceContext } from "./service-context.js";

export interface SessionWorkspace {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
}

export const NO_GIT_REPOSITORY: DesktopGitSnapshot = {
  revision: 0,
  isRepository: false,
  hasChanges: false,
  branches: [],
  aheadCount: 0,
  behindCount: 0,
  needsPush: false,
};

export function sessionWorkspace(
  bundle: Pick<SessionBundle, "workspaceRoot" | "workspaceBinding">,
  host: SessionWorkspace,
): SessionWorkspace {
  const workspaceRoot = bundle.workspaceRoot?.trim() || host.workspaceRoot;
  return {
    workspaceRoot,
    workspaceBinding:
      bundle.workspaceBinding ?? (isNoWorkspaceSessionRoot(workspaceRoot) ? "none" : "project"),
  };
}

export function sameWorkspace(left: SessionWorkspace, right: SessionWorkspace): boolean {
  return (
    sameWorkspaceRoot(left.workspaceRoot, right.workspaceRoot) &&
    normalizeWorkspaceBinding(left.workspaceBinding) ===
      normalizeWorkspaceBinding(right.workspaceBinding)
  );
}

/** Host state with the session's own workspace, Git and model; everything else is shared. */
export function sessionHostState(
  ctx: WorkbenchServiceContext,
  host: HostState,
  bundle: SessionBundle,
): HostState {
  const activeModel = resolveEffectivePaneActiveModel(bundle, host);
  const workspace = sessionWorkspace(bundle, host);
  const own: Partial<HostState> = {
    get config() {
      return { ...host.config, activeModel, workspaceBinding: workspace.workspaceBinding };
    },
    set config(next) {
      host.config = next;
    },
  };
  if (!sameWorkspace(workspace, host)) {
    Object.defineProperties(
      own,
      Object.getOwnPropertyDescriptors({
        ...workspace,
        get metadata() {
          return ctx.runtime.workspaceMetadata(workspace);
        },
        get git() {
          return bundle.scopedGit ?? NO_GIT_REPOSITORY;
        },
        set git(next: DesktopGitSnapshot) {
          for (const candidate of ctx.sessionRegistry.all()) {
            if (sameWorkspace(sessionWorkspace(candidate, host), workspace)) {
              candidate.scopedGit = next;
            }
          }
        },
      }),
    );
  }
  return new Proxy(host, {
    get: (target, key) => Reflect.get(key in own ? own : target, key),
    set: (target, key, value) => Reflect.set(key in own ? own : target, key, value),
  });
}

/** The host's own context and session behind each context made by `scopeToSession`. */
const scopes = new WeakMap<
  WorkbenchServiceContext,
  { host: WorkbenchServiceContext; sessionId: string }
>();

/**
 * The service context with a loaded session in the role of the foreground session, so a command
 * can act on it without changing what the host or any page shows. `buildSnapshot` still returns
 * the host's own view.
 */
export function scopeToSession(
  current: WorkbenchServiceContext,
  sessionId: string | undefined,
): WorkbenchServiceContext {
  const id = sessionId?.trim();
  const scope = scopes.get(current);
  if (!id || id === scope?.sessionId) {
    return current;
  }
  const ctx = scope?.host ?? current;
  // Asked again for every use: the foreground can change while a command waits for its turn.
  const isForeground = () => id === ctx.sessionRegistry.activeSessionId();
  const bundle = (): SessionBundle => {
    const found = ctx.sessionRegistry.get(id);
    if (!found) {
      throw new Error("Session not found.");
    }
    return found;
  };
  const requireState = () =>
    isForeground() ? ctx.requireState() : sessionHostState(ctx, ctx.requireState(), bundle());
  const scoped: WorkbenchServiceContext = {
    ...ctx,
    state: () => (ctx.state() ? requireState() : undefined),
    requireState,
    lastRuntimeError: () => bundle().runtimeError ?? "",
    setLastRuntimeError: (error) => {
      bundle().runtimeError = error || undefined;
      ctx.setLastRuntimeError(error);
    },
    activeBundle: bundle,
    activeRuntime: () => bundle().runtime,
    requireRuntime: () => {
      const { runtime, runtimeError } = bundle();
      if (!runtime) {
        throw new Error(runtimeError || i18n.t("error.runtimeNotReady"));
      }
      return runtime;
    },
    isActiveRuntimeBusy: () => bundle().runtime?.isBusy() === true,
    toolExecutor: () => bundle().toolExecutor,
    ensureInitialized: async (workspaceRoot, options) => {
      if (isForeground()) return ctx.ensureInitialized(workspaceRoot, options);
      await ctx.ensureInitialized(undefined, { fastPath: true });
      if (options?.fastPath !== true) {
        await ctx.gitWorkspace.refreshGitState({}, scoped);
      }
    },
    runtime: {
      ...ctx.runtime,
      refreshRuntime: async (options) => {
        if (isForeground()) return ctx.runtime.refreshRuntime(options);
        await ctx.runtime.refreshAllWorkspaceMetadata();
        // A session without a runtime reads the current configuration when it gets one.
        if (bundle().runtime) {
          await ctx.runtime.refreshRuntime(options, bundle());
        }
      },
      flushDeferredRuntimeRefreshIfIdle: (target = bundle()) =>
        ctx.runtime.flushDeferredRuntimeRefreshIfIdle(target),
      ensureToolExecutor: (target = bundle(), options) =>
        ctx.runtime.ensureToolExecutor(target, options),
      activeOrchestration: () => ctx.runtime.orchestrationFor(bundle()),
      desktopMessages: (target = bundle()) => ctx.runtime.desktopMessages(target),
      rebuildMessageTimelineFromMessages: (target = bundle()) =>
        ctx.runtime.rebuildMessageTimelineFromMessages(target),
      allocateMessageId: (target = bundle()) => ctx.runtime.allocateMessageId(target),
      resetStreamingPlacementState: (full, target = bundle()) =>
        ctx.runtime.resetStreamingPlacementState(full, target),
      clearAssistantContinuationMarkers: (target = bundle()) =>
        ctx.runtime.clearAssistantContinuationMarkers(target),
      markAssistantMessageContinuable: (content, target = bundle()) =>
        ctx.runtime.markAssistantMessageContinuable(content, target),
      latestContinuableAssistantMessage: (target = bundle()) =>
        ctx.runtime.latestContinuableAssistantMessage(target),
      markLatestRenderableAssistantMessageContinuableInCurrentTurn: (target = bundle()) =>
        ctx.runtime.markLatestRenderableAssistantMessageContinuableInCurrentTurn(target),
      markInterruptedToolsInCurrentTurn: (target = bundle()) =>
        ctx.runtime.markInterruptedToolsInCurrentTurn(target),
      insertUserApprovalReplyMessage: (content, pendingToolCallId, target = bundle()) =>
        ctx.runtime.insertUserApprovalReplyMessage(content, pendingToolCallId, target),
      refreshArchiveFromRuntime: (target = bundle()) =>
        ctx.runtime.refreshArchiveFromRuntime(target),
      persistCurrentSessionIfNeeded: (target = bundle()) =>
        ctx.runtime.persistCurrentSessionIfNeeded(target),
    },
    conversation: {
      ...ctx.conversation,
      submitUserTurnAfterInitialized: (text, options) =>
        ctx.conversation.submitUserTurnAfterInitialized(text, { bundle: bundle(), ...options }),
    },
  };
  scopes.set(scoped, { host: ctx, sessionId: id });
  return scoped;
}
