import { modelRefsEqual } from "@spiritagent/config";
import type {
  BeginSideChatPaneSessionRequest,
  BeginSideChatPaneSessionResponse,
  BeginSplitPaneSessionRequest,
  BeginSplitPaneSessionResponse,
  CheckoutPaneGitBranchRequest,
  CloseSplitPaneSessionRequest,
  DesktopClientHost,
  DesktopSnapshot,
  FocusPaneSessionRequest,
  ForkSessionIntoSideChatRequest,
  ForkSessionRequest,
  ModelRef,
  PaneSessionSlice,
  SessionListItem,
  SetPanePendingGitBranchRequest,
  SetPaneWorkLocationRequest,
  SetVisiblePaneSessionsRequest,
  SwitchPaneModelRequest,
  SwitchPaneWorkspaceRequest,
  SyncSplitPaneSessionsRequest,
} from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";
import {
  needsHostActiveModelSync,
  resolveEffectivePaneActiveModel,
} from "@spiritagent/sessions/host/active-model-sync";
import { isSessionBundleBusy } from "@spiritagent/sessions/host/direct-media-turn";
import {
  forkSessionCommand,
  type ForkSessionHostContext,
} from "@spiritagent/sessions/host/fork-session-host";
import {
  switchPaneModelCommand,
  type PaneModelHostContext,
} from "@spiritagent/sessions/host/host-pane-model";
import type { PaneSessionScopeHostContext } from "@spiritagent/sessions/host/host-pane-session-scope";
import {
  checkoutPaneGitBranchCommand,
  ensureVisiblePaneScopedGitSnapshots,
  setPanePendingGitBranchCommand,
  setPaneWorkLocationCommand,
  switchPaneWorkspaceCommand,
  type PaneWorkspaceHostContext,
} from "@spiritagent/sessions/host/host-pane-workspace";
import { listSessionsCommand } from "@spiritagent/sessions/host/host-workspace-git-commands";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import { basicInfoHostFromClientHost } from "@spiritagent/sessions/host/service-utils";
import {
  ensureStoredSessionBundleRegistered,
  openSessionBackgroundCommand,
  openSessionCommand,
  resetSessionBackgroundCommand,
  resetSessionCommand,
  runtimeActivationSignature as computeRuntimeActivationSignature,
  type SessionActivationContext,
} from "@spiritagent/sessions/host/session-activation";
import {
  deferRuntimeRefreshWhileBusy,
  type SessionBundle,
} from "@spiritagent/sessions/host/session-bundle";
import {
  deleteSessionCommand,
  type SessionDeleteContext,
} from "@spiritagent/sessions/host/session-delete";
import {
  setSessionPinnedCommand,
  type SessionPinContext,
} from "@spiritagent/sessions/host/session-pin";
import {
  renameSessionCommand,
  type SessionRenameContext,
} from "@spiritagent/sessions/host/session-rename";
import {
  beginSplitPaneSessionCommand,
  closeSplitPaneSessionCommand,
  focusPaneSessionCommand,
  setVisiblePaneSessionsCommand,
  syncSplitPaneSessionsCommand,
  type SessionSplitHostContext,
} from "@spiritagent/sessions/host/session-split";
import {
  removeEphemeralSessionRecord,
  type EphemeralSessionRecord,
} from "@spiritagent/sessions/host/sessions";
import {
  beginSideChatPaneSessionCommand,
  forkSessionIntoSideChatCommand,
  type SideChatSessionHostContext,
} from "@spiritagent/sessions/host/side-chat-session-host";
import { saveConfig } from "@spiritagent/sessions/host/storage";

import {
  buildPaneSessionsSnapshot as buildPaneSessionsSnapshotHelper,
  type PaneSessionSliceCacheEntry,
} from "../pane-sessions-snapshot.js";
import type { WorkbenchServiceContext } from "./service-context.js";

export class SessionsController {
  private visiblePaneSessionIdsState: string[] = [];
  private readonly paneSessionSliceCache = new Map<string, PaneSessionSliceCacheEntry>();

  constructor(private readonly ctx: WorkbenchServiceContext) {}

  visiblePaneSessionIds(): readonly string[] {
    return this.visiblePaneSessionIdsState;
  }

  clearPaneSessionSliceCache(): void {
    this.paneSessionSliceCache.clear();
  }

  sessionActivationContext(): SessionActivationContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ctx.ensureInitialized(workspaceRootOverride, options),
      requireState: () => this.ctx.requireState(),
      isInitialized: () => this.ctx.initialized(),
      currentWorkspaceRoot: () => this.ctx.state()?.workspaceRoot,
      currentRuntime: () => this.ctx.activeRuntime(),
      sessionRegistry: () => this.ctx.sessionRegistry,
      persistSessionBundle: (bundle) => this.ctx.runtime.persistSessionBundle(bundle),
      prepareNewSessionBundle: (bundle) => this.ctx.runtime.prepareNewSessionBundle(bundle),
      resetStreamingPlacementState: (full, bundle) =>
        this.ctx.runtime.resetStreamingPlacementState(full, bundle),
      findEphemeralSession: (sessionId) => this.findEphemeralSession(sessionId),
      createMessageTimelineFromMessages: (messages, timelineSnapshot) =>
        this.ctx.runtime.createMessageTimelineFromMessages(messages, timelineSnapshot),
      refreshHostMetadata: () => this.ctx.runtime.refreshHostMetadata(),
      syncHostWorkspaceRootToActiveBundle: (bundle) =>
        this.ctx.gitWorkspace.syncHostWorkspaceRootToActiveBundle(bundle),
      syncHostActiveModelToActiveBundle: (bundle) => this.syncHostActiveModelToActiveBundle(bundle),
      tickSession: (bundle) => this.ctx.conversation.tickSession(bundle),
      syncActiveRuntimePointer: () => {},
      refreshTodoSnapshotForBundle: (bundle) =>
        this.ctx.runtime.refreshTodoSnapshotForBundle(bundle),
      flushDeferredRuntimeRefreshIfIdle: (bundle) =>
        this.ctx.runtime.flushDeferredRuntimeRefreshIfIdle(bundle),
      ensureToolExecutor: (bundle) => this.ctx.runtime.ensureToolExecutor(bundle),
      refreshRuntimeForBundle: (bundle) => this.ctx.runtime.refreshRuntimeForBundle(bundle),
      setLastRuntimeError: (error) => {
        this.ctx.setLastRuntimeError(error);
      },
      scheduleSessionExtensionWarmup: (event) =>
        this.ctx.extensions.scheduleExtensionWarmup({ type: "session", event }),
      buildSnapshot: () => this.ctx.runtime.buildSnapshot(),
      buildSnapshotProjectedForBundle: (bundle) =>
        this.ctx.runtime.buildSnapshotProjectedForBundle(bundle),
      clearSubagentViewerTarget: () => this.ctx.runtime.clearSubagentViewerTarget(),
      runSessionEndForBundle: (bundle, reason) =>
        this.ctx.runtime.runSessionEndForBundle(bundle, reason),
      runSessionStartForBundle: async (bundle, source) => {
        this.ctx.runtime.scheduleSessionStartForBundle(bundle, source);
      },
    };
  }

  paneSessionScopeContext(): PaneSessionScopeHostContext {
    return {
      sessionRegistry: () => this.ctx.sessionRegistry,
      syncActiveRuntimePointer: () => {},
    };
  }

  sessionSplitContext(): SessionSplitHostContext {
    return {
      ...this.sessionActivationContext(),
      visiblePaneSessionIds: () => this.visiblePaneSessionIdsState,
      setVisiblePaneSessionIds: (sessionIds) => {
        this.visiblePaneSessionIdsState = [...sessionIds];
        this.ctx.sessionRegistry.setProtectedSessionIds(sessionIds);
      },
    };
  }

  paneWorkspaceContext(): PaneWorkspaceHostContext {
    return {
      ...this.sessionSplitContext(),
      adoptProjectWorkspaceForForeground: async (workspaceRoot, options) => {
        await this.ctx.gitWorkspace.adoptWorkspaceRootForActiveBundle(workspaceRoot, options);
        const state = this.ctx.requireState();
        const availableWorkspaces =
          await this.ctx.gitWorkspace.rememberWorkspaceInDaemon(workspaceRoot);
        state.workspaceBinding = "project";
        state.availableWorkspaces = availableWorkspaces;
        state.config = {
          ...state.config,
          workspaceBinding: "project",
          lastProjectWorkspaceRoot: workspaceRoot,
        };
        await saveConfig(state.config);
      },
      adoptNoWorkspaceForForeground: (options) =>
        this.ctx.gitWorkspace.adoptNoWorkspaceBindingForActiveBundle(options),
      refreshRuntimeForBundle: (bundle) => this.ctx.runtime.refreshRuntimeForBundle(bundle),
      invalidatePaneSessionSliceCache: (sessionId) => {
        this.paneSessionSliceCache.delete(sessionId);
      },
      invalidateAllPaneSessionSliceCache: () => {
        this.paneSessionSliceCache.clear();
      },
    };
  }

  async ensureVisiblePaneScopedGit(): Promise<void> {
    if (this.visiblePaneSessionIdsState.length <= 1) {
      return;
    }
    await ensureVisiblePaneScopedGitSnapshots(this.paneWorkspaceContext());
    this.paneSessionSliceCache.clear();
  }

  private paneModelContext(): PaneModelHostContext {
    return {
      ...this.sessionSplitContext(),
      adoptActiveModelForForeground: (modelRef) => this.adoptActiveModelForForeground(modelRef),
      refreshRuntimeForBundle: (bundle) => this.ctx.runtime.refreshRuntimeForBundle(bundle),
      invalidatePaneSessionSliceCache: (sessionId) => {
        this.paneSessionSliceCache.delete(sessionId);
      },
      invalidateAllPaneSessionSliceCache: () => {
        this.paneSessionSliceCache.clear();
      },
      persistCurrentSessionIfNeeded: () => this.ctx.runtime.persistCurrentSessionIfNeeded(),
      assertModelAvailable: async (modelRef) => {
        const listed = await this.ctx.providers.providerListInstances();
        const providerId = modelRef.providerId.trim();
        const modelName = modelRef.name.trim();
        const instance = listed.instances.find(
          (entry) => entry.id === providerId && entry.enabled && entry.status === "ready",
        );
        if (!instance?.models.some((model) => model.name === modelName)) {
          throw new Error(i18n.t("error.modelNotFound", { name: modelName }));
        }
      },
    };
  }

  async adoptActiveModelForForeground(modelRef: ModelRef): Promise<void> {
    const state = this.ctx.requireState();
    const bundle = this.ctx.activeBundle();
    const activeProfile = resolveModelProfile(state.config, modelRef);
    if (!activeProfile) {
      throw new Error(i18n.t("error.modelNotFound", { name: modelRef.name }));
    }
    const resolvedRef = activeProfile.ref;

    const modelChanged = !modelRefsEqual(state.config.activeModel, resolvedRef);
    bundle.activeModel = resolvedRef;
    const runtimeBusy = bundle.runtime?.isBusy() === true;
    if (!modelChanged) {
      if (!runtimeBusy) {
        await this.ctx.runtime.refreshRuntimeForBundle(bundle);
      }
      return;
    }

    state.config.activeModel = resolvedRef;
    await saveConfig(state.config);
    this.ctx.providers.clearActiveBundleContextUsage();
    if (runtimeBusy) {
      deferRuntimeRefreshWhileBusy(bundle);
    } else {
      await this.ctx.runtime.refreshRuntimeForBundle(bundle);
    }
  }

  async syncHostActiveModelToActiveBundle(
    bundle: SessionBundle = this.ctx.activeBundle(),
  ): Promise<boolean> {
    const state = this.ctx.requireState();
    if (!needsHostActiveModelSync(bundle, state)) {
      return false;
    }
    await this.adoptActiveModelForForeground(resolveEffectivePaneActiveModel(bundle, state));
    return true;
  }

  private sideChatSessionContext(): SideChatSessionHostContext {
    const split = this.sessionSplitContext();
    return {
      ...split,
      isBundleConversationBusy: (bundle) => this.isBundleConversationBusy(bundle),
      isBundleReadOnly: (bundle) => bundle.activeSession?.readOnly === true,
    };
  }

  isBundleConversationBusy(bundle: SessionBundle): boolean {
    if (this.ctx.sessionRegistry.isBundleBusy(bundle)) {
      return true;
    }
    if (isSessionBundleBusy(bundle)) {
      return true;
    }
    return bundle.queuedUserTurns.length > 0;
  }

  private forkSessionContext(): ForkSessionHostContext {
    const activation = this.sessionActivationContext();
    return {
      ...activation,
      isConversationBusy: () => {
        const runtime = this.ctx.activeRuntime();
        const bundle = this.ctx.sessionRegistry.getActive();
        if (!runtime || !bundle) {
          return false;
        }
        return (
          runtime.isBusy() ||
          runtime.currentPendingApproval() !== undefined ||
          runtime.currentPendingQuestions() !== undefined
        );
      },
      isActiveSessionReadOnly: () => this.ctx.activeBundle().activeSession?.readOnly === true,
      notifySessionListUpdated: () => this.ctx.runtime.notifySessionListUpdated(),
    };
  }

  private sessionPinContext(): SessionPinContext {
    return {
      ...this.sessionActivationContext(),
      notifySessionListUpdated: () => this.ctx.runtime.notifySessionListUpdated(),
      emitLiveSnapshotUpdate: () => this.ctx.runtime.emitLiveSnapshotUpdate(),
    };
  }

  private sessionRenameContext(): SessionRenameContext {
    return {
      ...this.sessionActivationContext(),
      bundleRuntimeIsBusy: (sessionId) =>
        isSessionBundleBusy(this.ctx.sessionRegistry.get(sessionId)),
      notifySessionListUpdated: () => this.ctx.runtime.notifySessionListUpdated(),
      emitLiveSnapshotUpdate: () => this.ctx.runtime.emitLiveSnapshotUpdate(),
    };
  }

  private sessionDeleteContext(): SessionDeleteContext {
    const split = this.sessionSplitContext();
    return {
      ...this.sessionActivationContext(),
      visiblePaneSessionIds: split.visiblePaneSessionIds,
      setVisiblePaneSessionIds: split.setVisiblePaneSessionIds,
      removeEphemeralSession: (sessionId) => {
        const state = this.ctx.requireState();
        state.ephemeralSessions = removeEphemeralSessionRecord(state.ephemeralSessions, sessionId);
      },
      bundleRuntimeIsBusy: (sessionId) =>
        isSessionBundleBusy(this.ctx.sessionRegistry.get(sessionId)),
      disposeSessionRuntime: async (bundle) => {
        const runtime = bundle.runtime;
        bundle.runtime = undefined;
        await runtime?.close();
      },
    };
  }

  runtimeActivationSignature(bundle: SessionBundle): string {
    return computeRuntimeActivationSignature(this.sessionActivationContext(), bundle);
  }

  findEphemeralSession(sessionId: string): EphemeralSessionRecord | undefined {
    return this.ctx.state()?.ephemeralSessions.find((session) => session.sessionId === sessionId);
  }

  buildPaneSessionsSnapshot(
    activeBundle: SessionBundle,
  ): Record<string, PaneSessionSlice> | undefined {
    return buildPaneSessionsSnapshotHelper({
      visiblePaneSessionIds: this.visiblePaneSessionIdsState,
      activeBundle,
      state: this.ctx.requireState(),
      getBundle: (sessionId) => this.ctx.sessionRegistry.get(sessionId),
      conversationSnapshotViewFor: (bundle) =>
        this.ctx.runtime.orchestrationFor(bundle).conversationSnapshotView,
      cache: this.paneSessionSliceCache,
    });
  }

  async resetSession(options?: {
    activate?: boolean;
    clientHost?: DesktopClientHost;
  }): Promise<DesktopSnapshot> {
    if (options?.activate === false) {
      return resetSessionBackgroundCommand(this.sessionActivationContext(), {
        clientHost: options.clientHost,
      });
    }
    const snapshot = await resetSessionCommand(this.sessionActivationContext());
    const basicInfoHost = basicInfoHostFromClientHost(options?.clientHost);
    if (basicInfoHost) {
      this.ctx.activeBundle().basicInfoHost = basicInfoHost;
    }
    return snapshot;
  }

  async listSessions(): Promise<SessionListItem[]> {
    return listSessionsCommand(this.ctx.gitWorkspace.workspaceGitCommandContext());
  }

  async openSession(
    sessionId: string,
    options?: { activate?: boolean; clientHost?: DesktopClientHost },
  ): Promise<DesktopSnapshot> {
    if (options?.activate === false) {
      return openSessionBackgroundCommand(this.sessionActivationContext(), sessionId, {
        clientHost: options.clientHost,
      });
    }
    const snapshot = await openSessionCommand(this.sessionActivationContext(), sessionId);
    const basicInfoHost = basicInfoHostFromClientHost(options?.clientHost);
    if (basicInfoHost) {
      this.ctx.activeBundle().basicInfoHost = basicInfoHost;
    }
    return snapshot;
  }

  async setComposerPredictionInterest(
    request: import("@spiritagent/api/types").ComposerPredictionInterest,
  ): Promise<void> {
    const bundle = this.ctx.sessionRegistry.get(request.sessionId);
    if (!bundle) return;
    const consumerId = request.consumerId ?? "default";
    if (request.active) bundle.predictionConsumers.add(consumerId);
    else bundle.predictionConsumers.delete(consumerId);
    await bundle.runtime?.setComposerPredictionInterest(bundle.predictionConsumers.size > 0);
  }

  async forkSession(request: ForkSessionRequest): Promise<DesktopSnapshot> {
    return forkSessionCommand(this.forkSessionContext(), request);
  }

  async beginSplitPaneSession(
    request: BeginSplitPaneSessionRequest,
  ): Promise<BeginSplitPaneSessionResponse> {
    return beginSplitPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async beginSideChatPaneSession(
    request: BeginSideChatPaneSessionRequest,
  ): Promise<BeginSideChatPaneSessionResponse> {
    return beginSideChatPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async forkSessionIntoSideChat(request: ForkSessionIntoSideChatRequest): Promise<DesktopSnapshot> {
    return forkSessionIntoSideChatCommand(this.sideChatSessionContext(), request);
  }

  async setVisiblePaneSessions(request: SetVisiblePaneSessionsRequest): Promise<DesktopSnapshot> {
    return setVisiblePaneSessionsCommand(this.sessionSplitContext(), request);
  }

  async focusPaneSession(request: FocusPaneSessionRequest): Promise<DesktopSnapshot> {
    return focusPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async syncSplitPaneSessions(request: SyncSplitPaneSessionsRequest): Promise<DesktopSnapshot> {
    return syncSplitPaneSessionsCommand(this.sessionSplitContext(), request);
  }

  async closeSplitPaneSession(request: CloseSplitPaneSessionRequest): Promise<DesktopSnapshot> {
    return closeSplitPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async switchPaneWorkspace(request: SwitchPaneWorkspaceRequest): Promise<DesktopSnapshot> {
    return switchPaneWorkspaceCommand(this.paneWorkspaceContext(), request);
  }

  async switchPaneModel(request: SwitchPaneModelRequest): Promise<DesktopSnapshot> {
    return switchPaneModelCommand(this.paneModelContext(), request);
  }

  async setPanePendingGitBranch(request: SetPanePendingGitBranchRequest): Promise<DesktopSnapshot> {
    return setPanePendingGitBranchCommand(this.paneWorkspaceContext(), request);
  }

  async setPaneWorkLocation(request: SetPaneWorkLocationRequest): Promise<DesktopSnapshot> {
    return setPaneWorkLocationCommand(this.paneWorkspaceContext(), request);
  }

  async checkoutPaneGitBranch(request: CheckoutPaneGitBranchRequest): Promise<DesktopSnapshot> {
    return checkoutPaneGitBranchCommand(this.paneWorkspaceContext(), request);
  }

  async deleteSession(sessionId: string): Promise<DesktopSnapshot> {
    return deleteSessionCommand(this.sessionDeleteContext(), sessionId);
  }

  async renameSession(sessionId: string, displayName: string): Promise<DesktopSnapshot> {
    return renameSessionCommand(this.sessionRenameContext(), sessionId, displayName);
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<DesktopSnapshot> {
    return setSessionPinnedCommand(this.sessionPinContext(), sessionId, pinned);
  }

  /** Shows what a background turn stored in a session this host has loaded without a runtime. */
  async reloadBackgroundSession(sessionId: string): Promise<void> {
    const bundle = this.ctx.sessionRegistry.get(sessionId);
    if (!bundle || bundle.runtime) {
      return;
    }
    this.ctx.sessionRegistry.remove(sessionId);
    const reloaded = await ensureStoredSessionBundleRegistered(
      this.sessionActivationContext(),
      sessionId,
    );
    if (reloaded && this.ctx.sessionRegistry.activeSessionId() === undefined) {
      this.ctx.sessionRegistry.activate(reloaded);
      this.ctx.runtime.emitLiveSnapshotUpdate();
    }
  }
}
