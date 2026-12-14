import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { DesktopAgentMode } from "@spiritagent/ui/composer";
import { isCompactSlashComposerRequest, isExportSessionSlashInput } from "@spiritagent/ui/composer";
import type { ComposerDraftStore } from "@/hooks/composer-draft-store";
import {
  beginDoodleNavigation,
  cancelDoodleNavigation,
  commitDoodleNavigation,
  type DoodleVariantId,
} from "@/lib/doodle";
import i18n from "@/lib/i18n";
import { resolvePaneDesktopSnapshot } from "@/lib/pane-desktop-snapshot";
import { isSubagentToolCallPending } from "@/lib/subagent-viewer-pending";
import type {
  AbortConversationRequest,
  ApprovalLevel,
  BeginSideChatPaneSessionResponse,
  BeginSplitPaneSessionResponse,
  DesktopApprovalDecision,
  DesktopSnapshot,
  ForkSessionIntoSideChatRequest,
  ForkSessionRequest,
  RewindAndSubmitMessageRequest,
  SubmitUserTurnRequest,
} from "@spiritagent/api/types";
import {
  buildAskQuestionsResult,
  describeError,
  isRemoteWebHostClient,
  requireApi,
  snapshotIncludesWorkspaceDoodleVariants,
  type QuestionDraft,
} from "./helpers";
import type { DesktopRuntimeCore } from "./types";

export interface UseSessionRuntimeOptions {
  core: DesktopRuntimeCore;
  composerDraftStore: ComposerDraftStore;
  pendingQuestions: DesktopSnapshot["conversation"]["pendingQuestions"] | null;
  questionDrafts: Record<string, QuestionDraft>;
  setApprovalGuidance: Dispatch<SetStateAction<string>>;
  setAgentModeChipDismissed: Dispatch<SetStateAction<boolean>>;
}

export function useSessionRuntime({
  core,
  composerDraftStore,
  pendingQuestions,
  questionDrafts,
  setApprovalGuidance,
  setAgentModeChipDismissed,
}: UseSessionRuntimeOptions) {
  const {
    api,
    snapshot,
    snapshotRef,
    settingsRef,
    busyActionRef,
    agentModeChipDismissedRef,
    webViewingSessionId,
    webViewingSessionIdRef,
    sessionNavigationGenerationRef,
    pendingSessionNavigationRef,
    setBusyAction,
    setPaneSendBusySessionId,
    setRuntimeError,
    setQuestionError,
    setSettings,
    advanceSessionNavigationGeneration,
    applySnapshot,
    refreshSessions,
    acknowledgeSessionAttention,
    syncWebViewingSessionId,
    stashSessionUi,
    restoreSessionUi,
    resetComposerAfterSend,
    applyComposerSeed,
  } = core;

  const [layoutNavigationPending, setLayoutNavigationPendingState] = useState(false);
  const [navigationDoodleVariant, setNavigationDoodleVariant] = useState<DoodleVariantId | null>(
    null,
  );

  const setLayoutNavigationPending = useCallback((pending: boolean) => {
    setLayoutNavigationPendingState((current) => (current === pending ? current : pending));
  }, []);

  const beginNavigationDoodle = useCallback(
    (navGeneration: number) => {
      const variant = beginDoodleNavigation(navGeneration, {
        includeWorkspaceVariants: snapshotIncludesWorkspaceDoodleVariants(snapshotRef.current),
      });
      setNavigationDoodleVariant(variant);
      return variant;
    },
    [snapshotRef],
  );

  const finishNavigationDoodle = useCallback((navGeneration: number) => {
    cancelDoodleNavigation(navGeneration);
    setNavigationDoodleVariant(null);
  }, []);

  const sendMessage = useCallback(
    async (request: SubmitUserTurnRequest = { text: composerDraftStore.getPlainText() }) => {
      if (!api) {
        return false;
      }

      const localFilePaths = request.localFilePaths ?? [];
      const referencedWorkspaceFilePaths = request.referencedWorkspaceFilePaths ?? [];
      const skillChipAliases = request.skillChipAliases ?? [];
      const hasLocalFiles = localFilePaths.length > 0;
      const hasReferencedPaths = referencedWorkspaceFilePaths.length > 0;
      const text = request.text.trim();
      if (!text && !hasLocalFiles && !hasReferencedPaths) {
        return false;
      }

      // If a session reset (Cmd+N / New Thread) or session open is still completing on the host,
      // wait for it to settle before reading snapshot/targetSessionId so messages typed in the
      // new-thread screen never leak into the previous historical session.
      let waitedForReset = false;
      while (pendingSessionNavigationRef.current) {
        const pending = pendingSessionNavigationRef.current;
        if (pending.kind === "reset") {
          waitedForReset = true;
        }
        await pending.promise;
      }

      const slashTargetSessionId = waitedForReset
        ? isRemoteWebHostClient(api.kind)
          ? webViewingSessionIdRef.current.trim() || webViewingSessionId.trim() || undefined
          : undefined
        : request.sessionId?.trim() || undefined;

      if (isExportSessionSlashInput(text)) {
        if (hasLocalFiles) {
          setRuntimeError(i18n.t("error.attachmentsNotSupportedWithSlash"));
          return false;
        }
        if (!api.exportSession) {
          setRuntimeError(i18n.t("error.hostNotSupportExportSession"));
          return false;
        }

        setBusyAction("send");
        try {
          const next = await api.exportSession(
            slashTargetSessionId ? { sessionId: slashTargetSessionId } : undefined,
          );
          applySnapshot(next);
          if (!slashTargetSessionId) {
            resetComposerAfterSend(settingsRef.current.agentMode);
          }
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        } finally {
          setBusyAction("");
        }
      }
      if (isCompactSlashComposerRequest(text, skillChipAliases)) {
        if (hasLocalFiles) {
          setRuntimeError(i18n.t("error.attachmentsNotSupportedWithSlash"));
          return false;
        }

        setBusyAction("send");
        try {
          const next = await api.compactHistory(
            slashTargetSessionId ? { sessionId: slashTargetSessionId } : undefined,
          );
          applySnapshot(next);
          if (!slashTargetSessionId) {
            resetComposerAfterSend(settingsRef.current.agentMode);
          }
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        } finally {
          setBusyAction("");
        }
      }
      const targetSessionId = waitedForReset
        ? isRemoteWebHostClient(api.kind)
          ? webViewingSessionIdRef.current.trim() || webViewingSessionId.trim()
          : undefined
        : (request.sessionId?.trim() ??
          (isRemoteWebHostClient(api.kind)
            ? webViewingSessionIdRef.current.trim() || webViewingSessionId.trim()
            : undefined));
      if (isRemoteWebHostClient(api.kind) && !targetSessionId) {
        return false;
      }
      const latestSnapshot = snapshotRef.current ?? snapshot;
      const effectiveSnapshot =
        targetSessionId && latestSnapshot
          ? resolvePaneDesktopSnapshot(latestSnapshot, targetSessionId)
          : latestSnapshot;

      if (effectiveSnapshot?.activeSession?.readOnly) {
        setRuntimeError(i18n.t("error.readonlySessionSend"));
        return false;
      }

      const canEnqueueWhileBusy =
        effectiveSnapshot?.conversation.isBusy === true &&
        !effectiveSnapshot.conversation.pendingToolApproval &&
        !effectiveSnapshot.conversation.pendingQuestions;
      if (effectiveSnapshot?.conversation.isBusy && !canEnqueueWhileBusy) {
        setRuntimeError(i18n.t("error.pendingApprovalSend"));
        return false;
      }

      const paneSendKey = targetSessionId ? targetSessionId : null;
      if (paneSendKey) {
        setPaneSendBusySessionId(paneSendKey);
      } else {
        setBusyAction("send");
      }
      try {
        if (hasLocalFiles && skillChipAliases.length > 0) {
          setRuntimeError(i18n.t("error.attachmentsNotSupportedWithSlash"));
          return false;
        }
        const next = await api.submitUserTurn({
          text: request.text,
          ...(hasLocalFiles ? { localFilePaths } : {}),
          ...(hasReferencedPaths ? { referencedWorkspaceFilePaths } : {}),
          ...(skillChipAliases.length > 0 ? { skillChipAliases } : {}),
          ...(request.chipNavigateMeta?.length
            ? { chipNavigateMeta: request.chipNavigateMeta }
            : {}),
          ...(targetSessionId ? { sessionId: targetSessionId } : {}),
        });
        if (isRemoteWebHostClient(api.kind)) {
          syncWebViewingSessionId(next.activeSession?.sessionId ?? targetSessionId);
        }
        applySnapshot(next);
        if (!targetSessionId) {
          resetComposerAfterSend(settingsRef.current.agentMode, {
            loopEnabled: next.conversation.loopEnabled === true,
          });
        }
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        if (paneSendKey) {
          setPaneSendBusySessionId(null);
        } else {
          setBusyAction("");
        }
      }
    },
    [
      api,
      applySnapshot,
      composerDraftStore,
      pendingSessionNavigationRef,
      refreshSessions,
      resetComposerAfterSend,
      setBusyAction,
      setPaneSendBusySessionId,
      setRuntimeError,
      settingsRef,
      snapshot,
      snapshotRef,
      syncWebViewingSessionId,
      webViewingSessionId,
      webViewingSessionIdRef,
    ],
  );

  const submitStartImplementing = useCallback(async (): Promise<boolean> => {
    if (!api) {
      return false;
    }

    try {
      // Host switches to agent before the turn; exit chip mode locally so applySnapshot
      // turn-in-flight / chip-preserve guards do not keep plan across the busy window.
      agentModeChipDismissedRef.current = true;
      setAgentModeChipDismissed(true);
      const prevSettings = settingsRef.current;
      const agentSettings = { ...prevSettings, agentMode: "agent" as DesktopAgentMode };
      settingsRef.current = agentSettings;
      setSettings(agentSettings);
      setBusyAction("send");
      const next = await api.submitStartImplementing();
      applySnapshot(next);
      resetComposerAfterSend("agent");
      setRuntimeError("");
      void refreshSessions();
      return true;
    } catch (error) {
      setRuntimeError(describeError(error));
      return false;
    } finally {
      setBusyAction("");
    }
  }, [
    agentModeChipDismissedRef,
    api,
    applySnapshot,
    refreshSessions,
    resetComposerAfterSend,
    setAgentModeChipDismissed,
    setBusyAction,
    setRuntimeError,
    setSettings,
    settingsRef,
  ]);

  const abortConversation = useCallback(
    async (request?: AbortConversationRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }

      try {
        const next = await api.abortConversation(request);
        applySnapshot(next);
        setRuntimeError("");
        const targetSessionId = request?.sessionId?.trim();
        const targetBusy = targetSessionId
          ? resolvePaneDesktopSnapshot(next, targetSessionId)?.conversation.isBusy === true
          : next.conversation.isBusy;
        if (!targetBusy) {
          void refreshSessions();
        }
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, refreshSessions, setRuntimeError],
  );

  const abortShell = useCallback(
    async (toolCallId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      const trimmed = toolCallId.trim();
      if (!trimmed) {
        return false;
      }
      try {
        const next = await api.abortShell(trimmed);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const moveToBackground = useCallback(
    async (toolCallId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      const trimmed = toolCallId.trim();
      if (!trimmed) {
        return false;
      }
      try {
        const next = await api.moveToBackground(trimmed);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const setLoopEnabled = useCallback(
    async (enabled: boolean, sessionId?: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setLoopEnabled(enabled, sessionId);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, refreshSessions, setRuntimeError],
  );

  const setSubagentViewerTarget = useCallback(
    async (parentToolCallId: string | null): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setSubagentViewerTarget(parentToolCallId);
        applySnapshot(next);
        setRuntimeError("");
        if (!parentToolCallId?.trim()) {
          return true;
        }
        const trimmed = parentToolCallId.trim();
        return (
          Boolean(next.subagentViewer) ||
          isSubagentToolCallPending(next.conversation.messages, trimmed)
        );
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, setRuntimeError],
  );

  const setApprovalLevel = useCallback(
    async (approvalLevel: ApprovalLevel, sessionId?: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      try {
        const next = await api.setApprovalLevel(approvalLevel, sessionId);
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, applySnapshot, refreshSessions, setRuntimeError],
  );

  const continueAssistantCompletion = useCallback(
    async (messageId: number): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("continue");
      try {
        const next = await api.continueAssistantCompletion(messageId);
        applySnapshot(next);
        setRuntimeError("");
        if (!next.conversation.isBusy) {
          void refreshSessions();
        }
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions, setBusyAction, setRuntimeError],
  );

  const reorderQueuedUserTurn = useCallback(
    async (queueId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("send");
      try {
        const next = await api.reorderQueuedUserTurn({ queueId });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const sendQueuedUserTurnNow = useCallback(
    async (queueId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("send");
      try {
        const next = await api.sendQueuedUserTurnNow({ queueId });
        applySnapshot(next);
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, refreshSessions, setBusyAction, setRuntimeError],
  );

  const removeQueuedUserTurn = useCallback(
    async (queueId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("send");
      try {
        const next = await api.removeQueuedUserTurn({ queueId });
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const rewindAndSubmitMessage = useCallback(
    async (request: RewindAndSubmitMessageRequest): Promise<boolean> => {
      if (!api || pendingSessionNavigationRef.current) {
        return false;
      }
      const navGeneration = sessionNavigationGenerationRef.current;
      setBusyAction("rewind");
      try {
        const next = await api.rewindAndSubmitMessage(request);
        if (navGeneration !== sessionNavigationGenerationRef.current) {
          return false;
        }
        if (isRemoteWebHostClient(api.kind)) {
          syncWebViewingSessionId(next.activeSession?.sessionId);
        }
        applySnapshot(next, { navGeneration });
        resetComposerAfterSend(settingsRef.current.agentMode);
        setQuestionError("");
        setRuntimeError("");
        void refreshSessions();
        return true;
      } catch (error) {
        if (navGeneration === sessionNavigationGenerationRef.current) {
          setRuntimeError(describeError(error));
        }
        return false;
      } finally {
        if (
          navGeneration === sessionNavigationGenerationRef.current &&
          busyActionRef.current === "rewind"
        ) {
          setBusyAction("");
        }
      }
    },
    [
      api,
      applySnapshot,
      pendingSessionNavigationRef,
      refreshSessions,
      resetComposerAfterSend,
      sessionNavigationGenerationRef,
      setBusyAction,
      setQuestionError,
      setRuntimeError,
      settingsRef,
      syncWebViewingSessionId,
    ],
  );

  const forkSession = useCallback(
    async (request: ForkSessionRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }
      const navGeneration = advanceSessionNavigationGeneration();
      setBusyAction("fork");
      const run = (async () => {
        try {
          stashSessionUi(snapshotRef.current);
          const next = await api.forkSession(request);
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            return false;
          }
          if (isRemoteWebHostClient(api.kind)) {
            syncWebViewingSessionId(next.activeSession?.sessionId);
          }
          applySnapshot(next, { navGeneration });
          resetComposerAfterSend(settingsRef.current.agentMode);
          setQuestionError("");
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setRuntimeError(describeError(error));
          }
          return false;
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setBusyAction("");
          }
        }
      })();
      pendingSessionNavigationRef.current = { kind: "fork", promise: run };
      return run.finally(() => {
        if (pendingSessionNavigationRef.current?.promise === run) {
          pendingSessionNavigationRef.current = null;
        }
      });
    },
    [
      advanceSessionNavigationGeneration,
      api,
      applySnapshot,
      pendingSessionNavigationRef,
      refreshSessions,
      resetComposerAfterSend,
      sessionNavigationGenerationRef,
      setBusyAction,
      setQuestionError,
      setRuntimeError,
      settingsRef,
      snapshotRef,
      stashSessionUi,
      syncWebViewingSessionId,
    ],
  );

  const beginSideChatPaneSession = useCallback(
    async (paneId: string): Promise<BeginSideChatPaneSessionResponse> => {
      const response = await requireApi(
        api,
        "Host does not support side-chat pane sessions.",
      ).beginSideChatPaneSession({ paneId });
      setRuntimeError("");
      return response;
    },
    [api, setRuntimeError],
  );

  const forkSessionIntoSideChat = useCallback(
    async (request: ForkSessionIntoSideChatRequest): Promise<boolean> => {
      if (!api) {
        return false;
      }
      setBusyAction("side-chat");
      try {
        const next = await api.forkSessionIntoSideChat(request);
        applySnapshot(next);
        setRuntimeError("");
        return true;
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setBusyAction, setRuntimeError],
  );

  const submitApproval = useCallback(
    async (decision: DesktopApprovalDecision, sessionId?: string, requestId?: string) => {
      if (!api) {
        return;
      }
      if (decision.kind === "guidance" && !decision.userMessage.trim()) {
        setRuntimeError(i18n.t("error.enterGuidance"));
        return;
      }
      setBusyAction("approve");
      try {
        const next = await api.replyPendingApproval({
          decision,
          ...(requestId ? { requestId } : {}),
          ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}),
        });
        applySnapshot(next);
        setApprovalGuidance("");
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, setApprovalGuidance, setBusyAction, setRuntimeError],
  );

  const submitQuestions = useCallback(
    async (
      sessionId?: string,
      questionsSource?: typeof pendingQuestions,
      draftsSource?: Record<string, QuestionDraft>,
    ) => {
      const effectiveQuestions = questionsSource ?? pendingQuestions;
      if (!api || !effectiveQuestions) {
        return;
      }
      const built = buildAskQuestionsResult(
        effectiveQuestions.request,
        draftsSource ?? questionDrafts,
      );
      if (!built.result) {
        setQuestionError(built.error ?? i18n.t("error.completeQuestionnaire"));
        return;
      }
      setBusyAction("questions");
      try {
        const next = await api.replyPendingQuestions({
          result: built.result,
          ...(effectiveQuestions.requestId ? { requestId: effectiveQuestions.requestId } : {}),
          ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}),
        });
        applySnapshot(next);
        setQuestionError("");
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [
      api,
      applySnapshot,
      pendingQuestions,
      questionDrafts,
      setBusyAction,
      setQuestionError,
      setRuntimeError,
    ],
  );

  const skipQuestions = useCallback(
    async (sessionId?: string, questionsSource?: typeof pendingQuestions) => {
      const effectiveQuestions = questionsSource ?? pendingQuestions;
      if (!api || !effectiveQuestions) {
        return;
      }
      setBusyAction("questions");
      try {
        const next = await api.replyPendingQuestions({
          result: { status: "skipped" },
          ...(effectiveQuestions.requestId ? { requestId: effectiveQuestions.requestId } : {}),
          ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}),
        });
        applySnapshot(next);
        setQuestionError("");
        setRuntimeError("");
      } catch (error) {
        setRuntimeError(describeError(error));
      } finally {
        setBusyAction("");
      }
    },
    [api, applySnapshot, pendingQuestions, setBusyAction, setQuestionError, setRuntimeError],
  );

  const openSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (!api) {
        return false;
      }
      acknowledgeSessionAttention(sessionId);
      const navGeneration = advanceSessionNavigationGeneration();
      setBusyAction("session");
      const run = (async () => {
        try {
          stashSessionUi(snapshotRef.current);
          const next = await api.openSession(sessionId);
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            return false;
          }
          if (isRemoteWebHostClient(api.kind)) {
            syncWebViewingSessionId(next.activeSession?.sessionId ?? sessionId);
          }
          applySnapshot(next, { navGeneration });
          restoreSessionUi(next);
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          setRuntimeError(describeError(error));
          return false;
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setBusyAction("");
          }
        }
      })();
      pendingSessionNavigationRef.current = { kind: "open", promise: run };
      return run.finally(() => {
        if (pendingSessionNavigationRef.current?.promise === run) {
          pendingSessionNavigationRef.current = null;
        }
      });
    },
    [
      acknowledgeSessionAttention,
      advanceSessionNavigationGeneration,
      api,
      applySnapshot,
      pendingSessionNavigationRef,
      refreshSessions,
      restoreSessionUi,
      sessionNavigationGenerationRef,
      setBusyAction,
      setRuntimeError,
      snapshotRef,
      stashSessionUi,
      syncWebViewingSessionId,
    ],
  );

  const beginSplitPaneSession = useCallback(
    async (
      paneId: string,
      options?: { deferSnapshot?: boolean },
    ): Promise<BeginSplitPaneSessionResponse> => {
      const response = await requireApi(
        api,
        "Host does not support split pane sessions.",
      ).beginSplitPaneSession({
        paneId,
        deferSnapshot: options?.deferSnapshot,
      });
      if (response.snapshot) {
        applySnapshot(response.snapshot);
      }
      setRuntimeError("");
      void refreshSessions();
      return response;
    },
    [api, applySnapshot, refreshSessions, setRuntimeError],
  );

  const setVisiblePaneSessions = useCallback(
    async (sessionIds: string[]) => {
      if (!api) {
        return;
      }
      while (pendingSessionNavigationRef.current) {
        await pendingSessionNavigationRef.current.promise;
      }
      const navGeneration = sessionNavigationGenerationRef.current;
      const next = await api.setVisiblePaneSessions({ sessionIds });
      applySnapshot(next, { navGeneration });
    },
    [api, applySnapshot, pendingSessionNavigationRef, sessionNavigationGenerationRef],
  );

  const syncSplitPaneSessions = useCallback(
    async (sessionIds: string[], focusSessionId?: string) => {
      if (!api) {
        return;
      }
      const next = await api.syncSplitPaneSessions({ sessionIds, focusSessionId });
      applySnapshot(next);
    },
    [api, applySnapshot],
  );

  const focusPaneSession = useCallback(
    async (sessionId: string) => {
      if (!api) {
        return;
      }
      acknowledgeSessionAttention(sessionId);
      const next = await api.focusPaneSession({ sessionId });
      applySnapshot(next);
    },
    [acknowledgeSessionAttention, api, applySnapshot],
  );

  const closeSplitPaneSession = useCallback(
    async (sessionId: string) => {
      if (!api) {
        return;
      }
      const next = await api.closeSplitPaneSession({ sessionId });
      applySnapshot(next);
      void refreshSessions();
    },
    [api, applySnapshot, refreshSessions],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      if (!api) {
        return;
      }
      acknowledgeSessionAttention(sessionId);
      const navGeneration = advanceSessionNavigationGeneration();
      setBusyAction("session-mutation");
      const run = (async () => {
        try {
          const next = await api.deleteSession(sessionId);
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            return;
          }
          const currentViewing = webViewingSessionIdRef.current.trim();
          const deletedViewingSession = !currentViewing || currentViewing === sessionId.trim();
          if (isRemoteWebHostClient(api.kind) && deletedViewingSession) {
            syncWebViewingSessionId(next.activeSession?.sessionId, { allowClear: true });
          }
          applySnapshot(next, { navGeneration });
          if (!isRemoteWebHostClient(api.kind) || deletedViewingSession) {
            restoreSessionUi(next);
          }
          setRuntimeError("");
          void refreshSessions();
        } catch (error) {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setRuntimeError(describeError(error));
          }
          throw error;
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setBusyAction("");
          }
        }
      })();
      const navPromise = run.then(
        () => true,
        () => false,
      );
      pendingSessionNavigationRef.current = { kind: "delete", promise: navPromise };
      try {
        await run;
      } finally {
        if (pendingSessionNavigationRef.current?.promise === navPromise) {
          pendingSessionNavigationRef.current = null;
        }
      }
    },
    [
      acknowledgeSessionAttention,
      advanceSessionNavigationGeneration,
      api,
      applySnapshot,
      pendingSessionNavigationRef,
      refreshSessions,
      restoreSessionUi,
      sessionNavigationGenerationRef,
      setBusyAction,
      setRuntimeError,
      syncWebViewingSessionId,
      webViewingSessionIdRef,
    ],
  );

  const renameSession = useCallback(
    async (sessionId: string, displayName: string) => {
      if (!api) {
        return;
      }
      while (pendingSessionNavigationRef.current) {
        await pendingSessionNavigationRef.current.promise;
      }
      const navGeneration = sessionNavigationGenerationRef.current;
      setBusyAction("session-mutation");
      try {
        const next = await api.renameSession(sessionId, displayName);
        if (navGeneration === sessionNavigationGenerationRef.current) {
          applySnapshot(next, { navGeneration });
          setRuntimeError("");
        }
        void refreshSessions();
      } catch (error) {
        if (navGeneration === sessionNavigationGenerationRef.current) {
          setRuntimeError(describeError(error));
        }
        throw error;
      } finally {
        if (
          navGeneration === sessionNavigationGenerationRef.current &&
          busyActionRef.current === "session-mutation"
        ) {
          setBusyAction("");
        }
      }
    },
    [
      api,
      applySnapshot,
      busyActionRef,
      pendingSessionNavigationRef,
      refreshSessions,
      sessionNavigationGenerationRef,
      setBusyAction,
      setRuntimeError,
    ],
  );

  const setSessionPinned = useCallback(
    async (sessionId: string, pinned: boolean) => {
      if (!api) {
        return;
      }
      while (pendingSessionNavigationRef.current) {
        await pendingSessionNavigationRef.current.promise;
      }
      const navGeneration = sessionNavigationGenerationRef.current;
      setBusyAction("session-mutation");
      try {
        const next = await api.setSessionPinned(sessionId, pinned);
        if (navGeneration === sessionNavigationGenerationRef.current) {
          applySnapshot(next, { navGeneration });
          setRuntimeError("");
        }
        void refreshSessions();
      } catch (error) {
        if (navGeneration === sessionNavigationGenerationRef.current) {
          setRuntimeError(describeError(error));
        }
        throw error;
      } finally {
        if (
          navGeneration === sessionNavigationGenerationRef.current &&
          busyActionRef.current === "session-mutation"
        ) {
          setBusyAction("");
        }
      }
    },
    [
      api,
      applySnapshot,
      busyActionRef,
      pendingSessionNavigationRef,
      refreshSessions,
      sessionNavigationGenerationRef,
      setBusyAction,
      setRuntimeError,
    ],
  );

  const resetSession = useCallback(
    async (options?: { composerSeed?: string }): Promise<boolean> => {
      if (!api) {
        return false;
      }

      const navGeneration = advanceSessionNavigationGeneration();
      beginNavigationDoodle(navGeneration);
      setBusyAction("reset");
      const run = (async () => {
        try {
          stashSessionUi(snapshotRef.current);
          const next = await api.resetSession();
          if (navGeneration !== sessionNavigationGenerationRef.current) {
            finishNavigationDoodle(navGeneration);
            return false;
          }
          if (isRemoteWebHostClient(api.kind)) {
            syncWebViewingSessionId(next.activeSession?.sessionId);
          }
          applySnapshot(next, { navGeneration });
          restoreSessionUi(next);
          commitDoodleNavigation(navGeneration, next.activeSession?.sessionId ?? "");
          setNavigationDoodleVariant(null);
          if (options?.composerSeed !== undefined) {
            applyComposerSeed(options.composerSeed, next);
          }
          setRuntimeError("");
          void refreshSessions();
          return true;
        } catch (error) {
          finishNavigationDoodle(navGeneration);
          setRuntimeError(describeError(error));
          return false;
        } finally {
          if (navGeneration === sessionNavigationGenerationRef.current) {
            setBusyAction("");
          }
        }
      })();
      pendingSessionNavigationRef.current = { kind: "reset", promise: run };
      return run.finally(() => {
        if (pendingSessionNavigationRef.current?.promise === run) {
          pendingSessionNavigationRef.current = null;
        }
      });
    },
    [
      advanceSessionNavigationGeneration,
      api,
      applyComposerSeed,
      applySnapshot,
      beginNavigationDoodle,
      finishNavigationDoodle,
      pendingSessionNavigationRef,
      refreshSessions,
      restoreSessionUi,
      sessionNavigationGenerationRef,
      setBusyAction,
      setRuntimeError,
      snapshotRef,
      stashSessionUi,
      syncWebViewingSessionId,
    ],
  );

  return {
    layoutNavigationPending,
    setLayoutNavigationPending,
    navigationDoodleVariant,
    sendMessage,
    submitStartImplementing,
    abortConversation,
    abortShell,
    moveToBackground,
    setLoopEnabled,
    setSubagentViewerTarget,
    setApprovalLevel,
    continueAssistantCompletion,
    reorderQueuedUserTurn,
    sendQueuedUserTurnNow,
    removeQueuedUserTurn,
    rewindAndSubmitMessage,
    forkSession,
    beginSideChatPaneSession,
    forkSessionIntoSideChat,
    submitApproval,
    submitQuestions,
    skipQuestions,
    openSession,
    beginSplitPaneSession,
    setVisiblePaneSessions,
    syncSplitPaneSessions,
    focusPaneSession,
    closeSplitPaneSession,
    deleteSession,
    renameSession,
    setSessionPinned,
    resetSession,
  };
}
