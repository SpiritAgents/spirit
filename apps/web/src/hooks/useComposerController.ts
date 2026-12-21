import { useCallback, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";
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
  onEnsureConversationSurface?: () => void;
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
  onEnsureConversationSurface,
  paneSessionId,
  subscribeComposerDraft = true,
  onBeginSideChat,
}: UseComposerControllerOptions) {
  const composerRichInputRef = useRef<ComposerRichInputHandle | null>(null);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [actionPickerOpen, setActionPickerOpen] = useState(false);

  const ensureConversationSurface = useCallback(() => {
    onEnsureConversationSurface?.();
  }, [onEnsureConversationSurface]);

  const draft = useComposerDraftState({
    runtime,
    pendingQuestions,
    paneSessionId,
    subscribeComposerDraft,
  });

  const suggestions = useComposerSuggestions({
    runtime,
    snapshot,
    activeSessionReadOnly,
    isPaneIsolated: draft.isPaneIsolated,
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

  const focusComposer = useCallback(() => {
    const richInput = composerRichInputRef.current;
    if (!richInput) {
      return false;
    }
    richInput.focus();
    return true;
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
    suggestionMenu: suggestions.suggestionMenu,
    setSlashSelectedIndex: suggestions.setSlashSelectedIndex,
    filePickerOpen,
    setFilePickerOpen,
    actionPickerOpen,
    setActionPickerOpen,
    branchCheckoutDialogOpen: send.branchCheckoutDialogOpen,
    branchCheckoutBlockedByChanges: send.branchCheckoutBlockedByChanges,
    handleBranchCheckoutDialogOpenChange: send.handleBranchCheckoutDialogOpenChange,
    composerRichInputRef,
    prefillSkillChip: suggestions.prefillSkillChip,
    runActionPaletteItem: suggestions.runActionPaletteItem,
    isActionPaletteItemDisabled: suggestions.isActionPaletteItemDisabled,
    filterActionPaletteItem: suggestions.filterActionPaletteItem,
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
    handleComposerKeyDown: send.handleComposerKeyDown,
    handlePaneKeyDown: send.handlePaneKeyDown,
    workspaceFileIndex: suggestions.workspaceFileIndex,
    recentFilePool: suggestions.recentFilePool,
    composerPlaceholder,
    composerCanSend,
    composerHasPayload: draft.composerHasPayload,
    composerBusy,
    messageRewindComposerEnabled,
    commitBusy,
    gitChipBusy,
    focusComposer,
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
