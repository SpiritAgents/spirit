import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";

import { ApprovalLevelMenu } from "@/components/approval-level-menu";
import { BranchSelectMenu } from "@/components/branch-select-menu";
import { ComposerSurface } from "@/components/composer/composer-surface";
import { Doodle } from "@spiritagent/ui/composer";
import { modelRefsEqual } from "@spiritagent/ui/model-picker";
import { ComposerChangesCard } from "@/components/composer-changes-card";
import { ComposerContextUsageRing } from "@/components/composer-context-usage-ring";
import { ComposerScrollToBottomButton } from "@/components/composer-scroll-to-bottom-button";
import { ComposerSuggestionDropdown } from "@/components/composer-suggestion-dropdown";
import { ComposerTodoCard } from "@/components/composer-todo-card";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";
import { EmptyStateWorkspaceSelector } from "@/components/empty-state-workspace-selector";
import { PendingApprovalCard } from "@/components/pending-approval-card";
import { PendingQuestionsCard } from "@/components/pending-questions-card";
import { SkillSlashMenu } from "@/components/skill-slash-menu";
import { WorkLocationMenu } from "@/components/work-location-menu";
import { WorkspaceFileReferenceMenu } from "@/components/workspace-file-reference-menu";
import type { DesktopAgentMode } from "@spiritagent/ui/composer";
import type { BrowserElementAttachment } from "@spiritagent/ui/composer";
import {
  CONVERSATION_GUTTER_NEG_X,
  CONVERSATION_GUTTER_X,
  CONVERSATION_MAX_W,
  CONVERSATION_MESSAGE_LIST_MAX_W,
} from "@/lib/conversation-layout-constants";
import { desktopTranslucencyTintInnerClass } from "@/lib/desktop-translucency-surface";
import {
  buildConversationScrollOccludeMaskStyle,
  conversationScrollOccludeShapeFromRects,
  readElementTopBorderRadius,
  readElementUniformBorderRadius,
  type ConversationScrollOccludeShape,
} from "@/lib/conversation-scroll-occlude-mask";
import type { ActiveWorkspaceFileReferenceQuery, RichSegment } from "@spiritagent/ui/composer";
import type { ActiveSkillSlashQuery, SkillSlashSuggestion } from "@spiritagent/ui/composer";
import { sameWorkspacePath } from "@/lib/workspace-display-label";
import { shouldShowComposerChangesCard } from "@/lib/composer-changes-card-visibility";
import type { ComposerLocalFileAttachmentView } from "@spiritagent/ui/composer";
import { cn } from "@/lib/utils";
import { useFocusedPaneComposerFloatingActive } from "@/contexts/focused-pane-composer-context";
import { useComposerSuggestionAnchor } from "@/hooks/use-composer-suggestion-anchor";
import type { DesktopSnapshot } from "@/types";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;

export type ComposerDockProps = {
  isEmptySession: boolean;
  doodleText: string;
  showWorkspaceBindingControls: boolean;
  paneSessionId?: string;
  useIsolatedPaneWorkspace?: boolean;
  composerSegments: readonly RichSegment[];
  onComposerSegmentsChange: (segments: RichSegment[]) => void;
  composerLocalFileAttachments: ComposerLocalFileAttachmentView[];
  onComposerLocalFileAttachmentsChange: (attachments: ComposerLocalFileAttachmentView[]) => void;
  snapshot: DesktopSnapshot | null;
  runtime: DesktopRuntime;
  commitBusy: boolean;
  activeSessionReadOnly: boolean;
  rewindWarnings: NonNullable<DesktopSnapshot["conversation"]["rewindWarnings"]>;
  showPendingApprovalInComposer: boolean;
  pendingApproval: DesktopSnapshot["conversation"]["pendingToolApproval"];
  showPendingQuestionsInComposer: boolean;
  pendingQuestions: DesktopSnapshot["conversation"]["pendingQuestions"];
  questionDrafts?: Record<string, import("@/hooks/useDesktopRuntime").QuestionDraft>;
  onUpdateQuestionDraft?: (
    questionId: string,
    updater: (
      draft: import("@/hooks/useDesktopRuntime").QuestionDraft,
    ) => import("@/hooks/useDesktopRuntime").QuestionDraft,
  ) => void;
  onSubmitQuestions?: () => void;
  onSkipQuestions?: () => void;
  fileReferenceSelectedIndex: number;
  onFileReferenceSelectedIndexChange: (index: number) => void;
  fileReferenceMenuView: import("@/lib/composer-at-reference-demo").AtReferenceMenuView;
  atReferenceMenuItems: import("@/lib/composer-at-reference-demo").AtReferenceMenuItem[];
  onApplyFileReferenceSuggestion: (path: string, options?: { isPlan?: boolean }) => void;
  onApplySessionReferenceSuggestion: (session: {
    path: string;
    title: string;
    sessionId?: string;
  }) => void;
  onOpenAtReferenceSessions: () => void;
  onBackAtReferenceMenu: () => void;
  onDismissFileReferenceSuggestions: () => void;
  activeFileReferenceQuery: ActiveWorkspaceFileReferenceQuery | undefined;
  slashQuery: ActiveSkillSlashQuery | undefined;
  slashSuggestions: SkillSlashSuggestion[];
  slashSelectedIndex: number;
  onSlashSelectedIndexChange: (index: number) => void;
  onApplySlashSuggestionItem: (suggestion: SkillSlashSuggestion) => void;
  onDismissSlashSuggestions: () => void;
  composerCursorCodeUnits: number;
  composerPlaceholder: string;
  composerAgentModeChipPlaceholder?: string;
  composerCanSend: boolean;
  composerHasPayload: boolean;
  composerBusy: boolean;
  conversationInterruptible: boolean;
  continueBusy: boolean;
  composerBrowserElementAttachments: BrowserElementAttachment[];
  onComposerBrowserElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  onSubmitComposerMessage: () => void;
  onComposerAgentModeChange: (mode: DesktopAgentMode) => void;
  composerRichInputRef: RefObject<ComposerRichInputHandle | null>;
  onComposerKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onComposerCursorCodeUnitsChange: (selectionStart: number) => void;
  onInsertFileReferenceTrigger: () => void;
  onPickLocalFileFromPalette: () => void;
  onInsertSkillTriggerFromPalette: () => void;
  onRemoveLocalFileAttachment: (path: string) => void;
  onComposerPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onComposerDragOver: (event: ReactDragEvent<HTMLElement>) => void;
  onComposerDrop: (event: ReactDragEvent<HTMLElement>) => void;
  useTranslucency: boolean;
  onOpenGitTab: () => void;
  /** Shows "back to bottom" when the user has scrolled up away from the bottom. */
  showScrollToBottom?: boolean;
  onScrollToBottom?: () => void;
  /** Conversation scroll viewport (used to convert the dock shape into viewport coordinates for the shape mask) */
  getScrollViewport?: () => HTMLElement | null;
  /** translucency: clips messages to the input/Changes/TODO outline; the top rounded-corner gap is not clipped */
  onScrollOccludeMaskStyleChange?: (style: CSSProperties | undefined) => void;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") {
    ref(value);
    return;
  }
  if (ref) {
    ref.current = value;
  }
}

export const ComposerDock = forwardRef<HTMLDivElement, ComposerDockProps>(function ComposerDock(
  {
    isEmptySession,
    doodleText,
    showWorkspaceBindingControls,
    paneSessionId,
    useIsolatedPaneWorkspace = false,
    composerSegments,
    onComposerSegmentsChange,
    composerLocalFileAttachments,
    onComposerLocalFileAttachmentsChange: _onComposerLocalFileAttachmentsChange,
    snapshot,
    runtime,
    commitBusy,
    activeSessionReadOnly,
    rewindWarnings,
    showPendingApprovalInComposer,
    pendingApproval,
    showPendingQuestionsInComposer,
    pendingQuestions,
    questionDrafts: questionDraftsOverride,
    onUpdateQuestionDraft,
    onSubmitQuestions,
    onSkipQuestions,
    fileReferenceSelectedIndex,
    onFileReferenceSelectedIndexChange: _onFileReferenceSelectedIndexChange,
    fileReferenceMenuView,
    atReferenceMenuItems,
    onApplyFileReferenceSuggestion,
    onApplySessionReferenceSuggestion,
    onOpenAtReferenceSessions,
    onBackAtReferenceMenu,
    onDismissFileReferenceSuggestions,
    activeFileReferenceQuery,
    slashQuery,
    slashSuggestions,
    slashSelectedIndex,
    onSlashSelectedIndexChange: _onSlashSelectedIndexChange,
    onApplySlashSuggestionItem,
    onDismissSlashSuggestions,
    composerCursorCodeUnits,
    composerPlaceholder,
    composerAgentModeChipPlaceholder,
    composerCanSend,
    composerHasPayload,
    composerBusy,
    conversationInterruptible,
    continueBusy: _continueBusy,
    composerBrowserElementAttachments,
    onComposerBrowserElementAttachmentsChange,
    onSubmitComposerMessage,
    onComposerAgentModeChange,
    composerRichInputRef,
    onComposerKeyDown,
    onComposerCursorCodeUnitsChange,
    onInsertFileReferenceTrigger,
    onPickLocalFileFromPalette,
    onInsertSkillTriggerFromPalette,
    onRemoveLocalFileAttachment,
    onComposerPaste,
    onComposerDragOver,
    onComposerDrop,
    useTranslucency,
    onOpenGitTab,
    showScrollToBottom = false,
    onScrollToBottom,
    getScrollViewport,
    onScrollOccludeMaskStyleChange,
  },
  ref,
) {
  const { t } = useTranslation();
  const floatingComposerActive = useFocusedPaneComposerFloatingActive();
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  const dockElementRef = useRef<HTMLDivElement | null>(null);
  const localRichInputRef = useRef<ComposerRichInputHandle | null>(null);
  /** Column containing Changes/Todo + the input box */
  const composerChromeRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (floatingComposerActive) {
      return;
    }
    const handle = localRichInputRef.current;
    composerRichInputRef.current = handle;
    return () => {
      if (composerRichInputRef.current === handle) {
        composerRichInputRef.current = null;
      }
    };
  }, [composerRichInputRef, floatingComposerActive]);
  const setDockRef = useCallback(
    (node: HTMLDivElement | null) => {
      dockElementRef.current = node;
      assignRef(ref, node);
    },
    [ref],
  );

  useLayoutEffect(() => {
    if (!onScrollOccludeMaskStyleChange) {
      return;
    }
    if (isEmptySession || !useTranslucency) {
      onScrollOccludeMaskStyleChange(undefined);
      return;
    }
    const dock = dockElementRef.current;
    const chrome = composerChromeRef.current;
    if (!dock || !chrome) {
      onScrollOccludeMaskStyleChange(undefined);
      return;
    }

    const syncOcclude = () => {
      const viewport = getScrollViewport?.() ?? null;
      if (!viewport) {
        onScrollOccludeMaskStyleChange(undefined);
        return;
      }
      const viewportRect = viewport.getBoundingClientRect();
      const shapes: ConversationScrollOccludeShape[] = [];

      // The approval / question cards sit outside the chrome but still overlap the scroll area;
      // under the translucency tint, messages showing through them must be clipped as well
      for (const selector of [
        '[data-spirit-surface="pending-approval-card"]',
        '[data-spirit-surface="pending-questions-card"]',
      ] as const) {
        const card = dock.querySelector<HTMLElement>(selector);
        if (!card) {
          continue;
        }
        const radius = readElementUniformBorderRadius(card);
        shapes.push(
          conversationScrollOccludeShapeFromRects(
            viewportRect,
            card.getBoundingClientRect(),
            radius,
            radius,
          ),
        );
      }

      const changes = chrome.querySelector<HTMLElement>(
        '[data-spirit-surface="composer-changes-card"]',
      );
      if (changes) {
        const radius = readElementUniformBorderRadius(changes);
        shapes.push(
          conversationScrollOccludeShapeFromRects(
            viewportRect,
            changes.getBoundingClientRect(),
            radius,
            radius,
          ),
        );
      }

      const scrollToBottom = showScrollToBottom
        ? chrome.querySelector<HTMLElement>('[data-spirit-surface="composer-scroll-to-bottom"]')
        : null;
      if (scrollToBottom) {
        const radius = readElementUniformBorderRadius(scrollToBottom);
        shapes.push(
          conversationScrollOccludeShapeFromRects(
            viewportRect,
            scrollToBottom.getBoundingClientRect(),
            radius,
            radius,
          ),
        );
      }

      const todo = chrome.querySelector<HTMLElement>('[data-spirit-surface="composer-todo-card"]');
      if (todo) {
        const topRadius = readElementTopBorderRadius(todo);
        shapes.push(
          conversationScrollOccludeShapeFromRects(
            viewportRect,
            todo.getBoundingClientRect(),
            topRadius,
            topRadius,
            { roundTopOnly: true },
          ),
        );
      }

      const surface = chrome.querySelector<HTMLElement>('[data-spirit-surface="composer-surface"]');
      let bottomSlabFromY: number | undefined;
      if (surface) {
        const surfaceRect = surface.getBoundingClientRect();
        const radius = readElementUniformBorderRadius(surface);
        shapes.push(
          conversationScrollOccludeShapeFromRects(viewportRect, surfaceRect, radius, radius),
        );
        // The bottom band starts at the "bottom corner-radius start": the gap outside the bottom
        // rounded corner + the approval bar; the top rounded-corner gap is not part of the band
        bottomSlabFromY = surfaceRect.bottom - viewportRect.top - radius;
      }

      onScrollOccludeMaskStyleChange(
        buildConversationScrollOccludeMaskStyle({
          viewportWidth: viewport.clientWidth,
          viewportHeight: viewport.clientHeight,
          shapes,
          bottomSlabFromY,
        }),
      );
    };

    syncOcclude();
    const observer = new ResizeObserver(syncOcclude);
    observer.observe(dock);
    observer.observe(chrome);
    const viewport = getScrollViewport?.() ?? null;
    if (viewport) {
      observer.observe(viewport);
    }
    window.addEventListener("resize", syncOcclude);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncOcclude);
      onScrollOccludeMaskStyleChange(undefined);
    };
  }, [
    getScrollViewport,
    isEmptySession,
    onScrollOccludeMaskStyleChange,
    showScrollToBottom,
    useTranslucency,
  ]);
  const fileReferenceAnchor = useComposerSuggestionAnchor(
    localRichInputRef,
    !floatingComposerActive && activeFileReferenceQuery ? composerCursorCodeUnits : null,
    composerRootRef,
  );
  const slashAnchor = useComposerSuggestionAnchor(
    localRichInputRef,
    !floatingComposerActive && slashQuery ? composerCursorCodeUnits : null,
    composerRootRef,
  );

  const showChangesCard = shouldShowComposerChangesCard(snapshot?.git);
  const changesLineDelta = snapshot?.git.workingTreeLineDelta;
  const hasComposerTodos = Boolean(snapshot?.conversation.todos);
  // Content cards above the composer are mutually exclusive by priority:
  // approval/questions > TODO > Changes. Hidden cards unmount entirely and
  // reappear automatically once the higher-priority card is gone.
  const showBlockingCard =
    (showPendingApprovalInComposer && pendingApproval != null) ||
    (showPendingQuestionsInComposer && pendingQuestions != null);
  const showTodoCard = hasComposerTodos && !showBlockingCard;
  const showChangesCardEffective = showChangesCard && !showBlockingCard && !showTodoCard;
  const workspaceControlsDisabled =
    useIsolatedPaneWorkspace && paneSessionId
      ? runtime.paneWorkspaceBusySessionId === paneSessionId
      : runtime.busyAction === "bootstrap" || runtime.busyAction === "session";
  const gitControlsDisabled = workspaceControlsDisabled || commitBusy;
  const approvalSessionId = useIsolatedPaneWorkspace && paneSessionId ? paneSessionId : undefined;
  const questionsSessionId = approvalSessionId;

  return (
    <div
      ref={setDockRef}
      data-spirit-surface="composer-dock"
      className={cn(
        "pointer-events-none absolute inset-x-0 z-10 bg-transparent",
        isEmptySession
          ? cn(
              // Compensate for the in-flow layout-chrome bar so Doodle + Composer center on the full pane height.
              "inset-y-0 flex items-center justify-center pb-[calc(var(--spirit-layout-chrome-height,2rem)+env(safe-area-inset-bottom,0px))]",
              CONVERSATION_GUTTER_X,
            )
          : "bottom-0 pt-2 pb-0",
      )}
    >
      <div
        className={cn(
          "pointer-events-auto mx-auto w-full",
          CONVERSATION_GUTTER_X,
          isEmptySession ? CONVERSATION_MAX_W : CONVERSATION_MESSAGE_LIST_MAX_W,
        )}
      >
        {isEmptySession ? <Doodle>{doodleText}</Doodle> : null}
        <div className="space-y-2">
          {showWorkspaceBindingControls ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-0.5">
              <EmptyStateWorkspaceSelector
                currentWorkspaceRoot={snapshot?.workspaceRoot ?? ""}
                workspaceBinding={snapshot?.workspaceBinding ?? "project"}
                availableWorkspaces={snapshot?.availableWorkspaces ?? []}
                disabled={workspaceControlsDisabled}
                onSelectWorkspace={(workspaceRoot) => {
                  if (
                    snapshot?.workspaceBinding === "project" &&
                    snapshot.workspaceRoot &&
                    sameWorkspacePath(snapshot.workspaceRoot, workspaceRoot)
                  ) {
                    return;
                  }
                  if (useIsolatedPaneWorkspace && paneSessionId) {
                    void runtime.switchPaneWorkspace(paneSessionId, workspaceRoot);
                    return;
                  }
                  void runtime.switchWorkspaceRoot(workspaceRoot);
                }}
                onSelectNoWorkspace={() => {
                  if (snapshot?.workspaceBinding === "none") {
                    return;
                  }
                  if (useIsolatedPaneWorkspace && paneSessionId) {
                    void runtime.switchPaneToNoWorkspaceBinding(paneSessionId);
                    return;
                  }
                  void runtime.switchToNoWorkspaceBinding();
                }}
                onAddWorkspace={() => {
                  void (async () => {
                    const workspaceRoot = await runtime.pickWorkspaceDirectory();
                    if (!workspaceRoot) {
                      return;
                    }
                    if (useIsolatedPaneWorkspace && paneSessionId) {
                      await runtime.switchPaneWorkspace(paneSessionId, workspaceRoot);
                      return;
                    }
                    await runtime.switchWorkspaceRoot(workspaceRoot);
                  })();
                }}
              />
              {isEmptySession ? (
                <>
                  <BranchSelectMenu
                    branches={snapshot?.git.branches ?? []}
                    selectedBranch={snapshot?.git.selectedBranch}
                    currentBranch={snapshot?.git.branch}
                    disabled={gitControlsDisabled}
                    onBranchChange={(branch) => {
                      if (useIsolatedPaneWorkspace && paneSessionId) {
                        void runtime.setPanePendingGitBranch(paneSessionId, branch);
                        return;
                      }
                      void runtime.setPendingGitBranch(branch);
                    }}
                  />
                  <WorkLocationMenu
                    workLocation={snapshot?.git.workLocation ?? "local"}
                    disabled={gitControlsDisabled || snapshot?.git.isRepository !== true}
                    onWorkLocationChange={(workLocation) => {
                      if (useIsolatedPaneWorkspace && paneSessionId) {
                        void runtime.setPaneWorkLocation(paneSessionId, workLocation);
                        return;
                      }
                      void runtime.setWorkLocation(workLocation);
                    }}
                  />
                  <ApprovalLevelMenu
                    approvalLevel={snapshot?.conversation.approvalLevel ?? "default"}
                    disabled={activeSessionReadOnly}
                    onApprovalLevelChange={(level) => {
                      void runtime.setApprovalLevel(level);
                    }}
                  />
                </>
              ) : null}
            </div>
          ) : null}

          {rewindWarnings.length > 0 ? (
            <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-xs leading-relaxed text-amber-900 dark:text-amber-100">
              <p>{t("app.rewindComplete", { count: rewindWarnings.length })}</p>
              <p className="mt-1 truncate" title={rewindWarnings[0]?.message}>
                {rewindWarnings[0]?.path}: {rewindWarnings[0]?.message}
              </p>
            </div>
          ) : null}

          {!floatingComposerActive && showPendingApprovalInComposer && pendingApproval ? (
            <PendingApprovalCard
              pendingApproval={pendingApproval}
              approvalGuidance={runtime.approvalGuidance}
              approveBusy={runtime.busyAction === "approve"}
              useTranslucency={useTranslucency}
              onApprovalGuidanceChange={runtime.setApprovalGuidance}
              onSubmitApproval={(decision) => {
                if (decision.kind === "allow") {
                  void runtime.submitApproval(
                    {
                      kind: "allow",
                      ...(decision.remember ? { remember: decision.remember } : {}),
                    },
                    approvalSessionId,
                    pendingApproval.requestId,
                  );
                  return;
                }
                if (decision.kind === "deny") {
                  void runtime.submitApproval(
                    { kind: "deny" },
                    approvalSessionId,
                    pendingApproval.requestId,
                  );
                  return;
                }
                void runtime.submitApproval(
                  {
                    kind: "guidance",
                    userMessage: decision.userMessage ?? "",
                  },
                  approvalSessionId,
                  pendingApproval.requestId,
                );
              }}
            />
          ) : null}

          {!floatingComposerActive && showPendingQuestionsInComposer && pendingQuestions ? (
            <PendingQuestionsCard
              pendingQuestions={pendingQuestions}
              questionDrafts={questionDraftsOverride ?? runtime.questionDrafts}
              questionsBusy={runtime.busyAction === "questions"}
              useTranslucency={useTranslucency}
              onUpdateDraft={onUpdateQuestionDraft ?? runtime.updateQuestionDraft}
              onSubmitQuestions={() => {
                if (onSubmitQuestions) {
                  onSubmitQuestions();
                  return;
                }
                void runtime.submitQuestions(questionsSessionId, pendingQuestions);
              }}
              onSkipQuestions={() => {
                if (onSkipQuestions) {
                  onSkipQuestions();
                  return;
                }
                void runtime.skipQuestions(questionsSessionId, pendingQuestions);
              }}
            />
          ) : null}

          <div className="relative" ref={composerRootRef}>
            <div className="relative z-10 flex flex-col" ref={composerChromeRef}>
              {/*
                Changes row: the button shares the row with Changes in document flow (row height
                is held up by Changes).
                Without Changes, the button is absolutely overlaid above the chrome and does not
                count toward the dock height → it does not participate in scroll-bed compensation
                (toggling with followingTail won't change padding, avoiding a "hitch" when sliding
                to the bottom).
              */}
              {!isEmptySession && showChangesCardEffective && changesLineDelta ? (
                <div className="relative z-20 mb-2 flex shrink-0 items-center gap-2 self-start">
                  <ComposerChangesCard
                    delta={changesLineDelta}
                    onOpenGitTab={onOpenGitTab}
                    useTranslucency={useTranslucency}
                  />
                  <ComposerScrollToBottomButton
                    visible={showScrollToBottom}
                    onClick={() => onScrollToBottom?.()}
                    useTranslucency={useTranslucency}
                  />
                </div>
              ) : null}
              {!isEmptySession && !(showChangesCardEffective && changesLineDelta) ? (
                <div
                  className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-2 flex justify-center"
                  data-spirit-layout="composer-scroll-to-bottom-overlay"
                >
                  <div className="pointer-events-auto">
                    <ComposerScrollToBottomButton
                      visible={showScrollToBottom}
                      onClick={() => onScrollToBottom?.()}
                      useTranslucency={useTranslucency}
                    />
                  </div>
                </div>
              ) : null}
              {snapshot?.conversation.todos && showTodoCard ? (
                <div className="relative z-20 mx-4 -mb-px shrink-0">
                  <ComposerTodoCard
                    todos={snapshot.conversation.todos}
                    sessionKey={snapshot.activeSession?.sessionId ?? ""}
                    useTranslucency={useTranslucency}
                  />
                </div>
              ) : null}
              <ComposerSurface
                segments={composerSegments}
                onSegmentsChange={onComposerSegmentsChange}
                onSubmit={onSubmitComposerMessage}
                browserElementAttachments={composerBrowserElementAttachments}
                onElementAttachmentsChange={onComposerBrowserElementAttachmentsChange}
                onAbort={() => {
                  void runtime.abortConversation(
                    useIsolatedPaneWorkspace && paneSessionId
                      ? { sessionId: paneSessionId }
                      : undefined,
                  );
                }}
                placeholder={composerPlaceholder}
                agentModeChipPlaceholder={composerAgentModeChipPlaceholder}
                localFileAttachments={composerLocalFileAttachments}
                models={runtime.pickerModels}
                catalogHints={runtime.pickerCatalogHints}
                providers={runtime.pickerProviders}
                providerCatalog={runtime.pickerProviderCatalog}
                activeModel={snapshot?.config.activeModel ?? runtime.settings.activeModel}
                lastInputTokens={snapshot?.conversation.lastInputTokens}
                agentMode={runtime.settings.agentMode}
                loopEnabled={snapshot?.conversation.loopEnabled === true}
                onModelSelect={(ref) => {
                  if (useIsolatedPaneWorkspace && paneSessionId) {
                    void runtime.switchPaneModel(paneSessionId, ref);
                    return;
                  }
                  runtime.setActiveModel(ref);
                }}
                onModelEffortSelect={(ref, effort) => {
                  const currentActive =
                    snapshot?.config.activeModel ?? runtime.settings.activeModel;
                  void runtime.setModelEffort(ref, effort).then((ok) => {
                    if (!ok || modelRefsEqual(currentActive, ref)) {
                      return;
                    }
                    if (useIsolatedPaneWorkspace && paneSessionId) {
                      void runtime.switchPaneModel(paneSessionId, ref);
                      return;
                    }
                    runtime.setActiveModel(ref);
                  });
                }}
                onModelModeSelect={(ref, mode) => {
                  const currentActive =
                    snapshot?.config.activeModel ?? runtime.settings.activeModel;
                  void runtime.setModelMode(ref, mode).then((ok) => {
                    if (!ok || modelRefsEqual(currentActive, ref)) {
                      return;
                    }
                    if (useIsolatedPaneWorkspace && paneSessionId) {
                      void runtime.switchPaneModel(paneSessionId, ref);
                      return;
                    }
                    runtime.setActiveModel(ref);
                  });
                }}
                onModelThinkingEnabledSelect={runtime.setModelThinkingEnabled}
                onModelServiceTierSelect={runtime.setModelServiceTier}
                onAgentModeChange={onComposerAgentModeChange}
                onLoopEnabledChange={(enabled) => {
                  void runtime.setLoopEnabled(enabled);
                }}
                richInputRef={localRichInputRef}
                disableModelPickerShortcut={floatingComposerActive}
                onKeyDown={onComposerKeyDown}
                onSelectionChange={(selectionStart) => {
                  if (selectionStart !== null) {
                    onComposerCursorCodeUnitsChange(selectionStart);
                  }
                }}
                canSend={composerCanSend}
                hasComposerPayload={composerHasPayload}
                canAbort={conversationInterruptible}
                busy={composerBusy}
                agentModeChipDismissed={runtime.agentModeChipDismissed}
                onAgentModeChipDismissChange={runtime.setAgentModeChipDismissed}
                readOnly={activeSessionReadOnly}
                showAddContextButton
                canPickLocalFile={runtime.hostKind === "electron"}
                onInsertWorkspaceFileReferenceTrigger={onInsertFileReferenceTrigger}
                onPickLocalFile={onPickLocalFileFromPalette}
                onInsertSkillTrigger={onInsertSkillTriggerFromPalette}
                onRemoveLocalFileAttachment={onRemoveLocalFileAttachment}
                onPaste={onComposerPaste}
                onDragOver={onComposerDragOver}
                onDrop={onComposerDrop}
                saveLocalImageAs={runtime.saveLocalImageAs}
                useTranslucency={useTranslucency}
              />
            </div>
            <ComposerSuggestionDropdown
              active={!floatingComposerActive && Boolean(activeFileReferenceQuery)}
              anchor={fileReferenceAnchor}
              composerRootRef={composerRootRef}
              ariaLabel={
                fileReferenceMenuView === "sessions"
                  ? t("composer.atReference.threadCandidates")
                  : t("composer.atReference.candidates")
              }
              onDismiss={onDismissFileReferenceSuggestions}
            >
              {!floatingComposerActive && activeFileReferenceQuery ? (
                <WorkspaceFileReferenceMenu
                  items={atReferenceMenuItems}
                  selectedIndex={fileReferenceSelectedIndex}
                  onApplyFile={onApplyFileReferenceSuggestion}
                  onApplySession={onApplySessionReferenceSuggestion}
                  onOpenSessions={onOpenAtReferenceSessions}
                  onBack={onBackAtReferenceMenu}
                />
              ) : null}
            </ComposerSuggestionDropdown>
            <ComposerSuggestionDropdown
              active={!floatingComposerActive && Boolean(slashQuery)}
              anchor={slashAnchor}
              composerRootRef={composerRootRef}
              ariaLabel={t("composer.slashCommand")}
              onDismiss={onDismissSlashSuggestions}
            >
              {!floatingComposerActive && slashQuery ? (
                <SkillSlashMenu
                  suggestions={slashSuggestions}
                  selectedIndex={slashSelectedIndex}
                  onApplySuggestion={onApplySlashSuggestionItem}
                />
              ) : null}
            </ComposerSuggestionDropdown>
            {!isEmptySession ? (
              <div
                className={cn(
                  "pointer-events-none relative z-0 -mt-4 pt-[calc(1rem+0.375rem)] pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]",
                  desktopTranslucencyTintInnerClass(useTranslucency),
                  CONVERSATION_GUTTER_NEG_X,
                  CONVERSATION_GUTTER_X,
                )}
              >
                <div className="pointer-events-auto relative z-[11] flex items-center justify-between gap-3 px-3">
                  <ApprovalLevelMenu
                    approvalLevel={snapshot?.conversation.approvalLevel ?? "default"}
                    disabled={activeSessionReadOnly}
                    onApprovalLevelChange={(level) => {
                      void runtime.setApprovalLevel(level);
                    }}
                  />
                  <ComposerContextUsageRing usage={snapshot?.conversation.contextUsage} />
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});
