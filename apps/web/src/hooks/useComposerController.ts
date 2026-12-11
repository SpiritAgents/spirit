import { useCallback, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import {
  currentAgentModeSegment,
  isAgentModeChipKind,
  type ComposerRichInputHandle,
  type DesktopAgentMode,
} from "@spiritagent/ui/composer";
import type { DesktopRuntime, QuestionDraft } from "@/hooks/useDesktopRuntime";
import { resolveComposerDirectMediaTool } from "@/lib/composer-direct-media";
import { resolvePaneCanSend, resolvePaneComposerBusy } from "@/lib/pane-conversation-controls";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { useComposerAttachments } from "./composer/use-composer-attachments";
import { useComposerDraftState } from "./composer/use-composer-draft-state";
import { useComposerSend } from "./composer/use-composer-send";
import { useComposerSuggestions } from "./composer/use-composer-suggestions";

export type UseComposerControllerOptions = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  t: TFunction;
  isEmptySession: boolean;
  activeSessionReadOnly: boolean;
  compactionDemoActive: boolean;
  longConversationListDemoActive: boolean;
  approvalPreviewDemoActive: boolean;
  toolCardPreviewDemoActive: boolean;
  subagentViewActive: boolean;
  pendingApproval: DesktopSnapshot["conversation"]["pendingToolApproval"];
  pendingQuestions: DesktopRuntime["pendingQuestions"];
  conversationInterruptible: boolean;
  handleNewThread: () => void;
  setActiveSurface: (
    surface: "conversation" | "settings" | "marketplace" | "automations" | "automation-detail",
  ) => void;
  setLastNonSettingsSurface: (surface: "conversation" | "marketplace" | "automations") => void;
  /** When set, composer state is isolated per pane and sends target this session. */
  paneSessionId?: string;
  /** When false (root App controller), skip subscribing to live keystrokes in the shared draft store. */
  subscribeComposerDraft?: boolean;
  onBeginSideChat?: () => void;
};

export function useComposerController({
  runtime,
  snapshot,
  t,
  isEmptySession,
  activeSessionReadOnly,
  compactionDemoActive,
  longConversationListDemoActive,
  approvalPreviewDemoActive,
  toolCardPreviewDemoActive,
  subagentViewActive,
  pendingApproval,
  pendingQuestions,
  conversationInterruptible,
  handleNewThread,
  setActiveSurface,
  setLastNonSettingsSurface,
  paneSessionId,
  subscribeComposerDraft = true,
  onBeginSideChat,
}: UseComposerControllerOptions) {
  const composerRichInputRef = useRef<ComposerRichInputHandle | null>(null);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [actionPickerOpen, setActionPickerOpen] = useState(false);

  const ensureConversationSurface = useCallback(() => {
    setLastNonSettingsSurface("conversation");
    setActiveSurface("conversation");
  }, [setActiveSurface, setLastNonSettingsSurface]);

  const draft = useComposerDraftState({
    runtime,
    snapshot,
    pendingQuestions,
    paneSessionId,
    subscribeComposerDraft,
  });

  const suggestions = useComposerSuggestions({
    runtime,
    snapshot,
    t,
    activeSessionReadOnly,
    paneSessionId,
    composerSegments: draft.composerSegments,
    composerText: draft.composerText,
    setComposerSegments: draft.setComposerSegments,
    setComposerText: draft.setComposerText,
    getLiveComposerSegments: draft.getLiveComposerSegments,
    composerRichInputRef,
    resetComposerAfterSend: draft.resetComposerAfterSend,
    ensureConversationSurface,
    handleNewThread,
    onBeginSideChat,
  });

  const attachments = useComposerAttachments({
    runtime,
    snapshot,
    activeSessionReadOnly,
    composerRichInputRef,
    setComposerLocalFileAttachments: draft.setComposerLocalFileAttachments,
    ensureConversationSurface,
  });

  const send = useComposerSend({
    runtime,
    snapshot,
    isEmptySession,
    isPaneIsolated: draft.isPaneIsolated,
    paneSessionId,
    pendingApproval,
    composerLocalFileAttachments: draft.composerLocalFileAttachments,
    getLiveComposerSegments: draft.getLiveComposerSegments,
    resetComposerAfterSend: draft.resetComposerAfterSend,
    applyForkSlash: suggestions.applyForkSlash,
    handleComposerSuggestionKeyDown: suggestions.handleComposerSuggestionKeyDown,
  });

  const composerConfig = snapshot?.config;
  const composerDirectMediaMode = useMemo(() => {
    if (!composerConfig) {
      return null;
    }
    return resolveComposerDirectMediaTool(composerConfig.activeModel, composerConfig);
  }, [composerConfig]);

  const composerPlaceholder = activeSessionReadOnly
    ? t("app.readOnlySession")
    : composerDirectMediaMode === "generate_image"
      ? t("composer.placeholderGenerateImage")
      : composerDirectMediaMode === "generate_video"
        ? t("composer.placeholderGenerateVideo")
        : isEmptySession
          ? t("composer.placeholderEmptySession")
          : t("composer.placeholderContinueSession");

  const composerAgentModeChipPlaceholder = useMemo(() => {
    const mode = isAgentModeChipKind(runtime.settings.agentMode)
      ? runtime.settings.agentMode
      : currentAgentModeSegment(draft.composerSegments);
    if (mode === undefined || !isAgentModeChipKind(mode)) {
      return undefined;
    }
    if (mode === "plan") {
      return t("composer.placeholderWithPlanChip");
    }
    if (mode === "ask") {
      return t("composer.placeholderWithAskChip");
    }
    return t("composer.placeholderWithDebugChip");
  }, [draft.composerSegments, runtime.settings.agentMode, t]);

  const messageRewindComposerEnabled =
    !compactionDemoActive &&
    !longConversationListDemoActive &&
    !approvalPreviewDemoActive &&
    !toolCardPreviewDemoActive &&
    !subagentViewActive &&
    !activeSessionReadOnly &&
    !pendingApproval &&
    !pendingQuestions &&
    runtime.busyAction !== "rewind" &&
    runtime.busyAction !== "session";

  const paneSendBusy =
    draft.isPaneIsolated &&
    Boolean(paneSessionId) &&
    runtime.paneSendBusySessionId === paneSessionId;
  const composerCanSend =
    !compactionDemoActive &&
    !longConversationListDemoActive &&
    !approvalPreviewDemoActive &&
    !toolCardPreviewDemoActive &&
    !subagentViewActive &&
    draft.composerHasPayload &&
    !activeSessionReadOnly &&
    runtime.busyAction !== "session" &&
    !pendingApproval &&
    !pendingQuestions &&
    snapshot?.config.activeApiKeyConfigured === true &&
    (draft.isPaneIsolated
      ? resolvePaneCanSend(snapshot) || conversationInterruptible
      : runtime.summary.canSend || conversationInterruptible) &&
    !(draft.isPaneIsolated
      ? paneSendBusy && !conversationInterruptible
      : runtime.busyAction === "send" && !conversationInterruptible);

  const commitBusy = runtime.busyAction === "git";
  const composerBusy = draft.isPaneIsolated
    ? resolvePaneComposerBusy(snapshot, paneSendBusy)
    : runtime.busyAction === "send";
  const gitChipBusy = draft.isPaneIsolated
    ? resolvePaneComposerBusy(snapshot, paneSendBusy)
    : runtime.busyAction === "send" || snapshot?.conversation.isBusy === true;

  const handleComposerAgentModeChange = useCallback(
    (agentMode: DesktopAgentMode) => {
      void runtime.saveSettingsPatch({ agentMode });
      if (agentMode === "plan" || agentMode === "ask" || agentMode === "debug") {
        runtime.setAgentModeChipDismissed(false);
      }
      if (agentMode === "plan") {
        composerRichInputRef.current?.insertPlanChip({ clearText: false });
      } else if (agentMode === "ask") {
        composerRichInputRef.current?.insertAskChip({ clearText: false });
      } else if (agentMode === "debug") {
        composerRichInputRef.current?.insertDebugChip({ clearText: false });
      } else {
        composerRichInputRef.current?.removeAgentModeChip();
      }
    },
    [runtime],
  );

  const focusComposer = useCallback(() => {
    composerRichInputRef.current?.focus();
  }, []);

  return {
    composerSegments: draft.composerSegments,
    setComposerSegments: draft.setComposerSegments,
    composerText: draft.composerText,
    setComposerText: draft.setComposerText,
    composerLocalFileAttachments: draft.composerLocalFileAttachments,
    setComposerLocalFileAttachments: draft.setComposerLocalFileAttachments,
    composerBrowserElementAttachments: draft.composerBrowserElementAttachments,
    setComposerBrowserElementAttachments: draft.setComposerBrowserElementAttachments,
    composerCursorCodeUnits: suggestions.composerCursorCodeUnits,
    setComposerCursorCodeUnits: suggestions.setComposerCursorCodeUnits,
    slashSelectedIndex: suggestions.slashSelectedIndex,
    setSlashSelectedIndex: suggestions.setSlashSelectedIndex,
    fileReferenceSuggestions: suggestions.fileReferenceSuggestions,
    fileReferenceSelectedIndex: suggestions.fileReferenceSelectedIndex,
    setFileReferenceSelectedIndex: suggestions.setFileReferenceSelectedIndex,
    fileReferenceMenuView: suggestions.fileReferenceMenuView,
    atReferenceMenuItems: suggestions.atReferenceMenuItems,
    activeFileReferenceQuery: suggestions.activeFileReferenceQuery,
    filePickerOpen,
    setFilePickerOpen,
    actionPickerOpen,
    setActionPickerOpen,
    branchCheckoutDialogOpen: send.branchCheckoutDialogOpen,
    branchCheckoutBlockedByChanges: send.branchCheckoutBlockedByChanges,
    handleBranchCheckoutDialogOpenChange: send.handleBranchCheckoutDialogOpenChange,
    cancelBranchCheckoutDialog: send.cancelBranchCheckoutDialog,
    composerRichInputRef,
    handleComposerAgentModeChange,
    slashQuery: suggestions.slashQuery,
    slashSuggestions: suggestions.slashSuggestions,
    applySlashSuggestionItem: suggestions.applySlashSuggestionItem,
    prefillSkillChip: suggestions.prefillSkillChip,
    runActionPaletteItem: suggestions.runActionPaletteItem,
    isActionPaletteItemDisabled: suggestions.isActionPaletteItemDisabled,
    filterActionPaletteItem: suggestions.filterActionPaletteItem,
    applyFileReferenceSuggestion: suggestions.applyFileReferenceSuggestion,
    applySessionReferenceSuggestion: suggestions.applySessionReferenceSuggestion,
    openAtReferenceSessions: suggestions.openAtReferenceSessions,
    backAtReferenceMenu: suggestions.backAtReferenceMenu,
    insertComposerText: suggestions.insertComposerText,
    insertMentionTrigger: suggestions.insertMentionTrigger,
    insertCommandTriggerFromPalette: suggestions.insertCommandTriggerFromPalette,
    removeLocalFileAttachment: attachments.removeLocalFileAttachment,
    handleBrowserElementPicked: attachments.handleBrowserElementPicked,
    handlePrDiffAddToThread: attachments.handlePrDiffAddToThread,
    handleGitCommitAddToThread: attachments.handleGitCommitAddToThread,
    handleTerminalAddToThread: attachments.handleTerminalAddToThread,
    handleFileSnippetAddToThread: attachments.handleFileSnippetAddToThread,
    handleMessageQuoteAddToThread: attachments.handleMessageQuoteAddToThread,
    handleWorkspaceFileAddToThread: attachments.handleWorkspaceFileAddToThread,
    pickLocalFileFromPalette: attachments.pickLocalFileFromPalette,
    handleComposerPaste: attachments.handleComposerPaste,
    handleComposerDragOver: attachments.handleComposerDragOver,
    handleComposerDrop: attachments.handleComposerDrop,
    submitComposerMessage: send.submitComposerMessage,
    confirmBranchCheckoutAndSend: send.confirmBranchCheckoutAndSend,
    discardBranchChangesAndCheckoutSend: send.discardBranchChangesAndCheckoutSend,
    handleComposerSuggestionKeyDown: suggestions.handleComposerSuggestionKeyDown,
    handleComposerKeyDown: send.handleComposerKeyDown,
    handlePaneKeyDown: send.handlePaneKeyDown,
    workspaceFileIndex: suggestions.workspaceFileIndex,
    recentFilePool: suggestions.recentFilePool,
    composerPlaceholder,
    composerAgentModeChipPlaceholder,
    composerCanSend,
    composerHasPayload: draft.composerHasPayload,
    composerBusy,
    messageRewindComposerEnabled,
    commitBusy,
    gitChipBusy,
    focusComposer,
    dismissFileReferenceSuggestions: suggestions.dismissFileReferenceSuggestions,
    dismissSlashSuggestions: suggestions.dismissSlashSuggestions,
    paneQuestionControls:
      draft.isPaneIsolated && pendingQuestions
        ? {
            questionDrafts: draft.paneQuestionDrafts,
            onUpdateQuestionDraft: (
              questionId: string,
              updater: (draft: QuestionDraft) => QuestionDraft,
            ) => {
              draft.setPaneQuestionDrafts((current) => ({
                ...current,
                [questionId]: updater(
                  current[questionId] ?? { selectedOptionIds: [], customText: "" },
                ),
              }));
            },
            onSubmitQuestions: () => {
              void runtime.submitQuestions(
                paneSessionId,
                pendingQuestions,
                draft.paneQuestionDrafts,
              );
            },
            onSkipQuestions: () => {
              void runtime.skipQuestions(paneSessionId, pendingQuestions);
            },
          }
        : null,
  };
}
