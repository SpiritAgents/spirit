import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  type RefObject,
} from "react";

import { ApprovalLevelMenu } from "@/components/approval-level-menu";
import { BranchSelectMenu } from "@/components/branch-select-menu";
import { BoundComposerSurface } from "@/components/conversation/bound-composer-surface";
import { Doodle } from "@spiritagent/ui/composer";
import { ComposerChangesCard } from "@/components/composer-changes-card";
import { ComposerContextUsageRing } from "@/components/composer-context-usage-ring";
import { ComposerRewindWarningsBanner } from "@/components/composer-rewind-warnings-banner";
import { ComposerScrollToBottomButton } from "@/components/composer-scroll-to-bottom-button";
import { ComposerTodoCard } from "@/components/composer-todo-card";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";
import { EmptyStateWorkspaceSelector } from "@/components/empty-state-workspace-selector";
import { PendingApprovalCard } from "@/components/pending-approval-card";
import { PendingQuestionsCard } from "@/components/pending-questions-card";
import { WorkLocationMenu } from "@/components/work-location-menu";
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
  conversationScrollOccludeMaskSignature,
  conversationScrollOccludeShapeFromRects,
  readElementTopBorderRadius,
  readElementUniformBorderRadius,
  type ConversationScrollOccludeShape,
} from "@/lib/conversation-scroll-occlude-mask";
import type { RichSegment } from "@spiritagent/ui/composer";
import type { ComposerSuggestionMenuState } from "@spiritagent/ui/composer";
import { sameWorkspacePath } from "@spiritagent/ui/chrome/workspace-display-label";
import { shouldShowComposerChangesCard } from "@/lib/composer-changes-card-visibility";
import type { ComposerLocalFileAttachmentView } from "@spiritagent/ui/composer";
import { cn } from "@spiritagent/ui/cn";
import { useFocusedPaneComposerFloatingActive } from "@/contexts/focused-pane-composer-context";
import { useComposerSessionDrop } from "@/hooks/composer/use-composer-session-drop";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";

export type ComposerDockProps = {
  isEmptySession: boolean;
  onPaneFocus?: () => void;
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
  suggestionMenu?: ComposerSuggestionMenuState;
  composerPlaceholder: string;
  composerCanSend: boolean;
  composerHasPayload: boolean;
  composerBusy: boolean;
  conversationInterruptible: boolean;
  continueBusy: boolean;
  composerBrowserElementAttachments: BrowserElementAttachment[];
  onComposerBrowserElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  onSubmitComposerMessage: () => void;
  composerRichInputRef: RefObject<ComposerRichInputHandle | null>;
  onComposerKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onComposerCursorCodeUnitsChange: (selectionStart: number) => void;
  onInsertMentionTrigger: () => void;
  onPickLocalFileFromPalette: () => void;
  onInsertActionTrigger: () => void;
  onRemoveLocalFileAttachment: (path: string) => void;
  onComposerPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onComposerDragOver: (event: ReactDragEvent<HTMLElement>) => void;
  onComposerDrop: (event: ReactDragEvent<HTMLElement>) => void;
  useTranslucency: boolean;
  onOpenGitTab: () => void;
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
    onPaneFocus,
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
    suggestionMenu,
    composerPlaceholder,
    composerCanSend,
    composerHasPayload,
    composerBusy,
    conversationInterruptible,
    continueBusy: _continueBusy,
    composerBrowserElementAttachments,
    onComposerBrowserElementAttachmentsChange,
    onSubmitComposerMessage,
    composerRichInputRef,
    onComposerKeyDown,
    onComposerCursorCodeUnitsChange,
    onInsertMentionTrigger,
    onPickLocalFileFromPalette,
    onInsertActionTrigger,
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
  const floatingComposerActive = useFocusedPaneComposerFloatingActive();
  const dockElementRef = useRef<HTMLDivElement | null>(null);
  const localRichInputRef = useRef<ComposerRichInputHandle | null>(null);
  const sessionDrop = useComposerSessionDrop(
    localRichInputRef,
    paneSessionId ?? snapshot?.activeSession?.sessionId,
    !activeSessionReadOnly && !floatingComposerActive
      ? { onComposerDragOver, onComposerDrop }
      : null,
    onPaneFocus,
  );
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

  const showScrollToBottomRef = useRef(showScrollToBottom);
  const syncOccludeRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    showScrollToBottomRef.current = showScrollToBottom;
    syncOccludeRef.current?.();
  }, [isEmptySession, showScrollToBottom, useTranslucency]);

  useLayoutEffect(() => {
    if (!onScrollOccludeMaskStyleChange) {
      syncOccludeRef.current = null;
      return;
    }
    if (isEmptySession || !useTranslucency) {
      syncOccludeRef.current = null;
      onScrollOccludeMaskStyleChange(undefined);
      return;
    }
    const dock = dockElementRef.current;
    const chrome = composerChromeRef.current;
    if (!dock || !chrome) {
      syncOccludeRef.current = null;
      onScrollOccludeMaskStyleChange(undefined);
      return;
    }

    let rafId: number | null = null;
    let lastSignature: string | undefined;
    let observedViewport: HTMLElement | null = null;
    let observer: ResizeObserver | null = null;

    const syncOcclude = () => {
      const viewport = getScrollViewport?.() ?? null;
      if (!viewport) {
        if (lastSignature !== "") {
          lastSignature = "";
          onScrollOccludeMaskStyleChange(undefined);
        }
        return;
      }
      if (observer && viewport !== observedViewport) {
        if (observedViewport) {
          observer.unobserve(observedViewport);
        }
        observedViewport = viewport;
        observer.observe(viewport);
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

      const scrollToBottom = showScrollToBottomRef.current
        ? dock.querySelector<HTMLElement>('[data-spirit-surface="composer-scroll-to-bottom"]')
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

      const input = {
        viewportWidth: viewport.clientWidth,
        viewportHeight: viewport.clientHeight,
        shapes,
        bottomSlabFromY,
      };
      const nextSignature = conversationScrollOccludeMaskSignature(input);
      if (nextSignature === lastSignature) {
        return;
      }
      lastSignature = nextSignature;
      onScrollOccludeMaskStyleChange(buildConversationScrollOccludeMaskStyle(input));
    };

    const scheduleSyncOcclude = () => {
      if (rafId !== null) {
        return;
      }
      if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
        syncOcclude();
        return;
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncOcclude();
      });
    };

    observer = new ResizeObserver(scheduleSyncOcclude);
    observer.observe(dock);
    observer.observe(chrome);
    observedViewport = getScrollViewport?.() ?? null;
    if (observedViewport) {
      observer.observe(observedViewport);
    }
    syncOccludeRef.current = syncOcclude;
    syncOcclude();

    return () => {
      syncOccludeRef.current = null;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      observer?.disconnect();
      observer = null;
      onScrollOccludeMaskStyleChange(undefined);
    };
  }, [getScrollViewport, isEmptySession, onScrollOccludeMaskStyleChange, useTranslucency]);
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
  const isolatedSessionId = useIsolatedPaneWorkspace && paneSessionId ? paneSessionId : undefined;
  const pendingWorkspace = runtime.pendingWorkspaceSwitches?.get(isolatedSessionId);
  const workspace = pendingWorkspace ?? snapshot;
  const workspaceControlsDisabled =
    !isolatedSessionId && (runtime.busyAction === "bootstrap" || runtime.busyAction === "session");
  const gitControlsDisabled = workspaceControlsDisabled || commitBusy;
  const git = pendingWorkspace ? pendingWorkspace.git : snapshot?.git;
  const workLocation =
    (pendingWorkspace ? pendingWorkspace.workLocation : snapshot?.git.workLocation) ?? "local";
  const mainTree = git?.worktrees?.find((tree) => tree.isMain && !tree.missing);
  const occupiedBranches = useMemo(() => {
    // New worktrees can fork from an occupied branch without checking it out twice.
    if (workLocation === "worktree" || !git?.worktrees) return;
    const occupied = new Map<string, string>();
    for (const tree of git.worktrees) {
      if (!tree.isCurrent && tree.branch && tree.branch !== git.branch)
        occupied.set(tree.branch, tree.path);
    }
    return occupied;
  }, [git?.worktrees, git?.branch, workLocation]);
  const switchProject = (path: string) => {
    if (isolatedSessionId) void runtime.switchPaneWorkspace(isolatedSessionId, path);
    else void runtime.switchWorkspaceRoot(path);
  };
  const waitingForBranches =
    pendingWorkspace?.workspaceBinding === "project" && !git && snapshot?.git.isRepository;
  const approvalLevelMenu = (
    <ApprovalLevelMenu
      approvalLevel={snapshot?.conversation.approvalLevel ?? "default"}
      disabled={activeSessionReadOnly}
      onApprovalLevelChange={(level) => {
        void runtime.setApprovalLevel(level, isolatedSessionId);
      }}
    />
  );

  return (
    <div
      ref={setDockRef}
      data-spirit-surface="composer-dock"
      data-session-drop={sessionDrop ? "" : undefined}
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
        <div className="relative">
          {/*
            Without Changes, the scroll-to-bottom overlay is anchored above the outer dock card
            stack (including PendingApprovalCard / PendingQuestionsCard) so it never overlaps
            blocking cards and does not affect dock height or scroll-bed compensation.
          */}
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
          <div className="space-y-2">
            <ComposerRewindWarningsBanner
              warnings={rewindWarnings}
              sessionKey={paneSessionId ?? snapshot?.activeSession?.sessionId ?? ""}
            />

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
                      isolatedSessionId,
                      pendingApproval.requestId,
                    );
                    return;
                  }
                  if (decision.kind === "deny") {
                    void runtime.submitApproval(
                      { kind: "deny" },
                      isolatedSessionId,
                      pendingApproval.requestId,
                    );
                    return;
                  }
                  void runtime.submitApproval(
                    {
                      kind: "guidance",
                      userMessage: decision.userMessage ?? "",
                    },
                    isolatedSessionId,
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
                  void runtime.submitQuestions(isolatedSessionId, pendingQuestions);
                }}
                onSkipQuestions={() => {
                  if (onSkipQuestions) {
                    onSkipQuestions();
                    return;
                  }
                  void runtime.skipQuestions(isolatedSessionId, pendingQuestions);
                }}
              />
            ) : null}

            <div className="relative">
              <div
                className={cn("relative flex flex-col", suggestionMenu ? "z-30" : "z-10")}
                ref={composerChromeRef}
              >
                {/* Changes row: the button shares the row with Changes in document flow (row height is held up by Changes). */}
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
                {snapshot?.conversation.todos && showTodoCard ? (
                  <div className="relative z-20 mx-4 -mb-px shrink-0">
                    <ComposerTodoCard
                      todos={snapshot.conversation.todos}
                      sessionKey={snapshot.activeSession?.sessionId ?? ""}
                      useTranslucency={useTranslucency}
                    />
                  </div>
                ) : null}
                <BoundComposerSurface
                  runtime={runtime}
                  snapshot={snapshot}
                  dock={{
                    composerSegments,
                    onComposerSegmentsChange,
                    onSubmitComposerMessage,
                    composerBrowserElementAttachments,
                    onComposerBrowserElementAttachmentsChange,
                    composerPlaceholder,
                    composerLocalFileAttachments,
                    onComposerKeyDown,
                    onComposerCursorCodeUnitsChange,
                    composerCanSend,
                    composerHasPayload,
                    conversationInterruptible,
                    composerBusy,
                    onPickLocalFileFromPalette,
                    onInsertMentionTrigger,
                    onInsertActionTrigger,
                    onRemoveLocalFileAttachment,
                    onComposerPaste,
                    onComposerDragOver,
                    onComposerDrop,
                    ...sessionDrop,
                  }}
                  paneSessionId={paneSessionId}
                  useIsolatedPaneWorkspace={useIsolatedPaneWorkspace}
                  activeSessionReadOnly={activeSessionReadOnly}
                  useTranslucency={useTranslucency}
                  richInputRef={localRichInputRef}
                  suggestionMenu={floatingComposerActive ? undefined : suggestionMenu}
                  disableModelPickerShortcut={floatingComposerActive}
                />
              </div>
              {!isEmptySession ? (
                <div
                  className={cn(
                    "pointer-events-none relative z-0 -mt-4 pt-[calc(1rem+0.375rem)] pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]",
                    desktopTranslucencyTintInnerClass(useTranslucency),
                    CONVERSATION_GUTTER_NEG_X,
                    CONVERSATION_GUTTER_X,
                  )}
                >
                  <div className="pointer-events-auto relative z-[11] flex items-center justify-between gap-3 pe-3 ps-1">
                    {approvalLevelMenu}
                    <ComposerContextUsageRing usage={snapshot?.conversation.contextUsage} />
                  </div>
                </div>
              ) : null}
            </div>

            {isEmptySession && showWorkspaceBindingControls ? (
              // Keep dark-mode plus-lighter blending local so Chromium can blur this row behind suggestions.
              <div className="isolate flex flex-wrap items-center gap-1 px-1">
                <EmptyStateWorkspaceSelector
                  currentWorkspaceRoot={
                    mainTree && !mainTree.isCurrent
                      ? mainTree.path
                      : (workspace?.workspaceRoot ?? "")
                  }
                  workspaceBinding={workspace?.workspaceBinding ?? "project"}
                  availableWorkspaces={snapshot?.availableWorkspaces ?? []}
                  disabled={workspaceControlsDisabled}
                  onSelectWorkspace={(workspaceRoot) => {
                    if (
                      workspace?.workspaceBinding === "project" &&
                      workspace.workspaceRoot &&
                      sameWorkspacePath(workspace.workspaceRoot, workspaceRoot)
                    ) {
                      return;
                    }
                    switchProject(workspaceRoot);
                  }}
                  onSelectNoWorkspace={() => {
                    if (workspace?.workspaceBinding === "none") {
                      return;
                    }
                    if (isolatedSessionId) {
                      void runtime.switchPaneToNoWorkspaceBinding(isolatedSessionId);
                      return;
                    }
                    void runtime.switchToNoWorkspaceBinding();
                  }}
                  onAddWorkspace={
                    runtime.hostKind === "electron"
                      ? () => {
                          void (async () => {
                            const workspaceRoot = await runtime.pickWorkspaceDirectory();
                            if (!workspaceRoot) {
                              return;
                            }
                            if (isolatedSessionId) {
                              await runtime.switchPaneWorkspace(isolatedSessionId, workspaceRoot);
                              return;
                            }
                            await runtime.switchWorkspaceRoot(workspaceRoot);
                          })();
                        }
                      : undefined
                  }
                />
                <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1">
                  {git?.isRepository || waitingForBranches ? (
                    <>
                      <BranchSelectMenu
                        branches={git?.branches ?? []}
                        occupiedBranches={occupiedBranches}
                        loading={waitingForBranches}
                        selectedBranch={
                          pendingWorkspace
                            ? pendingWorkspace.selectedBranch
                            : snapshot?.git.selectedBranch
                        }
                        currentBranch={git?.branch}
                        disabled={gitControlsDisabled}
                        onBranchChange={(branch) => {
                          if (pendingWorkspace) {
                            pendingWorkspace.selectGit({ selectedBranch: branch });
                            return;
                          }
                          if (isolatedSessionId) {
                            void runtime.setPanePendingGitBranch(isolatedSessionId, branch);
                            return;
                          }
                          void runtime.setPendingGitBranch(branch);
                        }}
                      />
                      <WorkLocationMenu
                        workLocation={workLocation}
                        worktrees={git?.worktrees}
                        onSelectWorktree={switchProject}
                        disabled={gitControlsDisabled}
                        onWorkLocationChange={(workLocation) => {
                          if (pendingWorkspace) {
                            pendingWorkspace.selectGit({ workLocation });
                            return;
                          }
                          if (isolatedSessionId) {
                            void runtime.setPaneWorkLocation(isolatedSessionId, workLocation);
                            return;
                          }
                          void runtime.setWorkLocation(workLocation);
                        }}
                      />
                    </>
                  ) : null}
                  {approvalLevelMenu}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});
