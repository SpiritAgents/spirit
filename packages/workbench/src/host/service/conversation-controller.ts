import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  buildAgentModeSystemMessage,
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
  PollRequest,
  QueuedUserTurnRequest,
  ReplyPendingApprovalRequest,
  ReplyPendingQuestionsRequest,
  ReplyWorkspaceCapabilityTrustRequest,
  RewindAndSubmitMessageRequest,
  SubmitUserTurnRequest,
} from "@spiritagent/api/types";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
} from "@spiritagent/api/workspace-trust";
import { modelRefKey } from "@spiritagent/config";
import i18n from "@spiritagent/i18n/host";
import { overlayExtensionRulesAndSkills } from "@spiritagent/instructions/contributions";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";
import { rewindDaemonSession } from "@spiritagent/sessions/host/daemon-sessions";
import { buildDesktopUiMarkdownPromptSection } from "@spiritagent/sessions/host/desktop-ui-markdown-prompt";
import { withOptionalPaneSessionActivation } from "@spiritagent/sessions/host/host-pane-session-scope";
import { hydrateSessionReferenceWiresInUserText } from "@spiritagent/sessions/host/hydrate-session-reference-wires";
import {
  WorkspaceMcpTrustPromptQueue,
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  evaluateWorkspaceMcpTrustGate,
  readWorkspaceMcpRawText,
} from "@spiritagent/sessions/host/mcp-trust-prompt";
import {
  canEnqueueUserTurn,
  enqueueUserTurnCommand,
  removeQueuedUserTurnCommand,
  reorderQueuedUserTurnCommand,
} from "@spiritagent/sessions/host/message-queue";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import { buildDesktopRuntimeBasicInfo } from "@spiritagent/sessions/host/runtime";
import { refreshMcpServices } from "@spiritagent/sessions/host/service-mcp";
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
import { buildActiveSkillPayload } from "@spiritagent/sessions/host/skills";
import {
  loadConfig,
  loadHostMetadata,
  saveConfig,
  spiritDataDir,
} from "@spiritagent/sessions/host/storage";
import { WorkspaceTasksTrustPromptQueue } from "@spiritagent/sessions/host/tasks-trust-prompt";
import {
  startWorktreeBootstrapTurnCommand,
  type WorktreeBootstrapHostContext,
} from "@spiritagent/sessions/host/worktree-bootstrap-orchestrator";
import { resolvePendingApprovalSessionId } from "@spiritagent/sessions/lib/pane-pending-turn-routing";
import {
  gitBranchLabelForBasicInfo,
  localFileAttachmentFromPath,
  workspaceFileReferenceAttachmentFromPath,
} from "@spiritagent/workspace";
import { normalizeWorkLocationKind } from "@spiritagent/workspace/git-workspace";

import { buildDreamContextText } from "../dreams.js";
import { AsyncSerialQueue } from "../serial-queue.js";
import { normalizeApprovalDecision, type WorkbenchServiceContext } from "./service-context.js";

export class ConversationController {
  /** Serialize trust prompts so one reply cannot authorize multiple workspaces. */
  private readonly workspaceCapabilityTrustQueue = new AsyncSerialQueue();
  private pendingWorkspaceCapabilityTrustState: WorkspaceCapabilityTrustRequest | undefined;
  private pendingRemoteWorkspaceCapabilityTrust:
    | {
        requestId: string;
        runtime: RemoteDesktopRuntime;
        finish: () => void;
      }
    | undefined;
  /** True once the current pending trust prompt has had a macrotask to reach the renderer. */
  private capabilityTrustPromptShown = false;
  private readonly tasksTrustPromptQueue: WorkspaceTasksTrustPromptQueue;
  private readonly mcpTrustPromptQueue: WorkspaceMcpTrustPromptQueue;

  constructor(private readonly ctx: WorkbenchServiceContext) {
    const tailAccessors = this.workspaceCapabilityTrustQueue.tailAccessors();
    this.tasksTrustPromptQueue = new WorkspaceTasksTrustPromptQueue({
      getPending: () => this.pendingWorkspaceCapabilityTrustState,
      setPending: (request) => {
        this.setCapabilityTrustPending(request);
      },
      isPromptShown: () => this.capabilityTrustPromptShown,
      ...tailAccessors,
      emit: () => this.ctx.runtime.emitCapabilityTrustSnapshotUpdate(),
      apply: (waiter, decision) =>
        this.ctx.automationsTasks.applyTasksCapabilityTrustDecision(waiter, decision),
    });
    this.mcpTrustPromptQueue = new WorkspaceMcpTrustPromptQueue({
      getPending: () => this.pendingWorkspaceCapabilityTrustState,
      setPending: (request) => {
        this.setCapabilityTrustPending(request);
      },
      isPromptShown: () => this.capabilityTrustPromptShown,
      ...tailAccessors,
      emit: () => this.ctx.runtime.emitCapabilityTrustSnapshotUpdate(),
      apply: (waiter, decision) => this.applyMcpCapabilityTrustDecision(waiter, decision),
    });
  }

  pendingWorkspaceCapabilityTrust(): WorkspaceCapabilityTrustRequest | undefined {
    return this.pendingWorkspaceCapabilityTrustState;
  }

  requestTasksCapabilityTrust(
    payload: NonNullable<WorkspaceCapabilityTrustRequest["tasks"]>,
    workspaceRoot: string,
  ): void {
    this.tasksTrustPromptQueue.request(payload, workspaceRoot);
  }

  sessionTurnContext(): SessionTurnOrchestratorContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ctx.ensureInitialized(workspaceRootOverride, options),
      requireRuntime: () => this.ctx.requireRuntime(),
      requireState: () => this.ctx.requireState(),
      requireConfig: () => this.ctx.requireState().config,
      resolveModelCapabilities: (ref) => this.ctx.providers.resolveModelCapabilities(ref),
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
      startDreamCollectorIfNeeded: () => this.ctx.automationsTasks.startDreamCollectorIfNeeded(),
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
      validateWorktreeBootstrapPreconditions: () => this.validateWorktreeBootstrapPreconditions(),
      executeWorktreeBootstrap: (userPrompt) =>
        this.ctx.gitWorkspace.executeWorktreeBootstrapForActiveBundle(userPrompt),
      setLastRuntimeError: (error) => {
        this.ctx.setLastRuntimeError(error);
      },
    };
  }

  private validateWorktreeBootstrapPreconditions(): void {
    const state = this.ctx.requireState();
    const bundle = this.ctx.activeBundle();

    if (!state.git.isRepository) {
      throw new Error(i18n.t("error.notGitRepoForWorktree"));
    }

    const baseBranch = bundle.pendingGitBranch ?? state.git.branch;
    if (!baseBranch) {
      throw new Error(i18n.t("error.cannotDetermineBaseBranch"));
    }
    if (!state.git.branches.includes(baseBranch)) {
      throw new Error(i18n.t("error.baseBranchNotFound", { branch: baseBranch }));
    }
  }

  async submitStartImplementing(): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      const runtime = this.ctx.requireRuntime();
      if (
        runtime.isBusy() ||
        runtime.currentPendingApproval() ||
        runtime.currentPendingQuestions()
      ) {
        throw new Error(i18n.t("error.runtimeBusy"));
      }

      const state = this.ctx.requireState();
      const bundle = this.ctx.activeBundle();
      if ((state.config.agentMode ?? "agent") !== "agent") {
        state.config.agentMode = "agent";
        await saveConfig(state.config);
        state.metadata = await loadHostMetadata(state.workspaceRoot, "agent", {
          activePlanPath: bundle.activePlanPath,
          workspaceBinding: state.workspaceBinding,
        });
      }
      return this.submitUserTurnAfterInitialized(i18n.t("workspace.startImplementing"), {
        startImplementing: true,
      });
    });
  }

  async compactHistory(request?: { sessionId?: string }): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      await withOptionalPaneSessionActivation(
        this.ctx.sessions.paneSessionScopeContext(),
        request?.sessionId,
        async () => {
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

          await runtime.startManualHistoryCompaction();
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
        },
      );
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async exportSession(request?: {
    sessionId?: string;
  }): Promise<{ snapshot: DesktopSnapshot; path: string }> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });

      const filePath = await withOptionalPaneSessionActivation(
        this.ctx.sessions.paneSessionScopeContext(),
        request?.sessionId,
        async () => {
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
          const agentModeSystemPrompt = buildAgentModeSystemMessage(state.metadata.planMetadata);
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
              ...(mcpCatalogSystemPrompt === undefined
                ? {}
                : { mcpCatalog: mcpCatalogSystemPrompt }),
              agentMode: agentModeSystemPrompt,
              ...(extensionsSystemPrompt === undefined
                ? {}
                : { extensions: extensionsSystemPrompt }),
              ...(dreamsSystemPrompt === undefined ? {} : { dreams: dreamsSystemPrompt }),
              ...(basicInfoSystemPrompt === undefined ? {} : { basicInfo: basicInfoSystemPrompt }),
              hostUi: buildDesktopUiMarkdownPromptSection(),
            },
            note: i18n.t("error.exportSessionNote"),
            message_count: remoteState?.apiMessages.length ?? runtime.history().length,
            messages: remoteState?.apiMessages ?? exportNeutralHistory([...runtime.history()]),
            api_request_trace_count:
              remoteState?.requestTrace.length ?? runtime.requestTrace().length,
            api_request_trace: remoteState?.requestTrace ?? [...runtime.requestTrace()],
          };

          await writeFile(outputPath, `${JSON.stringify(exportPayload, null, 2)}\n`, "utf8");

          await this.appendInlineAssistantReply(
            "/export-session",
            [i18n.t("error.exportSessionExported"), outputPath].join("\n"),
          );

          return outputPath;
        },
      );

      return {
        snapshot: this.ctx.runtime.buildSnapshot(),
        path: filePath,
      };
    });
  }

  async submitUserTurn(request: SubmitUserTurnRequest): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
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

      const targetSessionId = request.sessionId?.trim();
      const previousActive = this.ctx.sessionRegistry.getActive();
      const previousActiveId = this.ctx.sessionRegistry.activeSessionId();
      let restoredActive = false;

      const restorePreviousActive = () => {
        if (!restoredActive && previousActive && previousActiveId) {
          this.ctx.sessionRegistry.activate(previousActive);
          restoredActive = true;
        }
      };

      try {
        if (targetSessionId) {
          const targetBundle = this.ctx.sessionRegistry.get(targetSessionId);
          if (!targetBundle) {
            throw new Error("Session not found.");
          }
          if (this.ctx.sessionRegistry.getActive() !== targetBundle) {
            this.ctx.sessionRegistry.activate(targetBundle);
          }
        }

        const hydratedText = await hydrateSessionReferenceWiresInUserText(request.text);
        const bundle = this.ctx.activeBundle();
        const explicitWorkspaceFiles = await this.resolveMergedExplicitWorkspaceFiles(request);
        const turnSkills = await this.resolveTurnSkillsFromChipAliases(request.skillChipAliases);
        let snapshot: DesktopSnapshot;
        if (canEnqueueUserTurn(bundle)) {
          snapshot = await enqueueUserTurnCommand(this.sessionTurnContext(), {
            text: hydratedText,
            explicitWorkspaceFiles,
            turnSkills,
            chipNavigateMeta: request.chipNavigateMeta,
          });
        } else if (bundle.messages.length === 0 && bundle.workLocation === "worktree") {
          snapshot = await startWorktreeBootstrapTurnCommand(
            this.sessionTurnContext(),
            this.worktreeBootstrapHost(),
            hydratedText,
            { explicitWorkspaceFiles, turnSkills, chipNavigateMeta: request.chipNavigateMeta },
          );
        } else {
          snapshot = await this.submitUserTurnAfterInitialized(hydratedText, {
            explicitWorkspaceFiles,
            turnSkills,
            chipNavigateMeta: request.chipNavigateMeta,
          });
        }

        if (targetSessionId) {
          restorePreviousActive();
          return this.ctx.runtime.buildSnapshotProjectedForBundle(bundle);
        }

        restorePreviousActive();
        return snapshot;
      } catch (error) {
        restorePreviousActive();
        throw error;
      }
    }, "submit-user-turn");
  }

  async setLoopEnabled(enabled: boolean, sessionId?: string): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      const targetSessionId = sessionId?.trim();
      const bundle = targetSessionId
        ? this.ctx.sessionRegistry.get(targetSessionId)
        : this.ctx.activeBundle();
      if (!bundle) {
        throw new Error("Session not found.");
      }
      bundle.loopEnabled = enabled;
      const toolExecutor = await this.ctx.runtime.ensureToolExecutor(bundle);
      toolExecutor.setLoopToolExposure(enabled);
      bundle.runtime?.setLoopEnabled(enabled);
      await this.ctx.runtime.persistSessionBundle(bundle);
      return this.ctx.runtime.buildSnapshot();
    });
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
    await this.ctx.ensureInitialized(undefined, { fastPath: true });

    const targetSessionId = request.sessionId?.trim();
    const previousActive = this.ctx.sessionRegistry.getActive();
    const previousActiveId = this.ctx.sessionRegistry.activeSessionId();
    let restoredActive = false;

    const restorePreviousActive = () => {
      if (!restoredActive && previousActive && previousActiveId) {
        this.ctx.sessionRegistry.activate(previousActive);
        restoredActive = true;
      }
    };

    try {
      if (targetSessionId) {
        const targetBundle = this.ctx.sessionRegistry.get(targetSessionId);
        if (!targetBundle) {
          throw new Error("Session not found.");
        }
        if (this.ctx.sessionRegistry.getActive() !== targetBundle) {
          this.ctx.sessionRegistry.activate(targetBundle);
        }
      }

      const snapshot = await abortConversationCommand(this.sessionTurnContext());
      if (targetSessionId) {
        restorePreviousActive();
        return this.ctx.runtime.buildSnapshot();
      }
      restorePreviousActive();
      return snapshot;
    } catch (error) {
      restorePreviousActive();
      throw error;
    }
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
    return continueAssistantCompletionCommand(this.sessionTurnContext(), messageId);
  }

  async rewindAndSubmitMessage(request: RewindAndSubmitMessageRequest): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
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
    });
  }

  async submitUserTurnAfterInitialized(
    text: string,
    options: SubmitUserTurnAfterInitializedOptions = {},
  ): Promise<DesktopSnapshot> {
    return submitUserTurnAfterInitializedCommand(this.sessionTurnContext(), text, options);
  }

  async poll(request?: PollRequest): Promise<DesktopSnapshot> {
    await pollCommand(this.sessionTurnContext());
    const sessionId = request?.sessionId?.trim();
    if (!sessionId) {
      return this.ctx.runtime.buildSnapshot();
    }
    const bundle = this.ctx.sessionRegistry.get(sessionId);
    if (!bundle) {
      return this.ctx.runtime.buildSnapshot();
    }
    return this.ctx.runtime.buildSnapshotProjectedForBundle(bundle);
  }

  async tickSession(bundle: SessionBundle, options: { light?: boolean } = {}): Promise<void> {
    return tickSessionCommand(this.sessionTurnContext(), bundle, options);
  }

  async replyPendingApproval(request: ReplyPendingApprovalRequest): Promise<DesktopSnapshot> {
    const sessionId =
      request.sessionId?.trim() ??
      resolvePendingApprovalSessionId(this.ctx.runtime.buildSnapshot());
    if (sessionId) {
      await withOptionalPaneSessionActivation(
        this.ctx.sessions.paneSessionScopeContext(),
        sessionId,
        async () => {
          await replyPendingApprovalCommand(
            this.sessionTurnContext(),
            request.decision,
            request.requestId,
          );
        },
      );
      await this.refreshConfigAfterRememberedApproval(request.decision);
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      return this.ctx.runtime.buildSnapshot();
    }
    const snapshot = await replyPendingApprovalCommand(
      this.sessionTurnContext(),
      request.decision,
      request.requestId,
    );
    await this.refreshConfigAfterRememberedApproval(request.decision);
    return snapshot;
  }

  private async refreshConfigAfterRememberedApproval(
    decision: DesktopApprovalDecision,
  ): Promise<void> {
    if (decision.kind !== "allow" || decision.remember !== "config") {
      return;
    }
    this.ctx.requireState().config = await loadConfig();
  }

  async replyPendingQuestions(request: ReplyPendingQuestionsRequest): Promise<DesktopSnapshot> {
    const sessionId = request.sessionId?.trim();
    if (sessionId) {
      await withOptionalPaneSessionActivation(
        this.ctx.sessions.paneSessionScopeContext(),
        sessionId,
        async () => {
          await replyPendingQuestionsCommand(
            this.sessionTurnContext(),
            request.result,
            request.requestId,
          );
        },
      );
      await this.ctx.ensureInitialized(undefined, { fastPath: true });
      return this.ctx.runtime.buildSnapshot();
    }
    return replyPendingQuestionsCommand(
      this.sessionTurnContext(),
      request.result,
      request.requestId,
    );
  }

  private setCapabilityTrustPending(request: WorkspaceCapabilityTrustRequest): void {
    this.pendingWorkspaceCapabilityTrustState = request;
    this.capabilityTrustPromptShown = false;
    setImmediate(() => {
      if (this.pendingWorkspaceCapabilityTrustState === request) {
        this.capabilityTrustPromptShown = true;
      }
    });
  }

  enqueueRemoteWorkspaceCapabilityTrust(
    requestId: string,
    request: WorkspaceCapabilityTrustRequest,
    runtime: RemoteDesktopRuntime,
  ): void {
    void this.workspaceCapabilityTrustQueue.enqueue(
      () =>
        new Promise<void>((finish) => {
          this.setCapabilityTrustPending(request);
          this.pendingRemoteWorkspaceCapabilityTrust = {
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
    const remote = this.pendingRemoteWorkspaceCapabilityTrust;
    const pending = this.pendingWorkspaceCapabilityTrustState;
    if (!remote && !pending) {
      throw new Error("No pending workspace capability trust request");
    }
    this.pendingRemoteWorkspaceCapabilityTrust = undefined;
    this.pendingWorkspaceCapabilityTrustState = undefined;
    this.capabilityTrustPromptShown = false;
    this.ctx.runtime.emitLiveSnapshotUpdate();

    await this.tasksTrustPromptQueue.handleReply(request.decision, pending);
    await this.mcpTrustPromptQueue.handleReply(request.decision, pending);
    if (remote) {
      try {
        await remote.runtime.replyWorkspaceCapabilityTrust(remote.requestId, request.decision);
      } finally {
        remote.finish();
      }
    }
    return this.ctx.runtime.buildSnapshot();
  }

  async evaluateWorkspaceMcpTrust(): Promise<void> {
    const state = this.ctx.state();
    const workspaceRoot = state?.workspaceRoot;
    if (!workspaceRoot || state.workspaceBinding === "none") {
      return;
    }
    const gate = await evaluateWorkspaceMcpTrustGate({
      spiritDataDir: spiritDataDir(),
      workspaceRoot,
    });
    if (gate.status === "needsPrompt") {
      this.mcpTrustPromptQueue.request(gate.mcp, workspaceRoot);
    }
  }

  async applyMcpCapabilityTrustDecision(
    waiter: { workspaceRoot: string; contentHash: string },
    decision: WorkspaceCapabilityTrustDecision,
  ): Promise<void> {
    const rawText = readWorkspaceMcpRawText(waiter.workspaceRoot);
    if (rawText === undefined || computeWorkspaceMcpContentHash(rawText) !== waiter.contentHash) {
      return;
    }
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: spiritDataDir(),
      workspaceRoot: waiter.workspaceRoot,
      contentHash: waiter.contentHash,
      decision,
    });
    await this.ctx.remoteControl.notifyDaemonWorkspaceMcpTrust(
      waiter.workspaceRoot,
      waiter.contentHash,
      decision,
    );
    if (decision !== "deny") {
      await refreshMcpServices(this.ctx.extensions.mcpServiceMap().values());
      this.ctx.runtime.emitLiveSnapshotUpdate();
    }
  }

  private async resolveExplicitLocalFileAttachments(
    localFilePaths: readonly string[] | undefined,
  ): Promise<PendingWorkspaceFile[]> {
    if (!Array.isArray(localFilePaths) || localFilePaths.length === 0) {
      return [];
    }

    const attachments: PendingWorkspaceFile[] = [];
    for (const localFilePath of localFilePaths) {
      try {
        attachments.push(await localFileAttachmentFromPath(localFilePath));
      } catch {
        // Consistent with @ file references: silently ignore files that do not exist, are unreadable, or are unsupported.
      }
    }
    return attachments;
  }

  private async resolveReferencedWorkspaceFileAttachments(
    referencePaths: readonly string[] | undefined,
  ): Promise<PendingWorkspaceFile[]> {
    if (!Array.isArray(referencePaths) || referencePaths.length === 0) {
      return [];
    }

    const state = this.ctx.requireState();
    const attachments: PendingWorkspaceFile[] = [];
    for (const referencePath of referencePaths) {
      try {
        attachments.push(
          await workspaceFileReferenceAttachmentFromPath(state.workspaceRoot, referencePath),
        );
      } catch {
        // Only workspaceFile chips explicitly inserted by the composer reach this path; silently ignore parse failures.
      }
    }
    return attachments;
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
  ): Promise<PendingWorkspaceFile[]> {
    return this.mergeExplicitWorkspaceFiles(
      await this.resolveExplicitLocalFileAttachments(request.localFilePaths),
      await this.resolveReferencedWorkspaceFileAttachments(request.referencedWorkspaceFilePaths),
    );
  }

  private skillNameFromChipAlias(alias: string): string {
    const trimmed = alias.trim();
    if (!trimmed.startsWith("/")) {
      throw new Error(i18n.t("error.skillNameRequired"));
    }
    return trimmed.slice(1);
  }

  private async resolveTurnSkillsFromChipAliases(
    aliases: readonly string[] | undefined,
  ): Promise<ToolAgentActiveSkill[]> {
    if (!Array.isArray(aliases) || aliases.length === 0) {
      return [];
    }

    const turnSkills: ToolAgentActiveSkill[] = [];
    const seen = new Set<string>();
    for (const alias of aliases) {
      let skillName: string;
      try {
        skillName = this.skillNameFromChipAlias(alias);
      } catch {
        continue;
      }
      const key = skillName.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      try {
        const skill = this.requireEnabledSkillEntry(skillName);
        turnSkills.push(await buildActiveSkillPayload(skill));
      } catch {
        // Silently ignore skill chips that are not enabled or do not exist.
      }
    }
    return turnSkills;
  }

  private requireEnabledSkillEntry(skillName: string): {
    source: {
      id: string;
      scope: ToolAgentActiveSkill["scope"];
      name: string;
      description: string;
      path: string;
    };
    content: string;
  } {
    const normalized = skillName.trim();
    const entry = this.ctx
      .requireState()
      .metadata.skills.entries.find(
        (candidate) => candidate.enabled && candidate.source.name === normalized,
      );
    if (entry) {
      return entry;
    }
    const extensionSkill = this.ctx
      .requireState()
      .extensionInstructionContributions.skills.find((candidate) => candidate.name === normalized);
    if (extensionSkill) {
      return {
        source: {
          id: extensionSkill.id,
          scope: "extension",
          name: extensionSkill.name,
          description: extensionSkill.description,
          path: extensionSkill.path,
        },
        content: extensionSkill.content,
      };
    }
    throw new Error(i18n.t("error.skillNotFound", { name: normalized }));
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
