import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  buildBasicInfoSystemMessage,
  buildDreamsSystemMessage,
  buildExtensionsSystemMessage,
  buildMcpCatalogSystemMessage,
  buildRulesSystemMessage,
  buildSkillsCatalogSystemMessage,
  buildToolAgentHostPrompt,
  exportNeutralHistory,
  type ToolAgentActiveSkill,
  type PendingWorkspaceFile,
} from "@spiritagent/agent-core";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type {
  AbortConversationRequest,
  ConversationMessageSnapshot,
  DesktopApprovalDecision,
  DesktopSnapshot,
  QueuedUserTurnRequest,
  ReplyPendingApprovalRequest,
  ReplyPendingQuestionsRequest,
  ReplyWorkspaceCapabilityTrustRequest,
  RewindAndSubmitMessageRequest,
  SubmitUserTurnRequest,
} from "@spiritagent/api/types";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import { modelRefKey } from "@spiritagent/config";
import i18n from "@spiritagent/i18n/host";
import { overlayExtensionRulesAndSkills } from "@spiritagent/instructions/contributions";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";
import { rewindDaemonSession } from "@spiritagent/sessions/host/daemon-sessions";
import { buildDesktopUiMarkdownPromptSection } from "@spiritagent/sessions/host/desktop-ui-markdown-prompt";
import { resolvePaneGitSnapshotForMutation } from "@spiritagent/sessions/host/host-pane-workspace";
import { hydrateSessionReferenceWiresInUserText } from "@spiritagent/sessions/host/hydrate-session-reference-wires";
import {
  canEnqueueUserTurn,
  enqueueUserTurnCommand,
  removeQueuedUserTurnCommand,
  reorderQueuedUserTurnCommand,
} from "@spiritagent/sessions/host/message-queue";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import { buildDesktopRuntimeBasicInfo } from "@spiritagent/sessions/host/runtime";
import { markSessionStarted, type SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  abortConversationCommand,
  abortConversationInContext,
  continueAssistantCompletionCommand,
  pollCommand,
  replyPendingApprovalCommand,
  replyPendingQuestionsCommand,
  sendQueuedUserTurnNowCommand,
  submitUserTurnAfterInitializedCommand,
  tickSessionCommand,
  type SessionTurnOrchestratorContext,
  type SubmitUserTurnAfterInitializedOptions,
} from "@spiritagent/sessions/host/session-turn-orchestrator";
import {
  buildActiveSkillPayload,
  type ActiveSkillPayloadSource,
} from "@spiritagent/sessions/host/skills";
import { loadHostMetadata } from "@spiritagent/sessions/host/storage";
import {
  startWorktreeBootstrapTurnCommand,
  type WorktreeBootstrapHostContext,
} from "@spiritagent/sessions/host/worktree-bootstrap-orchestrator";
import {
  gitBranchLabelForBasicInfo,
  localFileAttachmentFromPath,
  workspaceFileReferenceAttachmentFromPath,
} from "@spiritagent/workspace";
import { normalizeWorkLocationKind } from "@spiritagent/workspace/git-workspace";

import { buildDreamContextText } from "../dreams.js";
import { AsyncSerialQueue } from "../serial-queue.js";
import {
  normalizeApprovalDecision,
  type HostState,
  type WorkbenchServiceContext,
} from "./service-context.js";
import { scopeToSession, sessionWorkspace } from "./session-scope.js";

/** Trust prompts belong to the host, whichever session a controller acts on. */
interface WorkspaceTrustPrompts {
  /** Serialize trust prompts so one reply cannot authorize multiple workspaces. */
  readonly queue: AsyncSerialQueue;
  request?: WorkspaceCapabilityTrustRequest;
  remote?: {
    requestId: string;
    runtime: RemoteDesktopRuntime;
    finish: () => void;
  };
}

export class ConversationController {
  constructor(
    private readonly ctx: WorkbenchServiceContext,
    private readonly trustPrompts: WorkspaceTrustPrompts = { queue: new AsyncSerialQueue() },
  ) {}

  /** The same commands for one loaded session, whatever is in the foreground. */
  forSession(sessionId: string | undefined): ConversationController {
    const ctx = scopeToSession(this.ctx, sessionId);
    return ctx === this.ctx ? this : new ConversationController(ctx, this.trustPrompts);
  }

  pendingWorkspaceCapabilityTrust(): WorkspaceCapabilityTrustRequest | undefined {
    return this.trustPrompts.request;
  }

  sessionTurnContext(): SessionTurnOrchestratorContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ctx.ensureInitialized(workspaceRootOverride, options),
      requireRuntime: () => this.ctx.requireRuntime(),
      requireState: () => this.ctx.requireState(),
      activeBundle: () => this.ctx.activeBundle(),
      allBundles: () => this.ctx.sessionRegistry.all(),
      bundleNeedsRuntimeProjection: (bundle) => bundle.runtime?.needsProjection() === true,
      getActiveBundle: () => this.ctx.sessionRegistry.getActive(),
      activeSessionId: () => this.ctx.sessionRegistry.activeSessionId(),
      emitLiveSnapshotUpdate: () => this.ctx.runtime.emitLiveSnapshotUpdate(),
      requestLiveSnapshotEmit: () => this.ctx.runtime.requestThrottledLiveSnapshotEmit(),
      notifySessionListUpdated: () => this.ctx.runtime.notifySessionListUpdated(),
      refreshRuntimeForBundle: (bundle) => this.ctx.runtime.refreshRuntimeForBundle(bundle),
      syncActiveRuntimePointer: () => {},
      clearAssistantContinuationMarkers: (bundle) =>
        this.ctx.runtime.clearAssistantContinuationMarkers(bundle),
      allocateMessageId: (bundle) => this.ctx.runtime.allocateMessageId(bundle),
      resetStreamingPlacementState: (full, bundle) =>
        this.ctx.runtime.resetStreamingPlacementState(full, bundle),
      persistCurrentSessionIfNeeded: (bundle) =>
        this.ctx.runtime.persistCurrentSessionIfNeeded(bundle),
      dispatchUserMessageExtensionEvent: (text, displayText, messageId) =>
        this.ctx.extensions.dispatchExtensionEvent({
          type: "onUserMessage",
          detail: {
            text,
            displayText,
            messageId,
          },
        }),
      ensureToolExecutor: (bundle) => this.ctx.runtime.ensureToolExecutor(bundle),
      refreshArchiveFromRuntime: (bundle) => this.ctx.runtime.refreshArchiveFromRuntime(bundle),
      orchestrationFor: (bundle) => this.ctx.runtime.orchestrationFor(bundle),
      rebuildMessageTimelineFromMessages: (bundle) =>
        this.ctx.runtime.rebuildMessageTimelineFromMessages(bundle),
      flushDeferredRuntimeRefreshIfIdle: (bundle) =>
        this.ctx.runtime.flushDeferredRuntimeRefreshIfIdle(bundle),
      refreshTodoSnapshotForBundle: (bundle) =>
        this.ctx.runtime.refreshTodoSnapshotForBundle(bundle),
      buildSnapshot: () => this.ctx.runtime.buildSnapshot(),
      startDreamCollectorIfNeeded: () => this.ctx.dreams.startDreamCollectorIfNeeded(),
      persistSessionBundle: (bundle) => this.ctx.runtime.persistSessionBundle(bundle),
      syncSubagentToolStreamingOutput: (bundle) =>
        this.ctx.runtime.syncSubagentToolStreamingOutput(bundle),
      markInterruptedToolsInCurrentTurn: () => this.ctx.runtime.markInterruptedToolsInCurrentTurn(),
      markAssistantMessageContinuable: (content) =>
        this.ctx.runtime.markAssistantMessageContinuable(content),
      markLatestRenderableAssistantMessageContinuableInCurrentTurn: () =>
        this.ctx.runtime.markLatestRenderableAssistantMessageContinuableInCurrentTurn(),
      latestContinuableAssistantMessage: () => this.ctx.runtime.latestContinuableAssistantMessage(),
      insertUserApprovalReplyMessage: (content, pendingToolCallId) =>
        this.ctx.runtime.insertUserApprovalReplyMessage(content, pendingToolCallId),
      normalizeApprovalDecision,
      runSessionEndForActive: (reason) =>
        this.ctx.runtime.runSessionEndForBundle(this.ctx.activeBundle(), reason),
      worktreeBootstrapHost: this.worktreeBootstrapHost(),
    };
  }

  worktreeBootstrapHost(): WorktreeBootstrapHostContext {
    return {
      validateWorktreeBootstrapPreconditions: (bundle) =>
        this.validateWorktreeBootstrapPreconditions(bundle),
      executeWorktreeBootstrap: (bundle, userPrompt) =>
        this.ctx.gitWorkspace.executeWorktreeBootstrap(bundle, userPrompt),
      setLastRuntimeError: (bundle, error) => {
        scopeToSession(this.ctx, bundle.id).setLastRuntimeError(error);
      },
    };
  }

  private async validateWorktreeBootstrapPreconditions(bundle: SessionBundle): Promise<void> {
    const git = await resolvePaneGitSnapshotForMutation(
      this.ctx.sessions.paneWorkspaceContext(),
      bundle,
    );
    if (!git.isRepository) {
      throw new Error(i18n.t("error.notGitRepoForWorktree"));
    }

    const baseBranch = bundle.pendingGitBranch ?? git.branch;
    if (!baseBranch) {
      throw new Error(i18n.t("error.cannotDetermineBaseBranch"));
    }
    if (!git.branches.includes(baseBranch)) {
      throw new Error(i18n.t("error.baseBranchNotFound", { branch: baseBranch }));
    }
  }

  /** Must run before the serialized part of a command that needs the runtime. */
  private async prepareTurn(): Promise<SessionBundle> {
    if (!this.ctx.initialized()) {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
    }
    const bundle = this.ctx.activeBundle();
    await this.ctx.runtime.prepareTurn(bundle);
    return bundle;
  }

  /**
   * Runs a command that needs the runtime. The foreground can change while the runtime is
   * prepared, so `work` gets the controller of the session the command was sent to.
   */
  private async onPreparedSession<T>(
    work: (session: ConversationController) => Promise<T>,
  ): Promise<T> {
    const bundle = await this.prepareTurn();
    return this.ctx.runSerialized(async () => {
      if (this.ctx.sessionRegistry.get(bundle.id) !== bundle) {
        throw new Error("Session not found.");
      }
      return work(this.forSession(bundle.id));
    });
  }

  async compactHistory(request?: { sessionId?: string }): Promise<DesktopSnapshot> {
    if (request?.sessionId) {
      return this.forSession(request.sessionId).compactHistory();
    }
    return this.onPreparedSession((session) => session.compactPrepared());
  }

  private async compactPrepared(): Promise<DesktopSnapshot> {
    const runtime = this.ctx.requireRuntime();
    if (this.ctx.activeBundle().activeSession?.readOnly) {
      throw new Error(i18n.t("error.readonlySessionCompact"));
    }
    if (runtime.currentPendingApproval() || runtime.currentPendingQuestions()) {
      throw new Error(i18n.t("error.pendingApprovalCompact"));
    }
    if (runtime.isBusy()) {
      throw new Error(i18n.t("error.runtimeBusy"));
    }

    await runtime.startManualForegroundCompaction();
    try {
      await runtime.poll();
      this.ctx.runtime
        .activeOrchestration()
        .runtimeEvents.applyRuntimeHostEvents(runtime.drainEvents());
    } catch (error) {
      runtime.abort();
      this.ctx.activeBundle().messageTimeline.abortActiveAssistantSegment();
      this.ctx.runtime
        .activeOrchestration()
        .runtimeEvents.applyRuntimeHostEvents(runtime.drainEvents());
      throw error;
    }

    this.ctx.runtime.activeOrchestration().runtimeEvents.consumeCompletedTurnResult();
    this.ctx.runtime.activeOrchestration().runtimeEvents.syncPendingToolStates();
    this.ctx.runtime
      .activeOrchestration()
      .runtimeEvents.syncAssistantPrefixFromHistoryBeforeToolRow();
    await this.ctx.runtime.flushDeferredRuntimeRefreshIfIdle();
    return this.ctx.runtime.buildSnapshot();
  }

  async exportSession(request?: {
    sessionId?: string;
  }): Promise<{ snapshot: DesktopSnapshot; path: string }> {
    if (request?.sessionId) {
      return this.forSession(request.sessionId).exportSession();
    }
    return this.onPreparedSession((session) => session.exportPrepared());
  }

  private async exportPrepared(): Promise<{ snapshot: DesktopSnapshot; path: string }> {
    const state = this.ctx.requireState();
    const runtime = this.ctx.requireRuntime();
    const remoteState = await runtime.exportState();
    const extensionSystemPrompts = await this.ctx.extensions.collectExtensionSystemPrompts();
    const overlay = overlayExtensionRulesAndSkills(
      state.metadata.rules.enabledRules,
      state.metadata.skills.enabledSkillCatalog,
      state.extensionInstructionContributions,
    );
    const rulesSystemPrompt = buildRulesSystemMessage(overlay.rules);
    const skillsCatalogSystemPrompt = buildSkillsCatalogSystemMessage(overlay.skills);
    const toolExecutor = await this.ctx.runtime.ensureToolExecutor(undefined, {
      ensureMcpToolingReady: true,
    });
    const mcpCatalogSystemPrompt = buildMcpCatalogSystemMessage(
      toolExecutor.mcpToolCatalogSnapshot(),
    );
    const extensionsSystemPrompt = buildExtensionsSystemMessage(extensionSystemPrompts);
    const dreamsSystemPrompt = buildDreamsSystemMessage(
      await buildDreamContextText({
        workspaceRoot: state.workspaceRoot,
        gitBranch: state.git.branch,
      }),
    );
    const basicInfoSystemPrompt = buildBasicInfoSystemMessage(
      buildDesktopRuntimeBasicInfo(
        state.workspaceRoot,
        toolExecutor,
        gitBranchLabelForBasicInfo(state.git),
        this.ctx.activeBundle().id,
      ),
    );
    const exportedAtUnixSecs = Math.floor(Date.now() / 1000);
    const outputPath = path.join(
      tmpdir(),
      `spirit-llm-export-${exportedAtUnixSecs}-${process.pid}.json`,
    );
    const exportPayload = {
      export_version: 2,
      exported_at_unix_secs: exportedAtUnixSecs,
      active_model: modelRefKey(state.config.activeModel),
      working_directory: state.workspaceRoot,
      system_prompts: remoteState?.systemPrompts ?? {
        tool_agent: buildToolAgentHostPrompt(
          state.config.activeModel.name,
          resolveModelProfile(state.config, state.config.activeModel)?.providerId,
        ),
        ...(rulesSystemPrompt === undefined ? {} : { rules: rulesSystemPrompt }),
        ...(skillsCatalogSystemPrompt === undefined
          ? {}
          : { skillsCatalog: skillsCatalogSystemPrompt }),
        ...(mcpCatalogSystemPrompt === undefined ? {} : { mcpCatalog: mcpCatalogSystemPrompt }),
        ...(extensionsSystemPrompt === undefined ? {} : { extensions: extensionsSystemPrompt }),
        ...(dreamsSystemPrompt === undefined ? {} : { dreams: dreamsSystemPrompt }),
        ...(basicInfoSystemPrompt === undefined ? {} : { basicInfo: basicInfoSystemPrompt }),
        hostUi: buildDesktopUiMarkdownPromptSection(),
      },
      note: i18n.t("error.exportSessionNote"),
      message_count: remoteState?.apiMessages.length ?? runtime.history().length,
      messages: remoteState?.apiMessages ?? exportNeutralHistory([...runtime.history()]),
      api_request_trace_count: remoteState?.requestTrace.length ?? runtime.requestTrace().length,
      api_request_trace: remoteState?.requestTrace ?? [...runtime.requestTrace()],
    };

    await writeFile(outputPath, `${JSON.stringify(exportPayload, null, 2)}\n`, "utf8");

    await this.appendInlineAssistantReply(
      "/export-session",
      [i18n.t("error.exportSessionExported"), outputPath].join("\n"),
    );
    return {
      snapshot: this.ctx.runtime.buildSnapshot(),
      path: outputPath,
    };
  }

  async submitUserTurn({ sessionId, ...request }: SubmitUserTurnRequest): Promise<DesktopSnapshot> {
    if (sessionId?.trim()) {
      return this.forSession(sessionId).submitUserTurn(request);
    }
    return this.onPreparedSession((session) => session.submitPrepared(request));
  }

  private async submitPrepared(
    request: Omit<SubmitUserTurnRequest, "sessionId">,
  ): Promise<DesktopSnapshot> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const trimmed = request.text.trim();
    const hasLocalFiles =
      Array.isArray(request.localFilePaths) && request.localFilePaths.length > 0;
    const hasReferencedPaths =
      Array.isArray(request.referencedWorkspaceFilePaths) &&
      request.referencedWorkspaceFilePaths.length > 0;
    if (!trimmed && !hasLocalFiles && !hasReferencedPaths) {
      throw new Error(i18n.t("error.messageRequired"));
    }

    const bundle = this.ctx.activeBundle();
    const workspace = sessionWorkspace(bundle, this.ctx.requireState());
    const [hydratedText, explicitWorkspaceFiles, turnSkills] = await Promise.all([
      hydrateSessionReferenceWiresInUserText(request.text),
      this.resolveMergedExplicitWorkspaceFiles(request, workspace.workspaceRoot),
      this.resolveTurnSkillsFromChipAliases(request.skillChipAliases, workspace),
    ]);
    const options = {
      bundle,
      explicitWorkspaceFiles,
      turnSkills,
      chipNavigateMeta: request.chipNavigateMeta,
    };
    if (canEnqueueUserTurn(bundle)) {
      return enqueueUserTurnCommand(this.sessionTurnContext(), {
        ...options,
        text: hydratedText,
      });
    }
    if (bundle.messages.length === 0 && bundle.workLocation === "worktree") {
      return startWorktreeBootstrapTurnCommand(
        this.sessionTurnContext(),
        this.worktreeBootstrapHost(),
        hydratedText,
        options,
      );
    }
    return this.submitUserTurnAfterInitialized(hydratedText, options);
  }

  async setApprovalLevel(
    approvalLevel: ApprovalLevel,
    sessionId?: string,
  ): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      const normalized = normalizeApprovalLevel(approvalLevel);
      const targetSessionId = sessionId?.trim();
      const bundle = targetSessionId
        ? this.ctx.sessionRegistry.get(targetSessionId)
        : this.ctx.activeBundle();
      if (!bundle) {
        throw new Error("Session not found.");
      }
      bundle.approvalLevel = normalized;
      const toolExecutor = await this.ctx.runtime.ensureToolExecutor(bundle);
      toolExecutor.setApprovalLevel(normalized);
      await bundle.runtime?.setApprovalLevel(normalized);
      await this.ctx.runtime.persistSessionBundle(bundle);
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async setPendingGitBranch(branch: string): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      const state = this.ctx.requireState();
      const normalized = branch.trim();
      if (!state.git.isRepository) {
        throw new Error(i18n.t("error.notGitRepo"));
      }
      if (!normalized) {
        throw new Error(i18n.t("error.branchNameRequired"));
      }
      if (!state.git.branches.includes(normalized)) {
        throw new Error(i18n.t("error.branchNotFound", { branch: normalized }));
      }
      this.ctx.activeBundle().pendingGitBranch = normalized;
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async setWorkLocation(workLocation: WorkLocationKind): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      this.ctx.activeBundle().workLocation = normalizeWorkLocationKind(workLocation);
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async abortConversation(request: AbortConversationRequest = {}): Promise<DesktopSnapshot> {
    return abortConversationCommand(this.forSession(request.sessionId).sessionTurnContext());
  }

  async abortShell(toolCallId: string): Promise<DesktopSnapshot> {
    const bundle = this.ctx.activeBundle();
    await bundle.runtime?.abortShell(toolCallId);
    return this.ctx.runtime.buildSnapshot();
  }

  async moveToBackground(toolCallId: string): Promise<DesktopSnapshot> {
    const bundle = this.ctx.activeBundle();
    await bundle.runtime?.moveTaskToBackground(toolCallId);
    return this.ctx.runtime.buildSnapshot();
  }

  async reorderQueuedUserTurn(request: QueuedUserTurnRequest): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      return reorderQueuedUserTurnCommand(this.sessionTurnContext(), request.queueId);
    });
  }

  async sendQueuedUserTurnNow(request: QueuedUserTurnRequest): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      return sendQueuedUserTurnNowCommand(this.sessionTurnContext(), request.queueId);
    });
  }

  async removeQueuedUserTurn(request: QueuedUserTurnRequest): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      return removeQueuedUserTurnCommand(this.sessionTurnContext(), request.queueId);
    });
  }

  async continueAssistantCompletion(messageId: number): Promise<DesktopSnapshot> {
    const { id } = await this.prepareTurn();
    return continueAssistantCompletionCommand(this.forSession(id).sessionTurnContext(), messageId);
  }

  async rewindAndSubmitMessage(request: RewindAndSubmitMessageRequest): Promise<DesktopSnapshot> {
    return this.onPreparedSession((session) => session.rewindPrepared(request));
  }

  private async rewindPrepared(request: RewindAndSubmitMessageRequest): Promise<DesktopSnapshot> {
    const runtime = this.ctx.requireRuntime();
    if (runtime.isBusy()) {
      const aborted = await abortConversationInContext(this.sessionTurnContext());
      if (!aborted && this.ctx.requireRuntime().isBusy()) {
        throw new Error(i18n.t("error.runtimeBusy"));
      }
    }
    if (!Number.isFinite(request.messageId)) {
      throw new Error(i18n.t("error.invalidMessageId"));
    }

    const bundle = this.ctx.activeBundle();
    if (!bundle.rewindableMessageIds.has(request.messageId)) {
      throw new Error(i18n.t("error.noCheckpoint"));
    }
    await bundle.runtime?.timelinePushesSettled();
    this.ctx.runtime.applyRewindResult(
      bundle,
      await rewindDaemonSession(bundle.id, request.messageId),
    );
    await this.ctx.runtime.refreshTodoSnapshotForBundle(bundle);
    return this.submitUserTurnAfterInitialized(request.text, {
      preserveRewindWarnings: true,
      explicitWorkspaceFiles: await this.resolveExplicitLocalFileAttachments(
        request.localFilePaths,
      ),
      chipNavigateMeta: request.chipNavigateMeta,
    });
  }

  async submitUserTurnAfterInitialized(
    text: string,
    options: SubmitUserTurnAfterInitializedOptions = {},
  ): Promise<DesktopSnapshot> {
    return submitUserTurnAfterInitializedCommand(this.sessionTurnContext(), text, options);
  }

  async poll(): Promise<DesktopSnapshot> {
    return pollCommand(this.sessionTurnContext());
  }

  async tickSession(bundle: SessionBundle, options: { light?: boolean } = {}): Promise<void> {
    return tickSessionCommand(this.sessionTurnContext(), bundle, options);
  }

  /** Whose approval a reply without a session ID answers. */
  private pendingApprovalSessionId(): string | undefined {
    const active = this.ctx.activeBundle();
    if (active.runtime?.currentPendingApproval()) {
      return active.id;
    }
    return this.ctx.sessions
      .visiblePaneSessionIds()
      .find((sessionId) =>
        this.ctx.sessionRegistry.get(sessionId)?.runtime?.currentPendingApproval(),
      );
  }

  async replyPendingApproval(request: ReplyPendingApprovalRequest): Promise<DesktopSnapshot> {
    const sessionId = request.sessionId?.trim() || this.pendingApprovalSessionId();
    await replyPendingApprovalCommand(
      this.forSession(sessionId).sessionTurnContext(),
      request.decision,
      request.requestId,
    );
    await this.refreshConfigAfterRememberedApproval(request.decision);
    return this.ctx.runtime.buildSnapshot();
  }

  private async refreshConfigAfterRememberedApproval(
    decision: DesktopApprovalDecision,
  ): Promise<void> {
    if (decision.kind !== "allow" || decision.remember !== "config") {
      return;
    }
    await this.ctx.runtime.reloadConfig();
  }

  async replyPendingQuestions(request: ReplyPendingQuestionsRequest): Promise<DesktopSnapshot> {
    return replyPendingQuestionsCommand(
      this.forSession(request.sessionId).sessionTurnContext(),
      request.result,
      request.requestId,
    );
  }

  enqueueRemoteWorkspaceCapabilityTrust(
    requestId: string,
    request: WorkspaceCapabilityTrustRequest,
    runtime: RemoteDesktopRuntime,
  ): void {
    void this.trustPrompts.queue.enqueue(
      () =>
        new Promise<void>((finish) => {
          this.trustPrompts.request = request;
          this.trustPrompts.remote = {
            requestId,
            runtime,
            finish,
          };
          this.ctx.runtime.emitLiveSnapshotUpdate();
        }),
    );
  }

  async replyWorkspaceCapabilityTrust(
    request: ReplyWorkspaceCapabilityTrustRequest,
  ): Promise<DesktopSnapshot> {
    const remote = this.trustPrompts.remote;
    if (!remote) {
      throw new Error("No pending workspace capability trust request");
    }
    this.trustPrompts.remote = undefined;
    this.trustPrompts.request = undefined;
    this.ctx.runtime.emitLiveSnapshotUpdate();

    try {
      await remote.runtime.replyWorkspaceCapabilityTrust(remote.requestId, request.decision);
    } finally {
      remote.finish();
    }
    return this.ctx.runtime.buildSnapshot();
  }

  private async resolveExplicitLocalFileAttachments(
    localFilePaths: readonly string[] | undefined,
  ): Promise<PendingWorkspaceFile[]> {
    if (!Array.isArray(localFilePaths) || localFilePaths.length === 0) {
      return [];
    }

    const resolved = await Promise.all(
      localFilePaths.map(async (localFilePath) => {
        try {
          return await localFileAttachmentFromPath(localFilePath);
        } catch {
          // Consistent with @ file references: silently ignore files that do not exist, are unreadable, or are unsupported.
          return undefined;
        }
      }),
    );
    return resolved.filter(
      (attachment): attachment is PendingWorkspaceFile => attachment !== undefined,
    );
  }

  private async resolveReferencedWorkspaceFileAttachments(
    referencePaths: readonly string[] | undefined,
    workspaceRoot: string,
  ): Promise<PendingWorkspaceFile[]> {
    if (!Array.isArray(referencePaths) || referencePaths.length === 0) {
      return [];
    }

    const resolved = await Promise.all(
      referencePaths.map(async (referencePath) => {
        try {
          return await workspaceFileReferenceAttachmentFromPath(workspaceRoot, referencePath);
        } catch {
          // Only workspaceFile chips explicitly inserted by the composer reach this path; silently ignore parse failures.
          return undefined;
        }
      }),
    );
    return resolved.filter(
      (attachment): attachment is PendingWorkspaceFile => attachment !== undefined,
    );
  }

  private mergeExplicitWorkspaceFiles(
    ...groups: readonly PendingWorkspaceFile[][]
  ): PendingWorkspaceFile[] {
    const seen = new Set<string>();
    const merged: PendingWorkspaceFile[] = [];
    for (const group of groups) {
      for (const file of group) {
        const key = file.path.replace(/\\/gu, "/").toLowerCase();
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        merged.push(file);
      }
    }
    return merged;
  }

  private async resolveMergedExplicitWorkspaceFiles(
    request: Pick<SubmitUserTurnRequest, "localFilePaths" | "referencedWorkspaceFilePaths">,
    workspaceRoot: string,
  ): Promise<PendingWorkspaceFile[]> {
    const [localFiles, referencedFiles] = await Promise.all([
      this.resolveExplicitLocalFileAttachments(request.localFilePaths),
      this.resolveReferencedWorkspaceFileAttachments(
        request.referencedWorkspaceFilePaths,
        workspaceRoot,
      ),
    ]);
    return this.mergeExplicitWorkspaceFiles(localFiles, referencedFiles);
  }

  private async resolveTurnSkillsFromChipAliases(
    aliases: readonly string[] | undefined,
    { workspaceRoot, workspaceBinding }: Pick<HostState, "workspaceRoot" | "workspaceBinding">,
  ): Promise<ToolAgentActiveSkill[]> {
    if (!Array.isArray(aliases) || aliases.length === 0) {
      return [];
    }

    const names = new Map<string, string>();
    for (const alias of aliases) {
      const trimmed = typeof alias === "string" ? alias.trim() : "";
      if (!trimmed.startsWith("/")) continue;
      const skillName = trimmed.slice(1).trim();
      const key = skillName.toLowerCase();
      if (skillName && !names.has(key)) names.set(key, skillName);
    }
    if (names.size === 0) return [];

    const state = this.ctx.requireState();
    const metadata = await loadHostMetadata(workspaceRoot, { workspaceBinding });
    const uniqueSkills: ActiveSkillPayloadSource[] = [];
    for (const name of names.values()) {
      const entry = metadata.skills.entries.find(
        (candidate) => candidate.enabled && candidate.source.name === name,
      );
      if (entry) {
        uniqueSkills.push(entry);
        continue;
      }
      const extensionSkill = state.extensionInstructionContributions.skills.find(
        (candidate) => candidate.name === name,
      );
      if (extensionSkill) {
        uniqueSkills.push({ source: extensionSkill, content: extensionSkill.content });
      }
    }
    const resolved = await Promise.all(
      uniqueSkills.map(async (skill) => {
        try {
          return await buildActiveSkillPayload(skill);
        } catch {
          return undefined;
        }
      }),
    );
    return resolved.filter((skill): skill is ToolAgentActiveSkill => skill !== undefined);
  }

  private async appendInlineAssistantReply(
    displayText: string,
    assistantText: string,
  ): Promise<DesktopSnapshot> {
    const bundle = this.ctx.activeBundle();
    bundle.rewindWarnings = [];
    this.ctx.runtime.clearAssistantContinuationMarkers();
    markSessionStarted(bundle);
    const userMessage: ConversationMessageSnapshot = {
      id: this.ctx.runtime.allocateMessageId(),
      role: "user",
      content: displayText,
      pending: false,
    };
    bundle.messages.push(userMessage);
    bundle.messageTimeline.beginUserTurn(userMessage.content, {
      messageId: userMessage.id,
    });
    this.ctx.runtime.resetStreamingPlacementState(false);
    bundle.messageTimeline.beginAssistantSegment("initial");
    bundle.messageTimeline.materializeCompletedAssistantText(assistantText);
    bundle.messageTimeline.markActiveTurnCompleted();
    bundle.messages = this.ctx.runtime.desktopMessages();
    await this.ctx.runtime.persistCurrentSessionIfNeeded();
    return this.ctx.runtime.buildSnapshot();
  }
}
