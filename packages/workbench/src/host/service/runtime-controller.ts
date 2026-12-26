import { randomUUID } from "node:crypto";
import path from "node:path";

import type {
  PendingWorkspaceFile,
  RuntimeEvent,
  SessionEndHookInput,
  SessionStartHookInput,
} from "@spiritagent/agent-core";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import { isProviderModelReady } from "@spiritagent/api/provider-readiness";
import type { SessionRewindResult } from "@spiritagent/api/stored-sessions";
import type { HostTodoRecord } from "@spiritagent/api/tools";
import type {
  ConversationMessageSnapshot,
  DesktopPendingExtensionUi,
  DesktopSnapshot,
  ModelRef,
  PendingAssistantAux,
} from "@spiritagent/api/types";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import type { HostDreamScope } from "@spiritagent/automations/dreams";
import { modelRefsEqual } from "@spiritagent/config";
import i18n from "@spiritagent/i18n/host";
import {
  disposeAllLspServices,
  disposeLspServicesExcept,
  ensureLspServiceReady,
  lspUserConfigFromEnabled,
  sharedLspServiceForWorkspace,
  type LspService,
} from "@spiritagent/lsp";
import { buildDesktopLspSnapshot, defaultDesktopLspSnapshot } from "@spiritagent/lsp/snapshot";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";
import { resolveEffectivePaneActiveModel } from "@spiritagent/sessions/host/active-model-sync";
import {
  hydratedTimelineSnapshotToMessages,
  hydrateTimelineSnapshotFromPersistence,
  validateTimelineSnapshot,
  type PersistedDesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/chat-schema";
import {
  clearAssistantContinuationMarkers as clearAssistantContinuationMarkersFromService,
  latestContinuableAssistantMessage as latestContinuableAssistantMessageFromService,
  logContinuationSnapshotState as logContinuationSnapshotStateFromService,
  logToolSnapshotState as logToolSnapshotStateFromService,
  markAssistantMessageContinuable as markAssistantMessageContinuableFromService,
  markLatestRenderableAssistantMessageContinuableInCurrentTurn as markLatestRenderableAssistantMessageContinuableInCurrentTurnFromService,
  syncChildArchives as syncChildArchivesFromService,
  syncSubagentToolStreamingOutput as syncSubagentToolStreamingOutputFromService,
  type ConversationContinuationContext,
} from "@spiritagent/sessions/host/conversation-continuation";
import { DesktopConversationSnapshotView } from "@spiritagent/sessions/host/conversation-snapshot";
import {
  deleteFileBaselineTextForPath,
  lineDeltaForDeleteFilePath,
} from "@spiritagent/sessions/host/delete-file-line-delta";
import { resolvePaneWorkspaceProjection } from "@spiritagent/sessions/host/host-pane-workspace";
import { isSessionBundleBusy } from "@spiritagent/sessions/host/session-bundle";
import { syncLivePendingAuxSnapshot } from "@spiritagent/sessions/host/live-snapshot-sync";
import { applyToolCallSummaryCopy } from "@spiritagent/sessions/host/message-ordering";
import { appendQueuedUserTurnSnapshots } from "@spiritagent/sessions/host/message-queue";
import {
  DesktopMessageTimeline,
  type DesktopTimelineSegmentKind,
  type DesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/message-timeline";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import { buildPaneSessionSlice } from "@spiritagent/sessions/host/pane-snapshot";
import {
  openRemoteDesktopRuntime,
  type RemoteDesktopRuntime,
} from "@spiritagent/sessions/host/remote-runtime";
import { DesktopRuntimeEventOrchestrator } from "@spiritagent/sessions/host/runtime-event-orchestrator";
import {
  disposeMcpServicesExcept,
  emptyMcpStatusSnapshot,
} from "@spiritagent/sessions/host/service-mcp";
import { mapPendingQuestions } from "@spiritagent/sessions/host/service-utils";
import {
  deferRuntimeRefreshWhileBusy,
  markSessionStarted,
  type SessionBundle,
} from "@spiritagent/sessions/host/session-bundle";
import {
  markTimelinesPersisted,
  persistDesktopSessionBundle,
} from "@spiritagent/sessions/host/session-persistence";
import {
  LIVE_SNAPSHOT_BUSY_HEARTBEAT_MS,
  LIVE_SNAPSHOT_EMIT_THROTTLE_MS,
  SESSION_LIST_NOTIFY_INTERVAL_MS,
  SessionPump,
  pumpDebugEnabled,
  sessionBundleNeedsPumpTick,
} from "@spiritagent/sessions/host/session-pump";
import { releaseSessionBundle } from "@spiritagent/sessions/host/session-release";
import {
  cancelTodoClearing as cancelTodoClearingFromService,
  refreshTodoSnapshotForBundle as refreshTodoSnapshotForBundleFromService,
  type SessionTodosHostContext,
} from "@spiritagent/sessions/host/session-todos-host";
import {
  pumpSessionsCommand,
  tickSessionCommand,
} from "@spiritagent/sessions/host/session-turn-orchestrator";
import { nextMessageIdFromMessages } from "@spiritagent/sessions/host/sessions";
import {
  mapPendingAuxState,
  mapPendingMcpResources,
  mapPendingToolApproval,
} from "@spiritagent/sessions/host/snapshot-mappers";
import { loadConfig, loadHostMetadata, spiritDataDir } from "@spiritagent/sessions/host/storage";
import {
  projectInlineThreads,
  buildSubagentViewerSnapshot,
} from "@spiritagent/sessions/host/subagent-viewer";
import { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";
import { latestTurnFinalReply } from "@spiritagent/sessions/host/turn-final-reply";
import type { HostRecordedFileChange } from "@spiritagent/workspace";

import {
  createSessionSettleTracker,
  notifySessionTaskComplete,
  syncSessionPendingNotifications,
  type SessionPendingAttention,
} from "../desktop-notifications.js";
import { AsyncSerialQueue } from "../serial-queue.js";
import { projectExtensionSkills } from "../snapshot-slices.js";
import { buildDesktopSnapshot } from "../snapshot.js";
import {
  type BundleOrchestration,
  type HostState,
  type RuntimeRefreshOptions,
  type WorkbenchServiceContext,
} from "./service-context.js";

export class RuntimeController {
  /** One refresh at a time so parallel opens cannot leak extra WS listeners for the same daemon session. */
  private readonly runtimeRefreshQueue = new AsyncSerialQueue();
  /** sessionStart may await interactive trust; never run it while holding runSerialized. */
  private readonly sessionStartQueue = new AsyncSerialQueue();
  private readonly sessionSettled = createSessionSettleTracker<SessionBundle>();
  private readonly bundleOrchestrations = new WeakMap<SessionBundle, BundleOrchestration>();
  private readonly sessionPump: SessionPump;
  private readonly dreamUpdateListenersSet = new Set<(snapshot: DesktopSnapshot) => void>();
  private readonly sessionListUpdateListeners = new Set<() => void>();
  private readonly lspServiceByWorkspaceRoot = new Map<string, LspService>();
  private readonly todoClearingBySession = new Map<
    string,
    {
      untilUnixMs: number;
      items: HostTodoRecord[];
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private lspSnapshot = defaultDesktopLspSnapshot();
  private liveSnapshotEmitTimer: ReturnType<typeof setTimeout> | undefined;
  private lastLiveSnapshotEmitAtMs = 0;
  private debugLiveSnapshotEmitCount = 0;
  private debugLiveSnapshotEmitWindowStartedAtMs = 0;
  private readonly snapshotEpoch = randomUUID();
  private snapshotRevision = 0;
  private lastSessionListNotifyAtMs = 0;
  private sessionListRevision = 0;
  private subagentViewerTargetToolCallId: string | null = null;
  private lastToolSnapshotLogSignature: string | undefined;

  constructor(private readonly ctx: WorkbenchServiceContext) {
    this.sessionPump = new SessionPump({
      hasPumpWork: () => this.hasSessionPumpWork(),
      runTick: () => this.runSessionPumpTick(),
      onTickError: (error) => {
        console.error("[desktop-host][pump] tick failed", error);
      },
    });
  }

  dreamUpdateListeners(): ReadonlySet<(snapshot: DesktopSnapshot) => void> {
    return this.dreamUpdateListenersSet;
  }

  subscribeDreamUpdates(listener: (snapshot: DesktopSnapshot) => void): () => void {
    this.dreamUpdateListenersSet.add(listener);
    this.ctx.dreams.startDreamCollectorMonitorIfNeeded();
    return () => {
      this.dreamUpdateListenersSet.delete(listener);
    };
  }

  subscribeSessionListUpdates(listener: () => void): () => void {
    this.sessionListUpdateListeners.add(listener);
    return () => {
      this.sessionListUpdateListeners.delete(listener);
    };
  }

  ensurePumpRunning(): void {
    this.sessionPump.ensureRunning();
  }

  orchestrationFor(bundle: SessionBundle): BundleOrchestration {
    let existing = this.bundleOrchestrations.get(bundle);
    if (existing) {
      return existing;
    }
    existing = this.createBundleOrchestration(bundle);
    this.bundleOrchestrations.set(bundle, existing);
    return existing;
  }

  activeOrchestration(): BundleOrchestration {
    return this.orchestrationFor(this.ctx.activeBundle());
  }

  deleteBundleOrchestration(bundle: SessionBundle): void {
    this.bundleOrchestrations.delete(bundle);
  }

  private createBundleOrchestration(bundle: SessionBundle): BundleOrchestration {
    const conversationSnapshotView = new DesktopConversationSnapshotView();
    const runtimeEvents = new DesktopRuntimeEventOrchestrator({
      runtime: () => bundle.runtime,
      messageTimeline: () => bundle.messageTimeline,
      takeNextAssistantSegmentKind: () => this.takeNextTimelineAssistantSegmentKind(bundle),
      currentWorkspaceRoot: () => bundle.workspaceRoot,
      mcpToolDisplayTitles: (server, tool) =>
        (bundle.toolExecutor ?? this.ctx.toolExecutor())?.mcpToolDisplayTitles(server, tool),
      clearCurrentTurnSkills: () => {
        bundle.currentTurnSkills = [];
      },
      setLastRuntimeError: (error) => {
        this.ctx.setLastRuntimeError(error);
      },
      syncChildArchives: () => this.syncChildArchives(bundle),
      dispatchExtensionEvent: (event) => {
        void this.ctx.extensions.dispatchExtensionEvent(event);
      },
      onTodoStoreMutated: () => {
        void this.ctx.runSerialized(async () => {
          await this.refreshTodoSnapshotForBundle(bundle);
          if (bundle.id === this.ctx.sessionRegistry.activeSessionId()) {
            this.emitLiveSnapshotUpdate();
          }
        });
      },
      todoItemsBeforeWrite: () =>
        bundle.cachedTodoSnapshot?.items.map(({ title, status }) => ({ title, status })) ?? [],
      lineDeltaForDeleteFile: (inputPath) =>
        lineDeltaForDeleteFilePath(
          { workspaceRoot: bundle.workspaceRoot, spiritDataDir: spiritDataDir() },
          inputPath,
        ),
      deleteFileBaselineForPath: (inputPath) =>
        deleteFileBaselineTextForPath(
          { workspaceRoot: bundle.workspaceRoot, spiritDataDir: spiritDataDir() },
          inputPath,
        ),
      resolveActiveModel: () => {
        const state = this.ctx.state();
        if (!state) {
          return undefined;
        }
        const activeModelRef = resolveEffectivePaneActiveModel(bundle, state);
        const profile = resolveModelProfile(state.config, activeModelRef);
        if (!profile) {
          return undefined;
        }
        if (profile.contextLength === undefined) {
          const cachedContextLength = this.ctx.providers.resolveCachedContextLength(activeModelRef);
          if (cachedContextLength !== undefined) {
            return { ...profile, contextLength: cachedContextLength };
          }
        }
        return profile;
      },
      resolveCatalogHints: () => [],
      supportsCatalogRefresh: (model) =>
        model.providerId !== undefined &&
        !this.ctx.providers.hasAttemptedContextUsageCatalog({
          providerId: model.providerId,
          name: model.name,
        }),
      setLastInputTokens: (inputTokens) => {
        bundle.lastInputTokens = inputTokens;
      },
      setContextUsage: (usage) => {
        bundle.contextUsage = usage;
      },
      refreshContextUsageCatalog: ({ usage, activeModel }) => {
        void this.ctx.providers.refreshContextUsageCatalogForBundle(bundle, usage, activeModel);
      },
    });
    return { runtimeEvents, conversationSnapshotView };
  }

  async refreshLspSnapshot(): Promise<void> {
    const state = this.ctx.state();
    this.lspSnapshot = state
      ? await buildDesktopLspSnapshot(state.config)
      : defaultDesktopLspSnapshot();
  }

  async disposeAllLspServices(): Promise<void> {
    await disposeAllLspServices(this.lspServiceByWorkspaceRoot);
  }

  invalidateToolExecutors(): void {
    this.ctx.setToolExecutor(undefined);
    for (const bundle of this.ctx.sessionRegistry.all()) {
      bundle.toolExecutor = undefined;
    }
  }

  async applyWebToolExposureToRuntimes(exposure: { webFetchEnabled: boolean }): Promise<void> {
    const runtimes = new Set<RemoteDesktopRuntime>();
    for (const bundle of this.ctx.sessionRegistry.all()) {
      if (bundle.runtime) {
        runtimes.add(bundle.runtime);
      }
    }
    await Promise.all(
      [...runtimes].map(async (runtime) => {
        try {
          await runtime.clientCall("session.setWebToolExposure", {
            webFetchEnabled: exposure.webFetchEnabled,
          });
        } catch (error) {
          console.warn("[desktop-host] setWebToolExposure push failed", error);
        }
      }),
    );
  }

  async runSessionEndForBundle(
    bundle: SessionBundle,
    reason: SessionEndHookInput["reason"],
  ): Promise<void> {
    await bundle.runtime?.runSessionEnd(reason);
  }

  async runSessionStartForBundle(
    bundle: SessionBundle,
    source: SessionStartHookInput["source"],
  ): Promise<void> {
    await bundle.runtime?.runSessionStart(source);
  }

  scheduleSessionStartForBundle(
    bundle: SessionBundle,
    source: SessionStartHookInput["source"],
  ): void {
    const bundleId = bundle.id;
    void this.sessionStartQueue.enqueue(async () => {
      const target = this.ctx.sessionRegistry.get(bundleId);
      if (!target) {
        return;
      }
      try {
        await this.runSessionStartForBundle(target, source);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[desktop-host] sessionStart failed", { bundleId, source, error });
        this.ctx.setLastRuntimeError(message);
        this.emitLiveSnapshotUpdate();
      }
    });
  }

  async refreshRuntime(options?: {
    refreshDaemonConfig?: boolean;
    skipMetadataRefresh?: boolean;
  }): Promise<void> {
    const bundle = this.ctx.activeBundle();
    const hadRuntime = bundle.runtime !== undefined;
    await this.refreshRuntimeForBundle(bundle, options);
    if (bundle.runtime && !bundle.runtime.isBusy()) {
      this.scheduleSessionStartForBundle(bundle, hadRuntime ? "resume" : "startup");
    }
  }

  async refreshActiveModelTransportConfig(): Promise<void> {
    const bundle = this.ctx.activeBundle();
    await this.refreshRuntimeForBundle(bundle, {
      preferenceModel: resolveEffectivePaneActiveModel(bundle, this.ctx.requireState()),
    });
  }

  async refreshRuntimeForBundle(
    bundle: SessionBundle,
    options: RuntimeRefreshOptions = {},
  ): Promise<void> {
    return this.runtimeRefreshQueue.enqueue(() =>
      this.refreshRuntimeForBundleExclusive(bundle, options),
    );
  }

  async refreshHostMetadata(): Promise<void> {
    const state = this.ctx.requireState();
    state.metadata = await loadHostMetadata(state.workspaceRoot, {
      workspaceBinding: state.workspaceBinding,
    });
  }

  private adoptThreadModel(bundle: SessionBundle): boolean {
    const model = bundle.runtime?.threadModel;
    if (!model || bundle.deferredRuntimeRefreshWhileBusy?.refreshDaemonConfig) return false;
    return this.applyBundleModel(bundle, model);
  }

  private applyBundleModel(bundle: SessionBundle, model: ModelRef): boolean {
    const ref = { providerId: model.providerId, name: model.name };
    const state = this.ctx.requireState();
    if (!modelRefsEqual(bundle.activeModel, ref)) bundle.activeModel = ref;
    if (
      bundle.id !== this.ctx.sessionRegistry.activeSessionId() ||
      modelRefsEqual(state.config.activeModel, ref)
    )
      return false;
    state.config.activeModel = ref;
    this.ctx.providers.clearActiveBundleContextUsage();
    bundle.runtimeActivationSignature = this.ctx.sessions.runtimeActivationSignature(bundle);
    return true;
  }

  private buildRemoteRuntimeInput(
    bundle: SessionBundle,
    state: HostState,
    effectiveActiveModel: ModelRef,
    options: { resetThreadOptions: boolean; refreshDaemonConfig: boolean },
  ) {
    return {
      restorePresentation: true,
      dataDir: spiritDataDir(),
      sessionId: bundle.id,
      ...(bundle.sessionKind === "side-chat" ? { sessionKind: "side-chat" as const } : {}),
      workspaceRoot: bundle.workspaceRoot || state.workspaceRoot,
      modelRef: effectiveActiveModel,
      ...(bundle.initialTimelineRevision === undefined
        ? {}
        : { initialRevision: bundle.initialTimelineRevision }),
      onReattachRequired: (runtime: RemoteDesktopRuntime, revision?: number) => {
        void this.ctx
          .runSerialized(async () => {
            if (bundle.runtime !== runtime || this.ctx.sessionRegistry.get(bundle.id) !== bundle)
              return;
            if (revision !== undefined && runtime.appliedRewindRevision === revision) return;
            try {
              await runtime.dispose();
            } catch (error) {
              // A disconnect can reject an in-flight mutation before dispose drains timeline pushes.
              console.warn("[desktop-host] runtime cleanup before reattach failed", error);
              await runtime.timelinePushesSettled();
            }
            bundle.runtime = undefined;
            if (revision !== undefined) {
              bundle.archiveSubagentSessions = [];
              bundle.subagentDesktopMessagesBySessionId.clear();
            }
            await this.refreshRuntimeForBundle(bundle, { skipMetadataRefresh: true });
            this.emitLiveSnapshotUpdate();
          }, "reattach disconnected session")
          .catch((error) => console.error("[desktop-host] reattach failed", error));
      },
      approvalLevel: normalizeApprovalLevel(bundle.approvalLevel),
      workLocation: bundle.workLocation,
      ...(bundle.worktreePath ? { worktreePath: bundle.worktreePath } : {}),
      ...(bundle.worktreeBranch ? { worktreeBranch: bundle.worktreeBranch } : {}),
      webToolExposure: {
        webFetchEnabled: state.config.agents.webFetch.enabled,
      },
      ...(bundle.basicInfoHost ? { basicInfoHost: bundle.basicInfoHost } : {}),
      ...options,
      onActivity: () => {
        if (this.adoptThreadModel(bundle)) {
          const model = bundle.activeModel!;
          void this.fetchActiveApiKeyReadiness(model).then((ready) => {
            if (
              this.ctx.sessionRegistry.activeSessionId() === bundle.id &&
              modelRefsEqual(bundle.activeModel, model)
            ) {
              this.ctx.setActiveApiKeyConfigured(ready);
              this.requestThrottledLiveSnapshotEmit();
            }
          });
        }
        this.sessionPump.ensureRunning();
        this.requestThrottledLiveSnapshotEmit();
      },
      onWorkspaceCapabilityTrustRequested: (
        requestId: string,
        request: WorkspaceCapabilityTrustRequest,
      ) => {
        const runtime = bundle.runtime;
        if (!runtime) {
          return;
        }
        this.ctx.conversation.enqueueRemoteWorkspaceCapabilityTrust(requestId, request, runtime);
      },
      onExtensionUiRequested: (request: DesktopPendingExtensionUi) => {
        const runtime = bundle.runtime;
        if (!runtime) {
          return;
        }
        this.ctx.extensions.handleRemoteExtensionUiRequested(request, runtime);
      },
      onRemoteUserTurnSubmitted: (input: {
        text: string;
        explicitWorkspaceFiles: PendingWorkspaceFile[];
      }) => {
        this.projectRemoteUserTurn(bundle, input);
      },
      onFileChange: (change: unknown) => {
        this.ctx.gitWorkspace.applyRecordedWorkspaceFileChange(change as HostRecordedFileChange);
      },
      onSessionTitleUpdated: (sessionId: string, title: string) => {
        this.applyRemoteSessionTitle(sessionId, title);
      },
    };
  }

  private applyRestoredPresentation(
    bundle: SessionBundle,
    restoredPresentation: NonNullable<ReturnType<RemoteDesktopRuntime["takeRestoredPresentation"]>>,
  ): void {
    if (restoredPresentation.rewindableMessageIds)
      bundle.rewindableMessageIds = new Set(restoredPresentation.rewindableMessageIds);
    if (restoredPresentation.timeline) {
      validateTimelineSnapshot(restoredPresentation.timeline);
      const hydratedTimeline = hydrateTimelineSnapshotFromPersistence(
        restoredPresentation.timeline,
      );
      bundle.messages = hydratedTimelineSnapshotToMessages(hydratedTimeline);
      bundle.messageTimeline = this.createMessageTimelineFromMessages(
        bundle.messages,
        hydratedTimeline,
      );
      bundle.messageIdCounter = nextMessageIdFromMessages(bundle.messages);
      this.bundleOrchestrations.delete(bundle);
      markTimelinesPersisted(bundle, restoredPresentation.timelineSequence);
    } else if (restoredPresentation.projectedMessages) {
      bundle.messages = restoredPresentation.projectedMessages;
      bundle.messageTimeline = this.createMessageTimelineFromMessages(bundle.messages);
      bundle.messageIdCounter = nextMessageIdFromMessages(bundle.messages);
      this.bundleOrchestrations.delete(bundle);
      bundle.persisted.timeline = undefined;
    } else {
      // A matching revision reuses the loaded timeline. Replay may advance beyond this cursor.
      bundle.persisted.presentationSequence = restoredPresentation.timelineSequence;
    }
    const projection = this.orchestrationFor(bundle).runtimeEvents;
    for (const entry of restoredPresentation.entries) {
      if (entry.kind === "user") {
        this.projectRemoteUserTurn(bundle, {
          text: entry.text,
          explicitWorkspaceFiles: (entry.explicitWorkspaceFiles ?? []) as PendingWorkspaceFile[],
        });
      } else {
        projection.applyRuntimeHostEvents([entry.event as RuntimeEvent<DesktopToolRequest>]);
      }
    }
    const knownNotices = new Set(
      bundle.messageTimeline
        .toMessages()
        .flatMap((message) =>
          message.tool?.taskNotification ? [message.tool.taskNotification.eventId] : [],
        ),
    );
    for (const notice of restoredPresentation.notifications) {
      if (notice.task.terminalEventId && !knownNotices.has(notice.task.terminalEventId)) {
        projection.applyRuntimeHostEvents([{ kind: "background-task-notification", ...notice }]);
      }
    }
    bundle.messages = bundle.messageTimeline.toMessages();
  }

  private async fetchActiveApiKeyReadiness(effectiveActiveModel: ModelRef): Promise<boolean> {
    const listed = effectiveActiveModel.providerId
      ? await this.ctx.providers.providerListInstances().catch(() => ({ instances: [] }))
      : { instances: [] };
    return isProviderModelReady(listed.instances, effectiveActiveModel);
  }

  private async refreshRuntimeForBundleExclusive(
    bundle: SessionBundle,
    options: RuntimeRefreshOptions = {},
  ): Promise<void> {
    const state = this.ctx.requireState();
    if (bundle.activeSession?.kind === "ephemeral") {
      if (options.selectedModel) throw new Error(i18n.t("error.readonlySessionSend"));
      return;
    }
    const onConfigDeferred = () => {
      if (options.selectedModel) throw new Error(i18n.t("error.runtimeBusy"));
      deferRuntimeRefreshWhileBusy(bundle, {
        kind: options.preferenceModel ? "inference-preference" : "full",
        refreshDaemonConfig: options.refreshDaemonConfig === true,
        preferenceModel: options.preferenceModel,
      });
    };
    if (bundle.runtime?.isBusy()) {
      onConfigDeferred();
      return;
    }
    const deferred = bundle.deferredRuntimeRefreshWhileBusy;
    const inferencePreferenceOnly = !!options.preferenceModel && deferred?.kind !== "full";
    const preferenceModel = options.preferenceModel ?? deferred?.preferenceModel;
    const refreshDaemonConfig =
      options.selectedModel !== undefined ||
      options.refreshDaemonConfig === true ||
      preferenceModel !== undefined ||
      deferred?.refreshDaemonConfig === true;
    const isActiveBundle = bundle.id === this.ctx.sessionRegistry.activeSessionId();
    const hadRuntime = bundle.runtime !== undefined;
    if (hadRuntime && !inferencePreferenceOnly && !options.selectedModel) {
      await this.runSessionEndForBundle(bundle, "switch");
    }
    if (isActiveBundle && !inferencePreferenceOnly && options.skipMetadataRefresh !== true) {
      await this.refreshHostMetadata();
    }
    const effectiveActiveModel =
      options.selectedModel ?? resolveEffectivePaneActiveModel(bundle, state);

    const previousRuntime = bundle.runtime;
    const remoteRuntimeInput = this.buildRemoteRuntimeInput(bundle, state, effectiveActiveModel, {
      refreshDaemonConfig,
      resetThreadOptions: modelRefsEqual(preferenceModel, effectiveActiveModel),
    });

    try {
      const [runtime, apiKeyConfigured] = await Promise.all([
        openRemoteDesktopRuntime({
          ...remoteRuntimeInput,
          reuseAttachment: hadRuntime,
          onConfigDeferred,
        }),
        isActiveBundle
          ? this.fetchActiveApiKeyReadiness(effectiveActiveModel)
          : Promise.resolve(undefined),
      ]);
      bundle.runtime = runtime;
      delete bundle.initialTimelineRevision;
      bundle.storedInDaemon = true;
      if (bundle.deferredRuntimeRefreshWhileBusy === deferred) {
        bundle.deferredRuntimeRefreshWhileBusy = undefined;
      } else if (bundle.deferredRuntimeRefreshWhileBusy) {
        this.sessionPump.ensureRunning();
      }
      const adopted = !options.selectedModel && this.adoptThreadModel(bundle);
      this.ctx.extensions.flushPendingMcpAppContexts(bundle, runtime);
      if (bundle.predictionConsumers.size > 0) {
        // Reattach to receive any cached prediction without delaying runtime activation.
        void runtime.setComposerPredictionInterest(true).catch(() => {});
      }

      const restoredPresentation = runtime.takeRestoredPresentation();
      if (restoredPresentation) {
        this.applyRestoredPresentation(bundle, restoredPresentation);
      }
      if (bundle.messages.length > 0) {
        markSessionStarted(bundle);
      }
      await this.persistSessionBundle(bundle);
      // The new runtime is attached to the same daemon session, so the old one only stops listening.
      await previousRuntime?.dispose();
      if (options.selectedModel) this.applyBundleModel(bundle, options.selectedModel);
      if (isActiveBundle && apiKeyConfigured !== undefined) {
        this.ctx.setActiveApiKeyConfigured(
          adopted ? await this.fetchActiveApiKeyReadiness(bundle.activeModel!) : apiKeyConfigured,
        );
        this.ctx.setLastRuntimeError("");
      }
      if (
        !runtime.restoredFromDisk &&
        !hadRuntime &&
        bundle.draft &&
        bundle.messages.length === 0
      ) {
        bundle.cachedTodoSnapshot = { items: [] };
      } else {
        await this.refreshTodoSnapshotForBundle(bundle);
      }
      bundle.runtimeActivationSignature = this.ctx.sessions.runtimeActivationSignature(bundle);
    } catch (error) {
      // An unsuccessful picker action leaves the previous wrapper and send gate intact.
      if (options.selectedModel && bundle.runtime === previousRuntime) throw error;
      console.error("[desktop-host] runtime refresh failed", {
        bundleId: bundle.id,
        workspaceRoot: bundle.workspaceRoot || state.workspaceRoot,
        inferencePreferenceOnly,
        error,
      });
      if (bundle.runtime !== previousRuntime) {
        await bundle.runtime?.close();
      }
      await previousRuntime?.close();
      bundle.runtime = undefined;
      if (isActiveBundle) {
        this.ctx.setActiveApiKeyConfigured(false);
        this.ctx.setLastRuntimeError(error instanceof Error ? error.message : String(error));
      }
      if (options.selectedModel) throw error;
    }
  }

  async flushDeferredRuntimeRefreshIfIdle(
    bundle: SessionBundle = this.ctx.activeBundle(),
  ): Promise<void> {
    const deferred = bundle.deferredRuntimeRefreshWhileBusy;
    if (!deferred) {
      return;
    }
    if (bundle.runtime?.isBusy()) {
      return;
    }
    const hadRuntime = bundle.runtime !== undefined;
    await this.refreshRuntimeForBundle(bundle, {
      ...(deferred.kind === "inference-preference"
        ? { preferenceModel: deferred.preferenceModel }
        : {}),
      ...(deferred.refreshDaemonConfig ? { refreshDaemonConfig: true } : {}),
    });
    if (
      deferred.kind === "full" &&
      bundle.runtime &&
      !bundle.runtime.isBusy() &&
      bundle.deferredRuntimeRefreshWhileBusy === undefined
    ) {
      this.scheduleSessionStartForBundle(bundle, hadRuntime ? "resume" : "startup");
    }
  }

  async ensureToolExecutor(
    bundle: SessionBundle = this.ctx.activeBundle(),
    options?: { ensureMcpToolingReady?: boolean },
  ): Promise<DesktopToolExecutor> {
    const state = this.ctx.requireState();
    const isActive = bundle.id === this.ctx.sessionRegistry.activeSessionId();
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const dreamScope: HostDreamScope | undefined =
      isActive && state.git.branch
        ? {
            workspaceRoot,
            gitBranch: state.git.branch,
          }
        : undefined;
    const needsRebuild =
      !bundle.toolExecutor ||
      bundle.toolExecutorWorkspaceRoot !== workspaceRoot ||
      !bundle.toolExecutor.matchesDreamAccess(dreamScope, dreamScope ? "read-only" : undefined);

    if (needsRebuild) {
      if (bundle.toolExecutorWorkspaceRoot && bundle.toolExecutorWorkspaceRoot !== workspaceRoot) {
        await disposeLspServicesExcept(this.lspServiceByWorkspaceRoot, workspaceRoot);
        disposeMcpServicesExcept(this.ctx.extensions.mcpServiceMap(), workspaceRoot);
      }
      bundle.toolExecutor = await this.buildToolExecutorForBundle(bundle, dreamScope);
      bundle.toolExecutorWorkspaceRoot = workspaceRoot;
    }
    if (isActive) {
      this.ctx.setToolExecutor(bundle.toolExecutor);
    }
    if (!bundle.toolExecutor) {
      throw new Error(i18n.t("error.mcpExecutorNotInitialized"));
    }
    bundle.toolExecutor.setApprovalLevel(bundle.approvalLevel);
    if (options?.ensureMcpToolingReady === true) {
      await bundle.toolExecutor.ensureMcpToolingReady();
    }
    return bundle.toolExecutor;
  }

  private sharedLspServiceForWorkspace(workspaceRoot: string): LspService {
    const userConfig = lspUserConfigFromEnabled(this.ctx.requireState().config.agents.lsp.enabled);
    return sharedLspServiceForWorkspace(this.lspServiceByWorkspaceRoot, workspaceRoot, userConfig);
  }

  private async buildToolExecutorForBundle(
    bundle: SessionBundle,
    dreamScope?: HostDreamScope,
  ): Promise<DesktopToolExecutor> {
    const state = this.ctx.requireState();
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const lsp = await ensureLspServiceReady(this.sharedLspServiceForWorkspace(workspaceRoot));
    return new DesktopToolExecutor(workspaceRoot, {
      mcp: this.ctx.extensions.sharedMcpServiceForWorkspace(workspaceRoot, state.workspaceBinding),
      mcpUiOpener: (request) => this.ctx.extensions.openLocalExtensionUi(request),
      webFetchEnabled: state.config.agents.webFetch.enabled,
      ...(lsp ? { lsp } : {}),
      fileChangeObserver: {
        recordFileChange: (change) => {
          void lsp?.syncFromRecordedChange(change);
          this.ctx.gitWorkspace.applyRecordedWorkspaceFileChange(change);
        },
      },
      ...(dreamScope
        ? {
            dreamScope,
            dreamToolMode: "read-only" as const,
          }
        : {}),
      todoToolsEnabled: true,
    });
  }

  private sessionTodosContext(): SessionTodosHostContext {
    return {
      todoClearingBySession: () => this.todoClearingBySession,
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      getActiveBundle: () => this.ctx.sessionRegistry.getActive(),
      emitLiveSnapshotUpdate: () => this.emitLiveSnapshotUpdate(),
    };
  }

  async prepareNewSessionBundle(bundle: SessionBundle): Promise<void> {
    // The foreground model may belong to a thread selected by another agent.
    // A fresh draft starts with the user's saved default, including remote drafts.
    if (!bundle.activeModel && !bundle.paneId && bundle.sessionKind === "default") {
      const { activeModel } = await loadConfig();
      bundle.activeModel = activeModel;
      if (bundle.id === this.ctx.sessionRegistry.activeSessionId()) {
        this.ctx.requireState().config.activeModel = activeModel;
      }
    }
    cancelTodoClearingFromService(this.sessionTodosContext(), bundle.id);
    bundle.cachedTodoSnapshot = undefined;
    await this.ensureToolExecutor(bundle);
  }

  async refreshTodoSnapshotForBundle(bundle: SessionBundle): Promise<void> {
    return refreshTodoSnapshotForBundleFromService(this.sessionTodosContext(), bundle);
  }

  async setSubagentViewerTarget(parentToolCallId: string | null): Promise<DesktopSnapshot> {
    const trimmed = parentToolCallId?.trim();
    this.subagentViewerTargetToolCallId = trimmed && trimmed.length > 0 ? trimmed : null;
    if (this.subagentViewerTargetToolCallId) {
      const bundle = this.ctx.activeBundle();
      await bundle.runtime?.ensureChildSessionArchivesFresh(this.subagentViewerTargetToolCallId);
      this.syncChildArchives(bundle);
    }
    return this.buildSnapshot();
  }

  clearSubagentViewerTarget(): void {
    this.subagentViewerTargetToolCallId = null;
  }

  buildSnapshotProjectedForBundle(bundle: SessionBundle): DesktopSnapshot {
    const base = this.buildSnapshot();
    if (base.activeSession?.sessionId === bundle.id) return base;
    const orchestration = this.orchestrationFor(bundle);
    const bundleRuntime = bundle.runtime;
    const pendingApproval = bundleRuntime?.currentPendingApproval();
    const pendingQuestions = bundleRuntime?.currentPendingQuestions();
    const pendingAux = bundleRuntime?.pendingAuxState();
    const slice = buildPaneSessionSlice({
      bundle,
      conversationSnapshotView: orchestration.conversationSnapshotView,
      livePendingAux: pendingAux,
      isForegroundActive: false,
      ...(pendingApproval
        ? {
            pendingApproval: {
              requestId: pendingApproval.requestId,
              toolName: pendingApproval.toolName,
              request: pendingApproval.request as DesktopToolRequest,
              prompt: pendingApproval.prompt,
              rememberTarget: pendingApproval.rememberTarget,
              subagentSessionId: pendingApproval.subagentSessionId,
            },
          }
        : {}),
      ...(pendingQuestions ? { pendingQuestions } : {}),
      pendingImagePaths: [...(bundleRuntime?.pendingImagePaths() ?? [])],
      pendingMcpResources: mapPendingMcpResources(bundleRuntime?.pendingMcpResources() ?? []),
      ...(bundleRuntime?.pendingUserTurn()
        ? { pendingUserTurn: bundleRuntime.pendingUserTurn() }
        : {}),
    });
    const {
      conversation: _foregroundConversation,
      activeSession: _foregroundActiveSession,
      workspaceContentInvalidation,
      ...sharedSnapshot
    } = base;
    const projectedActiveSession =
      slice.activeSession ?? (bundle.activeSession ? { ...bundle.activeSession } : undefined);
    const state = this.ctx.requireState();
    const activeModel = resolveEffectivePaneActiveModel(bundle, state);
    const paneWorkspace = resolvePaneWorkspaceProjection({
      bundle,
      state,
      isForegroundActive: false,
    });
    return {
      ...sharedSnapshot,
      ...paneWorkspace,
      ...(workspaceContentInvalidation && paneWorkspace?.workspaceRoot === base.workspaceRoot
        ? { workspaceContentInvalidation }
        : {}),
      // A remote client can be viewing a different session from the host foreground.
      // Keep the picker and composer on the same model that receives this turn.
      config: {
        ...base.config,
        activeModel,
        activeApiKeyConfigured: this.ctx.providers.isModelReadyForSnapshot(activeModel),
      },
      conversation: slice.conversation,
      ...(projectedActiveSession ? { activeSession: projectedActiveSession } : {}),
    };
  }

  buildSnapshot(): DesktopSnapshot {
    const state = this.ctx.requireState();
    const activeBundle = this.ctx.activeBundle();
    const activeRuntime = activeBundle.runtime;
    const pendingApproval = activeRuntime?.currentPendingApproval();
    const pendingQuestions = activeRuntime?.currentPendingQuestions();
    const pendingAux = activeRuntime?.pendingAuxState();
    syncLivePendingAuxSnapshot({
      pendingAux,
      activeBundle,
    });

    const rawMessages = activeBundle.messages;
    const rawConversationMessages = this.desktopMessages();

    const conversationMessages = appendQueuedUserTurnSnapshots(
      this.activeOrchestration().conversationSnapshotView.buildMessagesWithPendingAssistant({
        messages: rawConversationMessages,
        livePendingAux: pendingAux,
        rewindableMessageIds: activeBundle.rewindableMessageIds,
      }),
      activeBundle.queuedUserTurns,
    );
    const conversationBusy = isSessionBundleBusy(activeBundle);

    this.logContinuationSnapshotState({
      rawMessages: rawConversationMessages,
      visibleMessages: conversationMessages,
      isBusy: conversationBusy,
      pendingAux,
    });
    this.logToolSnapshotState({
      rawMessages,
      timelineMessages: rawConversationMessages,
      visibleMessages: conversationMessages,
      isBusy: conversationBusy,
    });

    const mcpAppSandboxUrl = this.ctx.extensions.mcpAppSandboxUrl();
    const mcpServersResult = this.ctx.extensions.listMcpServersCached(
      state.workspaceRoot,
      state.workspaceBinding,
    );
    const workspaceContentInvalidation = this.ctx.gitWorkspace.workspaceContentInvalidationFor(
      state.workspaceRoot,
    );
    const pendingWorkspaceCapabilityTrust = this.ctx.conversation.pendingWorkspaceCapabilityTrust();
    const pendingExtensionUi = this.ctx.extensions.pendingExtensionUi();
    const pendingExtensionHostRequests = this.ctx.extensions.pendingExtensionHostRequests();

    const snapshotRevision = ++this.snapshotRevision;

    return buildDesktopSnapshot({
      snapshotEpoch: this.snapshotEpoch,
      snapshotRevision,
      sessionListRevision: this.sessionListRevision,
      ...(mcpAppSandboxUrl ? { mcpAppSandboxUrl } : {}),
      workspaceRoot: state.workspaceRoot,
      availableWorkspaces: state.availableWorkspaces,
      config: state.config,
      git: this.ctx.gitWorkspace.buildClientGitSnapshot(),
      ...(workspaceContentInvalidation ? { workspaceContentInvalidation } : {}),
      metadata: state.metadata,
      extensionsList: state.extensionsList,
      marketplaceSources: state.marketplaceSources,
      marketplaceCatalogs: state.marketplaceCatalogs,
      marketplaceCatalogAll: state.marketplaceCatalogAll,
      ...(state.marketplaceWarnings.length > 0
        ? { marketplaceWarnings: state.marketplaceWarnings }
        : {}),
      extensionCss: state.extensionCss,
      extensionSkills: projectExtensionSkills(state.extensionInstructionContributions.skills),
      ...(this.ctx.extensions.extensionsLoading() ? { extensionsLoading: true } : {}),
      dreamCollectorStatus: this.ctx.dreams.dreamCollectorStatus(),
      runtimeReady: activeRuntime !== undefined || activeBundle.activeSession?.kind === "ephemeral",
      runtimeError: this.ctx.lastRuntimeError() || mcpServersResult.errorMessage || "",
      activeApiKeyConfigured: this.ctx.activeApiKeyConfigured(),
      providerRevision: this.ctx.providers.providerRevision(),
      mcpStatus:
        activeBundle.toolExecutor?.mcpStatusSnapshot() ??
        this.ctx.toolExecutor()?.mcpStatusSnapshot() ??
        emptyMcpStatusSnapshot(),
      mcpServers: mcpServersResult.items,
      hooksList: this.ctx.extensions.listHooksCached(state.workspaceRoot, state.workspaceBinding),
      lsp: this.lspSnapshot,
      conversation: {
        revision: activeBundle.conversationRevision,
        messages: projectInlineThreads(activeBundle, conversationMessages),
        approvalLevel: activeBundle.approvalLevel,
        ...(activeRuntime?.pendingUserTurn()
          ? { pendingUserTurn: activeRuntime.pendingUserTurn() }
          : {}),
        pendingImagePaths: [...(activeRuntime?.pendingImagePaths() ?? [])],
        pendingMcpResources: mapPendingMcpResources(activeRuntime?.pendingMcpResources() ?? []),
        ...(pendingAux ? { pendingAuxState: mapPendingAuxState(pendingAux)! } : {}),
        ...(pendingApproval
          ? {
              pendingToolApproval: mapPendingToolApproval({
                requestId: pendingApproval.requestId,
                toolName: pendingApproval.toolName,
                request: pendingApproval.request as DesktopToolRequest,
                prompt: pendingApproval.prompt,
                rememberTarget: pendingApproval.rememberTarget,
                subagentSessionId: pendingApproval.subagentSessionId,
              }),
            }
          : {}),
        ...(pendingQuestions ? { pendingQuestions: mapPendingQuestions(pendingQuestions) } : {}),
        ...(activeRuntime?.threadModel ? { threadModel: activeRuntime.threadModel } : {}),
        ...(activeRuntime?.composerPrediction
          ? { composerPrediction: activeRuntime.composerPrediction }
          : {}),
        isBusy: conversationBusy,
        ...(activeBundle.rewindWarnings.length > 0
          ? {
              rewindWarnings: activeBundle.rewindWarnings.map((warning) => ({ ...warning })),
            }
          : {}),
        ...(activeBundle.cachedTodoSnapshot ? { todos: activeBundle.cachedTodoSnapshot } : {}),
        ...(activeBundle.contextUsage ? { contextUsage: { ...activeBundle.contextUsage } } : {}),
        ...(activeBundle.lastInputTokens !== undefined
          ? { lastInputTokens: activeBundle.lastInputTokens }
          : {}),
      },
      ...(activeBundle.activeSession ? { activeSession: activeBundle.activeSession } : {}),
      ...(this.subagentViewerTargetToolCallId
        ? (() => {
            const subagentViewer = buildSubagentViewerSnapshot(
              activeBundle,
              this.subagentViewerTargetToolCallId,
            );
            return subagentViewer ? { subagentViewer } : {};
          })()
        : {}),
      ...(() => {
        const paneSessions = this.ctx.sessions.buildPaneSessionsSnapshot(activeBundle);
        return paneSessions ? { paneSessions } : {};
      })(),
      ...(pendingWorkspaceCapabilityTrust ? { pendingWorkspaceCapabilityTrust } : {}),
      ...(pendingExtensionUi ? { pendingExtensionUi } : {}),
      ...(pendingExtensionHostRequests.length > 0 ? { pendingExtensionHostRequests } : {}),
    });
  }

  emitDreamUpdate(): void {
    if (!this.ctx.state() || this.dreamUpdateListenersSet.size === 0) {
      return;
    }
    const snapshot = this.buildSnapshot();
    for (const listener of this.dreamUpdateListenersSet) {
      listener(snapshot);
    }
  }

  emitLiveSnapshotUpdate(): void {
    this.lastLiveSnapshotEmitAtMs = Date.now();
    this.observeSessionActivity();
    if (!this.ctx.state() || this.dreamUpdateListenersSet.size === 0) {
      return;
    }
    const snapshot = this.buildSnapshot();
    for (const listener of this.dreamUpdateListenersSet) {
      listener(snapshot);
    }
    if (pumpDebugEnabled()) {
      this.debugLiveSnapshotEmitCount += 1;
      const windowMs = Date.now() - this.debugLiveSnapshotEmitWindowStartedAtMs;
      if (windowMs >= 5_000) {
        const hz = (this.debugLiveSnapshotEmitCount / Math.max(1, windowMs)) * 1_000;
        console.warn(
          `[desktop-host][pump] snapshot emits=${this.debugLiveSnapshotEmitCount} rate=${hz.toFixed(1)}/s`,
        );
        this.debugLiveSnapshotEmitCount = 0;
        this.debugLiveSnapshotEmitWindowStartedAtMs = Date.now();
      }
    }
  }

  notifySessionListUpdated(): void {
    this.sessionListRevision += 1;
    this.requestThrottledLiveSnapshotEmit();
    if (this.sessionListUpdateListeners.size === 0) {
      return;
    }
    for (const listener of this.sessionListUpdateListeners) {
      listener();
    }
  }

  applyRemoteSessionTitle(sessionId: string, title: string): void {
    const trimmed = title.trim();
    const bundle = this.ctx.sessionRegistry.get(sessionId);
    if (!trimmed || !bundle?.activeSession) {
      return;
    }
    bundle.activeSession.displayName = trimmed;
    if (sessionId === this.ctx.sessionRegistry.activeSessionId()) {
      this.emitLiveSnapshotUpdate();
    }
    this.notifySessionListUpdated();
  }

  projectRemoteUserTurn(
    bundle: SessionBundle,
    input: { text: string; explicitWorkspaceFiles: PendingWorkspaceFile[] },
  ): void {
    const displayText = input.text.trim();
    if (!displayText && input.explicitWorkspaceFiles.length === 0) {
      return;
    }
    const localFileAttachments =
      input.explicitWorkspaceFiles.length > 0
        ? input.explicitWorkspaceFiles.map((file) => ({
            path: file.path,
            name: path.basename(file.path),
            isImage: file.kind === "image",
          }))
        : undefined;
    this.clearAssistantContinuationMarkers(bundle);
    markSessionStarted(bundle);
    const userMessage: ConversationMessageSnapshot = {
      id: this.allocateMessageId(bundle),
      role: "user",
      content: displayText,
      pending: false,
      ...(localFileAttachments ? { localFileAttachments } : {}),
    };
    bundle.messages.push(userMessage);
    bundle.messageTimeline.beginUserTurn(displayText, {
      messageId: userMessage.id,
      ...(localFileAttachments ? { localFileAttachments } : {}),
    });
    this.resetStreamingPlacementState(false, bundle);
    bundle.conversationRevision += 1;
    this.requestThrottledLiveSnapshotEmit();
    this.notifySessionListUpdated();
  }

  desktopMessages(): ConversationMessageSnapshot[] {
    return this.ctx.activeBundle().messageTimeline.toMessages();
  }

  createMessageTimelineFromMessages(
    messages: ConversationMessageSnapshot[],
    timelineSnapshot?: DesktopTimelineTurnSnapshot[],
  ): DesktopMessageTimeline {
    let nextTimelineMessageId = nextMessageIdFromMessages(messages);
    if (timelineSnapshot && timelineSnapshot.length > 0) {
      try {
        return DesktopMessageTimeline.fromSnapshot(timelineSnapshot, {
          allocateMessageId: () => nextTimelineMessageId++,
          reserveMessageId: (messageId) => {
            if (messageId >= nextTimelineMessageId) {
              nextTimelineMessageId = messageId + 1;
            }
          },
        });
      } catch {
        nextTimelineMessageId = nextMessageIdFromMessages(messages);
      }
    }
    return DesktopMessageTimeline.fromMessages(messages, {
      allocateMessageId: () => nextTimelineMessageId++,
      reserveMessageId: (messageId) => {
        if (messageId >= nextTimelineMessageId) {
          nextTimelineMessageId = messageId + 1;
        }
      },
    });
  }

  rebuildMessageTimelineFromMessages(bundle: SessionBundle = this.ctx.activeBundle()): void {
    bundle.messageTimeline = this.createMessageTimelineFromMessages(bundle.messages);
  }

  takeNextTimelineAssistantSegmentKind(bundle: SessionBundle): DesktopTimelineSegmentKind {
    const kind = bundle.nextTimelineAssistantSegmentKind;
    bundle.nextTimelineAssistantSegmentKind = "initial";
    return kind;
  }

  markInterruptedToolsInCurrentTurn(): void {
    const messages = this.desktopMessages();
    let lastUser = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "user") {
        lastUser = index;
        break;
      }
    }
    for (let index = lastUser + 1; index < messages.length; index += 1) {
      const message = messages[index];
      const tool = message?.tool;
      if (!tool?.toolCallId) {
        continue;
      }
      if (
        tool.phase !== "preview" &&
        tool.phase !== "running" &&
        tool.phase !== "pending-approval"
      ) {
        continue;
      }
      const headline = i18n.t("error.interrupted", { toolName: tool.toolName });
      const failedTool = applyToolCallSummaryCopy(
        {
          ...tool,
          phase: "failed",
          headline,
          detailLines: [],
        },
        { headline },
      );
      this.ctx.activeBundle().messageTimeline.upsertToolMessage(tool.toolCallId, failedTool);
    }
    this.ctx.activeBundle().messages = this.desktopMessages();
  }

  private conversationContinuationContext(bundle?: SessionBundle): ConversationContinuationContext {
    return {
      activeBundle: () => bundle ?? this.ctx.activeBundle(),
      activeSessionId: () => this.ctx.sessionRegistry.activeSessionId(),
      lastToolSnapshotLogSignature: () => this.lastToolSnapshotLogSignature,
      setLastToolSnapshotLogSignature: (signature) => {
        this.lastToolSnapshotLogSignature = signature;
      },
    };
  }

  clearAssistantContinuationMarkers(bundle?: SessionBundle): void {
    clearAssistantContinuationMarkersFromService(this.conversationContinuationContext(bundle));
  }

  markAssistantMessageContinuable(content: string): void {
    markAssistantMessageContinuableFromService(this.conversationContinuationContext(), content);
  }

  latestContinuableAssistantMessage(): ConversationMessageSnapshot | undefined {
    return latestContinuableAssistantMessageFromService(this.conversationContinuationContext());
  }

  markLatestRenderableAssistantMessageContinuableInCurrentTurn(): void {
    markLatestRenderableAssistantMessageContinuableInCurrentTurnFromService(
      this.conversationContinuationContext(),
    );
  }

  private logContinuationSnapshotState(input: {
    rawMessages: ConversationMessageSnapshot[];
    visibleMessages: ConversationMessageSnapshot[];
    isBusy: boolean;
    pendingAux: PendingAssistantAux | undefined;
  }): void {
    logContinuationSnapshotStateFromService(input);
  }

  private logToolSnapshotState(input: {
    rawMessages: ConversationMessageSnapshot[];
    timelineMessages: ConversationMessageSnapshot[];
    visibleMessages: ConversationMessageSnapshot[];
    isBusy: boolean;
  }): void {
    logToolSnapshotStateFromService(this.conversationContinuationContext(), input);
  }

  syncSubagentToolStreamingOutput(bundle: SessionBundle): void {
    syncSubagentToolStreamingOutputFromService(this.conversationContinuationContext(), bundle);
  }

  syncChildArchives(bundle: SessionBundle = this.ctx.activeBundle()): void {
    syncChildArchivesFromService(this.conversationContinuationContext(), bundle);
  }

  applyRewindResult(bundle: SessionBundle, result: SessionRewindResult): void {
    const timeline = result.desktopMessageTimeline as PersistedDesktopTimelineTurnSnapshot[];
    const hydratedTimeline = hydrateTimelineSnapshotFromPersistence(timeline);
    bundle.messages = hydratedTimelineSnapshotToMessages(hydratedTimeline);
    bundle.messageTimeline = this.createMessageTimelineFromMessages(
      bundle.messages,
      hydratedTimeline,
    );
    bundle.runtime?.acceptRewind(
      result.desktopMessageTimelineRevision,
      result.presentationSequence,
    );
    bundle.archiveSubagentSessions = [];
    bundle.subagentDesktopMessagesBySessionId.clear();
    bundle.rewindableMessageIds = new Set(result.rewindableMessageIds);
    bundle.rewindWarnings = result.warnings.map((warning) => ({ ...warning }));
    bundle.messageIdCounter = nextMessageIdFromMessages(bundle.messages);
    bundle.conversationRevision += 1;
    bundle.contextUsage = undefined;
    cancelTodoClearingFromService(this.sessionTodosContext(), bundle.id);
    this.bundleOrchestrations.delete(bundle);
    this.resetStreamingPlacementState(true, bundle);
    markTimelinesPersisted(bundle, bundle.runtime?.presentationSequence());
  }

  async persistCurrentSessionIfNeeded(bundle?: SessionBundle): Promise<void> {
    const target = bundle ?? this.ctx.sessionRegistry.getActive();
    if (!target) {
      return;
    }
    await this.persistSessionBundle(target);
  }

  async persistSessionBundle(bundle: SessionBundle): Promise<void> {
    await persistDesktopSessionBundle(bundle);
  }

  allocateMessageId(bundle: SessionBundle = this.ctx.activeBundle()): number {
    const next = bundle.messageIdCounter;
    bundle.messageIdCounter += 1;
    return next;
  }

  insertUserApprovalReplyMessage(content: string, pendingToolCallId?: string): void {
    const trimmed = content.trim();
    if (!trimmed) {
      return;
    }

    const bundle = this.ctx.activeBundle();
    const inserted = bundle.messageTimeline.insertApprovalGuidanceUserReply(
      trimmed,
      pendingToolCallId,
      this.allocateMessageId(),
    );
    if (!inserted) {
      return;
    }
    bundle.messages = this.desktopMessages();
  }

  resetStreamingPlacementState(
    full: boolean,
    bundle: SessionBundle = this.ctx.activeBundle(),
  ): void {
    const orchestration = this.orchestrationFor(bundle);
    bundle.nextTimelineAssistantSegmentKind = "initial";
    if (!full) {
      return;
    }
    orchestration.runtimeEvents.reset();
  }

  observeSessionActivity(): void {
    for (const bundle of this.ctx.sessionRegistry.all()) {
      const active = isSessionBundleBusy(bundle) || bundle.runtime?.needsProjection() === true;
      if (this.sessionSettled(bundle, active)) {
        void notifySessionTaskComplete({
          sessionId: bundle.id,
          sessionName: bundle.activeSession?.displayName ?? "",
          finalReply: latestTurnFinalReply(bundle.messages),
        });
      }
    }
    void syncSessionPendingNotifications(this.collectSessionPendingAttention());
  }

  private collectSessionPendingAttention(): SessionPendingAttention[] {
    const entries: SessionPendingAttention[] = [];
    for (const bundle of this.ctx.sessionRegistry.all()) {
      const session = {
        sessionId: bundle.id,
        sessionName: bundle.activeSession?.displayName ?? "",
      };
      const approval = bundle.runtime?.currentPendingApproval();
      if (approval) {
        entries.push({
          ...session,
          kind: "approval",
          key: approval.requestId ?? approval.toolCallId ?? approval.toolName,
          ...(approval.requestId ? { requestId: approval.requestId } : {}),
          approval: {
            prompt: approval.prompt,
            toolName: approval.toolName,
            workspaceRoot: bundle.toolExecutorWorkspaceRoot ?? bundle.workspaceRoot,
          },
        });
      }
      const questions = bundle.runtime?.currentPendingQuestions();
      if (questions) {
        entries.push({
          ...session,
          kind: "ask-questions",
          key: `${questions.requestId ?? ""}:${questions.toolCallId}`,
          questions: () => mapPendingQuestions(questions),
        });
      }
    }
    return entries;
  }

  private hasSessionPumpWork(): boolean {
    for (const bundle of this.ctx.sessionRegistry.all()) {
      if (sessionBundleNeedsPumpTick(bundle) || bundle.runtime?.needsProjection() === true) {
        return true;
      }
    }
    return false;
  }

  private async runSessionPumpTick(): Promise<void> {
    await pumpSessionsCommand(this.ctx.conversation.sessionTurnContext());
    if (this.hasSessionPumpWork()) {
      if (Date.now() - this.lastLiveSnapshotEmitAtMs >= LIVE_SNAPSHOT_BUSY_HEARTBEAT_MS) {
        this.requestThrottledLiveSnapshotEmit();
      }
      this.maybeNotifySessionListDuringBackgroundActivity();
      return;
    }
    this.requestThrottledLiveSnapshotEmit();
    this.notifySessionListUpdated();
  }

  private maybeNotifySessionListDuringBackgroundActivity(): void {
    const activeId = this.ctx.sessionRegistry.activeSessionId();
    let backgroundBusy = false;
    for (const bundle of this.ctx.sessionRegistry.all()) {
      if (bundle.id !== activeId && isSessionBundleBusy(bundle)) {
        backgroundBusy = true;
        break;
      }
    }
    if (!backgroundBusy) {
      return;
    }
    const now = Date.now();
    if (now - this.lastSessionListNotifyAtMs < SESSION_LIST_NOTIFY_INTERVAL_MS) {
      return;
    }
    this.lastSessionListNotifyAtMs = now;
    this.notifySessionListUpdated();
  }

  requestThrottledLiveSnapshotEmit(): void {
    if (this.liveSnapshotEmitTimer !== undefined) {
      return;
    }
    const elapsedMs = Date.now() - this.lastLiveSnapshotEmitAtMs;
    const delayMs = Math.max(0, LIVE_SNAPSHOT_EMIT_THROTTLE_MS - elapsedMs);
    const timer = setTimeout(() => {
      this.liveSnapshotEmitTimer = undefined;
      this.emitLiveSnapshotUpdate();
    }, delayMs);
    timer.unref?.();
    this.liveSnapshotEmitTimer = timer;
  }

  async shutdown(): Promise<void> {
    for (const bundle of this.ctx.sessionRegistry.all()) {
      if (!bundle.activeSession || bundle.activeSession.kind === "ephemeral") {
        continue;
      }
      try {
        await tickSessionCommand(this.ctx.conversation.sessionTurnContext(), bundle);
        await this.persistSessionBundle(bundle);
      } catch {
        // Best-effort flush before exit; do not block teardown.
      }
    }
    this.sessionPump.stop();
    await Promise.allSettled(
      [...this.ctx.sessionRegistry.all()].map((bundle) => releaseSessionBundle(bundle)),
    );
    await disposeAllLspServices(this.lspServiceByWorkspaceRoot);
  }
}
