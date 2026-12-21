import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type TransitionEvent as ReactTransitionEvent,
} from "react";
import { useTranslation } from "react-i18next";

import type { ComposerMorphPhase, ComposerRichInputHandle } from "@spiritagent/ui/composer";

import { BoundComposerSurface } from "@/components/conversation/bound-composer-surface";
import { ComposerChangesCard } from "@/components/composer-changes-card";
import { ComposerSuggestionDropdown } from "@/components/composer-suggestion-dropdown";
import { ComposerTodoCard } from "@/components/composer-todo-card";
import { PendingApprovalCard } from "@/components/pending-approval-card";
import { PendingQuestionsCard } from "@/components/pending-questions-card";
import { SkillSlashMenu } from "@/components/skill-slash-menu";
import { WorkspaceFileReferenceMenu } from "@/components/workspace-file-reference-menu";
import { ComposerChipNavigateProvider } from "@/contexts/composer-chip-navigate-context";
import {
  bindSharedRichInputHandle,
  useFocusedPaneComposerStore,
  type FocusedPaneComposerBinding,
} from "@/contexts/focused-pane-composer-context";
import { useComposerSessionDrop } from "@/hooks/composer/use-composer-session-drop";
import { useComposerSuggestionAnchor } from "@/hooks/use-composer-suggestion-anchor";
import { shouldShowComposerChangesCard } from "@/lib/composer-changes-card-visibility";
import {
  CONVERSATION_GUTTER_X,
  WORKSPACE_FLOATING_COMPOSER_MAX_W,
} from "@/lib/conversation-layout-constants";
import { prefersReducedMotion } from "@/lib/reduce-motion";
import { cn } from "@spiritagent/ui/cn";

const COLLAPSED_INDICATOR_WIDTH_PX = 76;
const COLLAPSED_INDICATOR_HEIGHT_PX = 10;

/** Matches the shell width/height/border-radius transition duration in styles.css (340ms + settle margin). */
const MORPH_SETTLE_MS = 370;

/** Matches the 300ms slide-down transform transition in styles.css (+ settle margin). */
const EXIT_UNMOUNT_MS = 320;

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_NULL = () => null;

/** Open Radix/ARIA triggers inside the floating Composer that own portaled interactive overlays. */
const OWNED_OVERLAY_TRIGGER_SELECTOR =
  '[aria-controls][aria-expanded="true"], [aria-controls][data-state="open"]';

/**
 * Resolves portaled interactive overlays (dropdowns, popovers, nested submenus, dialogs) that are
 * transitively controlled via `aria-controls` by an open trigger inside `root`. Unrelated tooltips
 * and workspace menus outside `root` are excluded so they never block floating Composer collapse.
 */
function getOwnedFloatingOverlays(root: HTMLElement | null): HTMLElement[] {
  if (!root || typeof document === "undefined") {
    return [];
  }
  const owned: HTMLElement[] = [];
  const visited = new Set<HTMLElement>([root]);
  const queue: HTMLElement[] = [root];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const triggers = current.querySelectorAll<HTMLElement>(OWNED_OVERLAY_TRIGGER_SELECTOR);
    for (const trigger of triggers) {
      const controlsAttr = trigger.getAttribute("aria-controls");
      if (!controlsAttr) {
        continue;
      }
      for (const id of controlsAttr.trim().split(/\s+/)) {
        if (!id) {
          continue;
        }
        const controlled = document.getElementById(id);
        if (
          !controlled ||
          visited.has(controlled) ||
          controlled.matches('[role="tooltip"], [data-slot="tooltip-content"]') ||
          controlled.getAttribute("data-state") === "closed"
        ) {
          continue;
        }
        visited.add(controlled);
        owned.push(controlled);
        queue.push(controlled);
      }
    }
  }

  return owned;
}

function isInsideFloatingComposerScope(
  target: EventTarget | null,
  root: HTMLElement | null,
): boolean {
  if (!(target instanceof Node)) {
    return false;
  }
  if (root?.contains(target)) {
    return true;
  }
  return getOwnedFloatingOverlays(root).some((overlay) => overlay.contains(target));
}

function hasOpenOwnedFloatingOverlay(root: HTMLElement | null): boolean {
  return getOwnedFloatingOverlays(root).length > 0;
}

export type WorkspaceToolsFloatingComposerProps = {
  /** True only when the right workspace panel is fullscreen and has at least one visible content tab. */
  visible: boolean;
  useTranslucency: boolean;
  /** Optional direct binding override (used by isolated component tests). */
  bindingOverride?: FocusedPaneComposerBinding | null;
};

function useConditionalFocusedPaneComposerBinding(
  active: boolean,
  override: FocusedPaneComposerBinding | null | undefined,
): FocusedPaneComposerBinding | null {
  const store = useFocusedPaneComposerStore();
  const lastBindingRef = useRef<FocusedPaneComposerBinding | null>(null);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (override !== undefined || !active || !store) {
        return NOOP_SUBSCRIBE();
      }
      return store.subscribeBinding(listener);
    },
    [active, override, store],
  );
  const getSnapshot = useCallback((): FocusedPaneComposerBinding | null => {
    if (override !== undefined) {
      return override;
    }
    if (active) {
      return store?.getBinding() ?? null;
    }
    return lastBindingRef.current;
  }, [active, override, store]);

  const binding = useSyncExternalStore(subscribe, getSnapshot, RETURN_NULL);

  useLayoutEffect(() => {
    if (active) {
      lastBindingRef.current = binding;
    }
  }, [active, binding]);

  return binding;
}

export function WorkspaceToolsFloatingComposer({
  visible,
  useTranslucency,
  bindingOverride,
}: WorkspaceToolsFloatingComposerProps) {
  const [mounted, setMounted] = useState(visible);
  const [animateEnter, setAnimateEnter] = useState(false);

  if (visible && !mounted) {
    setMounted(true);
    setAnimateEnter(true);
  }

  const handleExitComplete = useCallback(() => {
    setMounted(false);
    setAnimateEnter(false);
  }, []);

  if (!mounted) {
    return null;
  }

  return (
    <WorkspaceToolsFloatingComposerActive
      visible={visible}
      useTranslucency={useTranslucency}
      bindingOverride={bindingOverride}
      animateEnter={animateEnter}
      onExitComplete={handleExitComplete}
    />
  );
}

function WorkspaceToolsFloatingComposerActive({
  visible,
  useTranslucency,
  bindingOverride,
  animateEnter,
  onExitComplete,
}: WorkspaceToolsFloatingComposerProps & {
  animateEnter: boolean;
  onExitComplete: () => void;
}) {
  const { t } = useTranslation();
  const store = useFocusedPaneComposerStore();
  const binding = useConditionalFocusedPaneComposerBinding(visible, bindingOverride);
  const effectiveVisible = visible && binding !== null;

  const floatingOverlayRef = useRef<HTMLDivElement | null>(null);
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  const surfaceElementRef = useRef<HTMLDivElement | null>(null);
  const contentLayerRef = useRef<HTMLDivElement | null>(null);
  const changesShellRef = useRef<HTMLDivElement | null>(null);
  const floatingRichInputRef = useRef<ComposerRichInputHandle | null>(null);

  const sessionDrop = useComposerSessionDrop(
    floatingRichInputRef,
    binding?.sessionId,
    effectiveVisible && !binding.activeSessionReadOnly ? binding.composerDock : null,
  );
  const acceptingSession = Boolean(sessionDrop);

  const [composerShape, setComposerShape] = useState<"pill" | "multiline">("pill");
  const [morphPhase, setMorphPhase] = useState<ComposerMorphPhase>("expanded");
  const [morphExpandedWidthPx, setMorphExpandedWidthPx] = useState<number | null>(null);
  const [changesPullVector, setChangesPullVector] = useState<{ x: number; y: number } | null>(null);

  const effectiveVisibleRef = useRef(effectiveVisible);
  const morphPhaseRef = useRef<ComposerMorphPhase>(morphPhase);
  const morphSettleTimerRef = useRef<number>(0);
  const deferredBlurRafRef = useRef<number>(0);
  const pendingStartSizeRef = useRef<{ width: number; height: number } | null>(null);
  const lastExpandedWidthRef = useRef<number | null>(null);

  const clearMorphTimer = useCallback(() => {
    if (morphSettleTimerRef.current !== 0) {
      window.clearTimeout(morphSettleTimerRef.current);
      morphSettleTimerRef.current = 0;
    }
    if (deferredBlurRafRef.current !== 0) {
      window.cancelAnimationFrame(deferredBlurRafRef.current);
      deferredBlurRafRef.current = 0;
    }
  }, []);

  useLayoutEffect(() => {
    effectiveVisibleRef.current = effectiveVisible;
    morphPhaseRef.current = morphPhase;
  }, [effectiveVisible, morphPhase]);

  // Trigger the CSS slide-up enter transition on false -> true mounts without hiding the surface
  // behind `data-visible="false"` (which would set visibility:hidden and block immediate focus).
  const hasAnimatedEnterRef = useRef(false);
  useLayoutEffect(() => {
    if (!animateEnter || hasAnimatedEnterRef.current || !effectiveVisible) {
      return;
    }
    hasAnimatedEnterRef.current = true;
    if (prefersReducedMotion()) {
      return;
    }
    const overlayEl = floatingOverlayRef.current;
    if (!overlayEl) {
      return;
    }
    overlayEl.style.transition = "none";
    overlayEl.style.transform = "translate3d(0, calc(100% + 2rem), 0)";
    void overlayEl.offsetWidth;
    overlayEl.style.removeProperty("transition");
    overlayEl.style.removeProperty("transform");
  }, [animateEnter, effectiveVisible]);

  // Unmount once the slide-down exit transition completes (or immediately under reduced motion).
  useEffect(() => {
    if (visible) {
      return;
    }
    if (!binding || prefersReducedMotion()) {
      onExitComplete();
      return;
    }
    const timer = window.setTimeout(() => {
      onExitComplete();
    }, EXIT_UNMOUNT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [binding, onExitComplete, visible]);

  const handleOverlayTransitionEnd = useCallback(
    (event: ReactTransitionEvent<HTMLDivElement>) => {
      if (
        !visible &&
        event.target === floatingOverlayRef.current &&
        event.propertyName === "transform"
      ) {
        onExitComplete();
      }
    },
    [onExitComplete, visible],
  );

  useEffect(() => clearMorphTimer, [clearMorphTimer]);

  const collapseComposer = useCallback(() => {
    if (!effectiveVisibleRef.current) {
      return;
    }
    const phase = morphPhaseRef.current;
    if (phase === "collapsing" || phase === "collapsed") {
      return;
    }
    clearMorphTimer();

    const surfaceEl = surfaceElementRef.current;
    const rootEl = composerRootRef.current;
    const surfaceRect = surfaceEl?.getBoundingClientRect();
    const measuredExpandedW =
      (rootEl && rootEl.clientWidth > 0 ? rootEl.clientWidth : null) ??
      (surfaceRect && surfaceRect.width > 0 ? surfaceRect.width : null) ??
      lastExpandedWidthRef.current;

    if (measuredExpandedW && measuredExpandedW > 0) {
      lastExpandedWidthRef.current = measuredExpandedW;
      setMorphExpandedWidthPx(measuredExpandedW);
    }

    const changesEl = changesShellRef.current;
    if (changesEl && surfaceRect && surfaceRect.width > 0) {
      const badgeRect = changesEl.getBoundingClientRect();
      if (badgeRect.width > 0) {
        setChangesPullVector({
          x: Math.round(
            surfaceRect.left + surfaceRect.width / 2 - (badgeRect.left + badgeRect.width / 2),
          ),
          y: Math.round(
            surfaceRect.top + surfaceRect.height / 2 - (badgeRect.top + badgeRect.height / 2),
          ),
        });
      }
    }

    if (prefersReducedMotion()) {
      pendingStartSizeRef.current = null;
      morphPhaseRef.current = "collapsed";
      setMorphPhase("collapsed");
      return;
    }

    pendingStartSizeRef.current =
      surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0
        ? { width: surfaceRect.width, height: surfaceRect.height }
        : {
            width: measuredExpandedW ?? 600,
            height: 40,
          };

    morphPhaseRef.current = "collapsing";
    setMorphPhase("collapsing");
    morphSettleTimerRef.current = window.setTimeout(() => {
      morphSettleTimerRef.current = 0;
      morphPhaseRef.current = "collapsed";
      setMorphPhase("collapsed");
    }, MORPH_SETTLE_MS);
  }, [clearMorphTimer]);

  const expandComposer = useCallback(
    (options?: { focusInput?: boolean }) => {
      const phase = morphPhaseRef.current;
      if (phase === "expanded" || phase === "expanding") {
        if (options?.focusInput) {
          floatingRichInputRef.current?.focus();
        }
        return;
      }
      clearMorphTimer();

      // Synchronously clear inert on the content layer so an immediate focus() call in the same
      // click/Enter/Add-to-Thread tick is accepted by the browser (and preserves IME dispatch).
      if (contentLayerRef.current) {
        contentLayerRef.current.removeAttribute("inert");
        contentLayerRef.current.inert = false;
      }

      const surfaceEl = surfaceElementRef.current;
      const rootEl = composerRootRef.current;
      const surfaceRect = surfaceEl?.getBoundingClientRect();
      const targetExpandedW =
        (rootEl && rootEl.clientWidth > 0 ? rootEl.clientWidth : null) ??
        lastExpandedWidthRef.current;

      if (targetExpandedW && targetExpandedW > 0) {
        lastExpandedWidthRef.current = targetExpandedW;
        setMorphExpandedWidthPx(targetExpandedW);
      }

      if (prefersReducedMotion()) {
        pendingStartSizeRef.current = null;
        morphPhaseRef.current = "expanded";
        setMorphPhase("expanded");
        if (options?.focusInput) {
          floatingRichInputRef.current?.focus();
        }
        return;
      }

      pendingStartSizeRef.current =
        surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0
          ? { width: surfaceRect.width, height: surfaceRect.height }
          : { width: COLLAPSED_INDICATOR_WIDTH_PX, height: COLLAPSED_INDICATOR_HEIGHT_PX };

      morphPhaseRef.current = "expanding";
      setMorphPhase("expanding");
      if (options?.focusInput) {
        floatingRichInputRef.current?.focus();
      }
      morphSettleTimerRef.current = window.setTimeout(() => {
        morphSettleTimerRef.current = 0;
        morphPhaseRef.current = "expanded";
        setMorphPhase("expanded");
      }, MORPH_SETTLE_MS);
    },
    [clearMorphTimer],
  );

  // Reset to expanded synchronously when fullscreen floating visibility turns off so returning to
  // fullscreen never resumes with stale collapsed state, inert content, or lingering timers.
  const [prevEffectiveVisible, setPrevEffectiveVisible] = useState(effectiveVisible);
  if (prevEffectiveVisible !== effectiveVisible) {
    setPrevEffectiveVisible(effectiveVisible);
    if (!effectiveVisible) {
      if (morphPhase !== "expanded") {
        setMorphPhase("expanded");
      }
      if (changesPullVector !== null) {
        setChangesPullVector(null);
      }
    }
  }

  useLayoutEffect(() => {
    if (!effectiveVisible) {
      clearMorphTimer();
      pendingStartSizeRef.current = null;
      morphPhaseRef.current = "expanded";
    }

    const surfaceEl = surfaceElementRef.current;
    if (!surfaceEl) {
      return;
    }

    if (!effectiveVisible || morphPhase === "expanded") {
      surfaceEl.style.removeProperty("transition");
      surfaceEl.style.removeProperty("width");
      surfaceEl.style.removeProperty("height");
      return;
    }

    if (morphPhase === "collapsed") {
      surfaceEl.style.removeProperty("transition");
      surfaceEl.style.width = `${COLLAPSED_INDICATOR_WIDTH_PX}px`;
      surfaceEl.style.height = `${COLLAPSED_INDICATOR_HEIGHT_PX}px`;
      return;
    }

    const startSize = pendingStartSizeRef.current;
    pendingStartSizeRef.current = null;
    if (startSize) {
      surfaceEl.style.transition = "none";
      surfaceEl.style.width = `${startSize.width}px`;
      surfaceEl.style.height = `${startSize.height}px`;
      void surfaceEl.offsetWidth;
      surfaceEl.style.removeProperty("transition");
    }

    if (morphPhase === "collapsing") {
      surfaceEl.style.width = `${COLLAPSED_INDICATOR_WIDTH_PX}px`;
      surfaceEl.style.height = `${COLLAPSED_INDICATOR_HEIGHT_PX}px`;
      return;
    }

    const rootEl = composerRootRef.current;
    const targetWidth =
      (rootEl && rootEl.clientWidth > 0 ? rootEl.clientWidth : null) ??
      lastExpandedWidthRef.current ??
      morphExpandedWidthPx;
    const contentEl = contentLayerRef.current;
    const measuredContentHeight =
      contentEl && contentEl.scrollHeight > 0 ? contentEl.scrollHeight + 2 : 40;
    if (targetWidth && targetWidth > 0) {
      surfaceEl.style.width = `${targetWidth}px`;
    }
    surfaceEl.style.height = `${measuredContentHeight}px`;
  }, [clearMorphTimer, effectiveVisible, morphExpandedWidthPx, morphPhase]);

  const incomingApprovalId = binding?.composerDock.pendingApproval?.requestId ?? null;
  const incomingQuestionsId = binding?.composerDock.pendingQuestions?.toolCallId ?? null;
  const lastSeenApprovalIdRef = useRef<string | null>(incomingApprovalId);
  const lastSeenQuestionsIdRef = useRef<string | null>(incomingQuestionsId);
  const expandedForDragRef = useRef(false);
  useLayoutEffect(() => {
    const newApproval =
      incomingApprovalId !== null && incomingApprovalId !== lastSeenApprovalIdRef.current;
    const newQuestions =
      incomingQuestionsId !== null && incomingQuestionsId !== lastSeenQuestionsIdRef.current;
    lastSeenApprovalIdRef.current = incomingApprovalId;
    lastSeenQuestionsIdRef.current = incomingQuestionsId;
    if (!effectiveVisible) {
      expandedForDragRef.current = false;
      return;
    }
    // A new request owns the expansion even when the drag has already opened the input.
    if (newApproval || newQuestions) {
      expandedForDragRef.current = false;
      expandComposer();
      return;
    }

    // Pressing the sidebar collapses the input before dragstart. Only undo that
    // temporary expansion when the drag ends without focusing the composer.
    if (acceptingSession) {
      if (morphPhaseRef.current === "collapsed" || morphPhaseRef.current === "collapsing") {
        expandedForDragRef.current = true;
        expandComposer();
      }
    } else if (expandedForDragRef.current) {
      expandedForDragRef.current = false;
      if (!isInsideFloatingComposerScope(document.activeElement, floatingOverlayRef.current)) {
        collapseComposer();
      }
    }
  }, [
    acceptingSession,
    collapseComposer,
    effectiveVisible,
    expandComposer,
    incomingApprovalId,
    incomingQuestionsId,
  ]);

  const activeFileReferenceQuery = binding?.composerDock.activeFileReferenceQuery;
  const slashQuery = binding?.composerDock.slashQuery;
  const composerCursorCodeUnits = binding?.composerDock.composerCursorCodeUnits ?? 0;

  useEffect(() => {
    if (!effectiveVisible) {
      return;
    }
    const onPointerDownCapture = (event: PointerEvent) => {
      if (morphPhaseRef.current === "collapsed" || morphPhaseRef.current === "collapsing") {
        return;
      }
      if (isInsideFloatingComposerScope(event.target, floatingOverlayRef.current)) {
        return;
      }
      collapseComposer();
    };
    document.addEventListener("pointerdown", onPointerDownCapture, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDownCapture, true);
    };
  }, [collapseComposer, effectiveVisible]);

  const handleFloatingFocusOut = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      if (!effectiveVisible) {
        return;
      }
      if (morphPhaseRef.current === "collapsed" || morphPhaseRef.current === "collapsing") {
        return;
      }
      if (!document.hasFocus()) {
        return;
      }
      const related = event.relatedTarget;
      if (isInsideFloatingComposerScope(related, floatingOverlayRef.current)) {
        return;
      }
      if (related instanceof Node) {
        collapseComposer();
        return;
      }
      // relatedTarget === null can happen for one frame during Radix overlay close or card unmount;
      // defer one frame and collapse only if still visible and focus settled outside our scope.
      if (deferredBlurRafRef.current !== 0) {
        window.cancelAnimationFrame(deferredBlurRafRef.current);
      }
      deferredBlurRafRef.current = window.requestAnimationFrame(() => {
        deferredBlurRafRef.current = 0;
        if (!effectiveVisibleRef.current || !document.hasFocus()) {
          return;
        }
        if (hasOpenOwnedFloatingOverlay(floatingOverlayRef.current)) {
          return;
        }
        const active = document.activeElement;
        if (!active || active === document.body) {
          return;
        }
        if (isInsideFloatingComposerScope(active, floatingOverlayRef.current)) {
          return;
        }
        collapseComposer();
      });
    },
    [collapseComposer, effectiveVisible],
  );

  useLayoutEffect(() => {
    store?.setFloatingActive(effectiveVisible);
    return () => {
      store?.setFloatingActive(false);
    };
  }, [effectiveVisible, store]);

  const sharedRichInputRef = binding?.composerDock.composerRichInputRef;
  useLayoutEffect(() => {
    if (!effectiveVisible || !sharedRichInputRef) {
      return;
    }
    const ensureExpanded = () => {
      if (morphPhaseRef.current === "collapsed" || morphPhaseRef.current === "collapsing") {
        expandComposer();
      }
    };
    // Proxy shared ref calls so external triggers (Add to Thread, typing redirect, focusComposer)
    // automatically expand a collapsed indicator bar before inserting or focusing.
    const proxyHandle: ComposerRichInputHandle = {
      focus() {
        ensureExpanded();
        floatingRichInputRef.current?.focus();
      },
      focusAtEnd() {
        ensureExpanded();
        floatingRichInputRef.current?.focusAtEnd();
      },
      insertAttachment(a) {
        ensureExpanded();
        floatingRichInputRef.current?.insertAttachment(a);
      },
      insertPrDiffAttachment(a) {
        ensureExpanded();
        floatingRichInputRef.current?.insertPrDiffAttachment(a);
      },
      insertGitCommitAttachment(a) {
        ensureExpanded();
        floatingRichInputRef.current?.insertGitCommitAttachment(a);
      },
      insertTerminalSnippet(a) {
        ensureExpanded();
        floatingRichInputRef.current?.insertTerminalSnippet(a);
      },
      insertFileSnippet(a) {
        ensureExpanded();
        floatingRichInputRef.current?.insertFileSnippet(a);
      },
      insertMessageQuote(a) {
        ensureExpanded();
        floatingRichInputRef.current?.insertMessageQuote(a);
      },
      insertWorkspaceFileReference(path, query, finalize) {
        ensureExpanded();
        floatingRichInputRef.current?.insertWorkspaceFileReference(path, query, finalize);
      },
      insertSessionReference(session, query, finalize) {
        ensureExpanded();
        floatingRichInputRef.current?.insertSessionReference(session, query, finalize);
      },
      insertWorkspaceFileAtCaret(path, sourceTabId) {
        ensureExpanded();
        floatingRichInputRef.current?.insertWorkspaceFileAtCaret(path, sourceTabId);
      },
      insertSkillChip(alias, options) {
        ensureExpanded();
        floatingRichInputRef.current?.insertSkillChip(alias, options);
      },
      replaceSkillSlashQuery(query, replacement, finalize) {
        floatingRichInputRef.current?.replaceSkillSlashQuery(query, replacement, finalize);
      },
      removeSkillSlashQuery(query) {
        floatingRichInputRef.current?.removeSkillSlashQuery(query);
      },
      insertPlainTextAtCaret(text) {
        ensureExpanded();
        floatingRichInputRef.current?.insertPlainTextAtCaret(text);
      },
      getSegments() {
        return floatingRichInputRef.current?.getSegments() ?? [];
      },
      setSegments(next) {
        floatingRichInputRef.current?.setSegments(next);
      },
      getPlainTextCaretClientRect(offset) {
        return floatingRichInputRef.current?.getPlainTextCaretClientRect(offset) ?? null;
      },
    };
    return bindSharedRichInputHandle(sharedRichInputRef, proxyHandle);
  }, [effectiveVisible, expandComposer, sharedRichInputRef]);

  const isCollapsedTarget = morphPhase === "collapsing" || morphPhase === "collapsed";
  const isCollapsedSettled = morphPhase === "collapsed";
  const isMorphActive = morphPhase === "collapsing" || morphPhase === "expanding";

  const fileReferenceAnchor = useComposerSuggestionAnchor(
    floatingRichInputRef,
    effectiveVisible && !isCollapsedTarget && activeFileReferenceQuery
      ? composerCursorCodeUnits
      : null,
    composerRootRef,
  );
  const slashAnchor = useComposerSuggestionAnchor(
    floatingRichInputRef,
    effectiveVisible && !isCollapsedTarget && slashQuery ? composerCursorCodeUnits : null,
    composerRootRef,
  );

  const handleBeforeModelPickerShortcutOpen = useCallback(() => {
    expandComposer();
  }, [expandComposer]);

  if (!binding) {
    return null;
  }

  const {
    paneId,
    sessionId,
    snapshot,
    baseSnapshot,
    runtime,
    workspaceTools,
    activeSessionReadOnly,
    composerDock,
    onPaneKeyDown,
  } = binding;
  const paneSessionId = composerDock.paneSessionId;
  const useIsolatedPaneWorkspace = composerDock.useIsolatedPaneWorkspace === true;
  const approvalSessionId = useIsolatedPaneWorkspace && paneSessionId ? paneSessionId : undefined;
  const questionsSessionId = approvalSessionId;

  const showPendingApproval =
    effectiveVisible &&
    composerDock.showPendingApprovalInComposer &&
    composerDock.pendingApproval != null;
  const showPendingQuestions =
    effectiveVisible &&
    composerDock.showPendingQuestionsInComposer &&
    composerDock.pendingQuestions != null;
  const showBlockingCard = showPendingApproval || showPendingQuestions;

  const showChangesCard = !showBlockingCard && shouldShowComposerChangesCard(snapshot?.git);
  const changesLineDelta = snapshot?.git.workingTreeLineDelta;
  const todos = snapshot?.conversation.todos;
  const showTodoCard = !showBlockingCard && Boolean(todos && todos.items.length > 0);

  const handleFloatingKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!effectiveVisible || isCollapsedTarget) {
      return;
    }
    onPaneKeyDown?.(event);
    if (
      !event.defaultPrevented &&
      event.key === "Escape" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      !activeFileReferenceQuery &&
      !slashQuery &&
      !hasOpenOwnedFloatingOverlay(floatingOverlayRef.current)
    ) {
      event.preventDefault();
      if (
        document.activeElement instanceof HTMLElement &&
        floatingOverlayRef.current?.contains(document.activeElement)
      ) {
        document.activeElement.blur();
      }
      collapseComposer();
    }
  };

  const changesPullStyle: CSSProperties | undefined = changesPullVector
    ? ({
        "--floating-changes-pull-x": `${changesPullVector.x}px`,
        "--floating-changes-pull-y": `${changesPullVector.y}px`,
      } as CSSProperties)
    : undefined;

  return (
    <div
      ref={floatingOverlayRef}
      data-spirit-surface="workspace-tools-floating-composer"
      data-session-drop={sessionDrop ? "" : undefined}
      data-visible={effectiveVisible ? "true" : "false"}
      data-morph-phase={morphPhase}
      aria-hidden={!effectiveVisible}
      inert={!effectiveVisible}
      onBlur={handleFloatingFocusOut}
      onKeyDown={handleFloatingKeyDown}
      onTransitionEnd={handleOverlayTransitionEnd}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-30 pb-4"
    >
      <div
        className={cn(
          "pointer-events-none mx-auto w-full",
          CONVERSATION_GUTTER_X,
          WORKSPACE_FLOATING_COMPOSER_MAX_W,
        )}
      >
        <div className="relative" ref={composerRootRef}>
          <div className="relative z-10 flex flex-col">
            {showBlockingCard ? (
              <div
                data-floating-blocking-dock=""
                data-morph-collapsed={isCollapsedTarget ? "true" : "false"}
                data-morph-active={isMorphActive ? "true" : "false"}
                onClick={
                  morphPhase === "collapsing"
                    ? () => expandComposer({ focusInput: true })
                    : undefined
                }
                className={cn(
                  "relative z-20",
                  isCollapsedSettled ? "pointer-events-none" : "pointer-events-auto",
                )}
              >
                <div
                  className="overflow-hidden"
                  aria-hidden={isCollapsedTarget || undefined}
                  inert={isCollapsedTarget}
                >
                  <div className="space-y-2">
                    {showPendingApproval && composerDock.pendingApproval ? (
                      <PendingApprovalCard
                        pendingApproval={composerDock.pendingApproval}
                        approvalGuidance={runtime.approvalGuidance}
                        approveBusy={runtime.busyAction === "approve"}
                        useTranslucency={useTranslucency}
                        surfaceAppearance="floating-frosted"
                        onApprovalGuidanceChange={runtime.setApprovalGuidance}
                        onSubmitApproval={(decision) => {
                          const requestId = composerDock.pendingApproval?.requestId;
                          if (decision.kind === "allow") {
                            void runtime.submitApproval(
                              {
                                kind: "allow",
                                ...(decision.remember ? { remember: decision.remember } : {}),
                              },
                              approvalSessionId,
                              requestId,
                            );
                            return;
                          }
                          if (decision.kind === "deny") {
                            void runtime.submitApproval(
                              { kind: "deny" },
                              approvalSessionId,
                              requestId,
                            );
                            return;
                          }
                          void runtime.submitApproval(
                            {
                              kind: "guidance",
                              userMessage: decision.userMessage ?? "",
                            },
                            approvalSessionId,
                            requestId,
                          );
                        }}
                      />
                    ) : null}

                    {showPendingQuestions && composerDock.pendingQuestions ? (
                      <PendingQuestionsCard
                        pendingQuestions={composerDock.pendingQuestions}
                        questionDrafts={composerDock.questionDrafts ?? runtime.questionDrafts}
                        questionsBusy={runtime.busyAction === "questions"}
                        useTranslucency={useTranslucency}
                        surfaceAppearance="floating-frosted"
                        onUpdateDraft={
                          composerDock.onUpdateQuestionDraft ?? runtime.updateQuestionDraft
                        }
                        onSubmitQuestions={() => {
                          if (composerDock.onSubmitQuestions) {
                            composerDock.onSubmitQuestions();
                            return;
                          }
                          void runtime.submitQuestions(
                            questionsSessionId,
                            composerDock.pendingQuestions,
                          );
                        }}
                        onSkipQuestions={() => {
                          if (composerDock.onSkipQuestions) {
                            composerDock.onSkipQuestions();
                            return;
                          }
                          void runtime.skipQuestions(
                            questionsSessionId,
                            composerDock.pendingQuestions,
                          );
                        }}
                      />
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {showChangesCard && changesLineDelta ? (
              <div className="pointer-events-none absolute bottom-full start-0 z-20 mb-2 flex shrink-0 items-center gap-2 self-start">
                <div
                  ref={changesShellRef}
                  data-floating-changes-shell=""
                  data-morph-collapsed={isCollapsedTarget ? "true" : "false"}
                  data-morph-active={isMorphActive ? "true" : "false"}
                  style={changesPullStyle}
                  onClick={
                    morphPhase === "collapsing"
                      ? () => expandComposer({ focusInput: true })
                      : undefined
                  }
                  className={isCollapsedSettled ? "pointer-events-none" : "pointer-events-auto"}
                >
                  <div aria-hidden={isCollapsedTarget || undefined} inert={isCollapsedTarget}>
                    <ComposerChangesCard
                      delta={changesLineDelta}
                      onOpenGitTab={composerDock.onOpenGitTab}
                      useTranslucency={useTranslucency}
                      surfaceAppearance="floating-frosted"
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {showTodoCard && todos ? (
              <div
                data-spirit-layout="floating-composer-todo-dock"
                data-morph-collapsed={isCollapsedTarget ? "true" : "false"}
                data-morph-active={isMorphActive ? "true" : "false"}
                onClick={
                  morphPhase === "collapsing"
                    ? () => expandComposer({ focusInput: true })
                    : undefined
                }
                className={cn(
                  "relative z-20 shrink-0",
                  isCollapsedSettled ? "pointer-events-none" : "pointer-events-auto",
                  composerShape === "pill" ? "mx-5" : "mx-4",
                )}
              >
                <div
                  className="overflow-hidden"
                  aria-hidden={isCollapsedTarget || undefined}
                  inert={isCollapsedTarget}
                >
                  <ComposerTodoCard
                    todos={todos}
                    sessionKey={snapshot?.activeSession?.sessionId ?? ""}
                    useTranslucency={useTranslucency}
                    surfaceAppearance="floating-frosted"
                    dockedFlush
                  />
                </div>
              </div>
            ) : null}

            <div
              data-floating-composer-shell-wrap=""
              onClick={
                isCollapsedTarget
                  ? (event) => {
                      if (
                        event.target instanceof Element &&
                        event.target.closest('[data-spirit-action="expand-floating-composer"]')
                      ) {
                        return;
                      }
                      expandComposer({ focusInput: true });
                    }
                  : undefined
              }
              className={cn(
                "relative flex justify-center",
                isCollapsedTarget ? "pointer-events-none" : "pointer-events-auto",
              )}
            >
              {isCollapsedTarget ? (
                <button
                  type="button"
                  data-spirit-action="expand-floating-composer"
                  aria-label={t("composer.expandComposer", { defaultValue: "Expand Composer" })}
                  aria-expanded={false}
                  onClick={() => expandComposer({ focusInput: true })}
                  className="pointer-events-auto absolute bottom-0 left-1/2 z-20 h-[10px] w-[76px] -translate-x-1/2 cursor-pointer rounded-full bg-transparent outline-none before:absolute before:-inset-x-[18px] before:-inset-y-[11px] before:rounded-full before:content-[''] focus-visible:ring-2 focus-visible:ring-ring/50"
                />
              ) : null}
              <ComposerChipNavigateProvider
                runtime={runtime}
                snapshot={snapshot}
                baseSnapshot={baseSnapshot}
                workspaceTools={workspaceTools}
                paneId={paneId}
                paneSessionId={sessionId}
              >
                <BoundComposerSurface
                  runtime={runtime}
                  snapshot={snapshot}
                  dock={sessionDrop ? { ...composerDock, ...sessionDrop } : composerDock}
                  paneSessionId={paneSessionId}
                  useIsolatedPaneWorkspace={useIsolatedPaneWorkspace}
                  activeSessionReadOnly={activeSessionReadOnly}
                  useTranslucency={useTranslucency}
                  richInputRef={floatingRichInputRef}
                  layoutMode="adaptive-pill"
                  surfaceAppearance="floating-frosted"
                  surfaceElementRef={surfaceElementRef}
                  contentLayerRef={contentLayerRef}
                  morphPhase={morphPhase}
                  morphExpandedWidthPx={morphExpandedWidthPx}
                  contentInert={isCollapsedTarget}
                  onAdaptiveShapeChange={setComposerShape}
                  disableModelPickerShortcut={!effectiveVisible}
                  onBeforeModelPickerShortcutOpen={handleBeforeModelPickerShortcutOpen}
                />
              </ComposerChipNavigateProvider>
            </div>
          </div>

          <ComposerSuggestionDropdown
            active={effectiveVisible && !isCollapsedTarget && Boolean(activeFileReferenceQuery)}
            anchor={fileReferenceAnchor}
            composerRootRef={composerRootRef}
            ariaLabel={
              composerDock.fileReferenceMenuView === "sessions"
                ? t("composer.atReference.threadCandidates")
                : t("composer.atReference.candidates")
            }
            onDismiss={composerDock.onDismissFileReferenceSuggestions}
          >
            {effectiveVisible && !isCollapsedTarget && activeFileReferenceQuery ? (
              <WorkspaceFileReferenceMenu
                items={composerDock.atReferenceMenuItems}
                selectedIndex={composerDock.fileReferenceSelectedIndex}
                onSelectedIndexChange={composerDock.onFileReferenceSelectedIndexChange}
                onApplyFile={composerDock.onApplyFileReferenceSuggestion}
                onApplySession={composerDock.onApplySessionReferenceSuggestion}
                onOpenSessions={composerDock.onOpenAtReferenceSessions}
                onBack={composerDock.onBackAtReferenceMenu}
              />
            ) : null}
          </ComposerSuggestionDropdown>

          <ComposerSuggestionDropdown
            active={effectiveVisible && !isCollapsedTarget && Boolean(slashQuery)}
            anchor={slashAnchor}
            composerRootRef={composerRootRef}
            ariaLabel={t("composer.commands")}
            onDismiss={composerDock.onDismissSlashSuggestions}
          >
            {effectiveVisible && !isCollapsedTarget && slashQuery ? (
              <SkillSlashMenu
                suggestions={composerDock.slashSuggestions}
                selectedIndex={composerDock.slashSelectedIndex}
                onSelectedIndexChange={composerDock.onSlashSelectedIndexChange}
                onApplySuggestion={composerDock.onApplySlashSuggestionItem}
              />
            ) : null}
          </ComposerSuggestionDropdown>
        </div>
      </div>
    </div>
  );
}
