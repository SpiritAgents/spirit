import { reconcileConversationHistory } from "@/lib/conversation-history";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { TFunction } from "i18next";

import { resolveDoodle, resolveDoodleVariantForSession } from "@/lib/doodle";
import { resolveWorkspaceDisplayLabel } from "@spiritagent/ui/chrome/workspace-display-label";
import { resolveConversationListScopeKey } from "@/lib/conversation-list-scope";
import {
  buildConversationRenderItems,
  isAssistantBodyTextMessage,
} from "@/lib/conversation-process-groups";
import { resolveTurnContinuePresentation } from "@/lib/conversation-continue-ui";
import { useProcessSealAnimationGate } from "@/lib/process-seal-animation";
import { resolveEffectiveEmptySession } from "@/lib/conversation-empty-session";
import { useElementBoxHeight } from "@/hooks/use-element-box-height";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useSubagentViewer } from "@/hooks/useSubagentViewer";
import type { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import type { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import type { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import type { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import { isSubagentToolCallPending } from "@/lib/subagent-viewer-pending";
import {
  CONVERSATION_COMPOSER_SCROLL_BED_FALLBACK_PX,
  CONVERSATION_SCROLL_BED_EXTRA_PX,
} from "@/lib/conversation-layout-constants";
import {
  busyActionBlocksConversationAbort,
  resolvePaneCanInterrupt,
  resolvePaneComposerBusy,
} from "@/lib/pane-conversation-controls";
import type {
  ConversationMessageSnapshot,
  DesktopSnapshot,
  PendingAssistantAux,
} from "@spiritagent/api/types";
import {
  countVisiblePaneSessions,
  type ConversationAbortShortcutTargetRef,
} from "@/lib/conversation-abort-shortcut";

type SubagentViewer = ReturnType<typeof useSubagentViewer>;
type CompactionDemo = ReturnType<typeof useCompactionUiDemo>;
type LongConversationListDemo = ReturnType<typeof useLongConversationListDemo>;
type ApprovalPreviewDemo = ReturnType<typeof useApprovalPreviewDemo>;
type ToolCardPreviewDemo = ReturnType<typeof useToolCardPreviewDemo>;

const EMPTY_MODELS: DesktopSnapshot["config"]["models"] = [];
const EMPTY_MESSAGES: readonly ConversationMessageSnapshot[] = [];
const EMPTY_REWIND_WARNINGS: NonNullable<DesktopSnapshot["conversation"]["rewindWarnings"]> = [];

function createConversationMessagesStabilizer() {
  let committed: readonly ConversationMessageSnapshot[] = EMPTY_MESSAGES;
  return {
    stabilize(next: readonly ConversationMessageSnapshot[]) {
      return stabilizeConversationMessages(committed, next);
    },
    commit(next: readonly ConversationMessageSnapshot[]) {
      committed = next;
    },
  };
}

function createPendingAuxStabilizer() {
  let committed: PendingAssistantAux | undefined;
  return {
    stabilize(next: PendingAssistantAux | undefined) {
      return committed && next && jsonLikeEquals(committed, next) ? committed : next;
    },
    commit(next: PendingAssistantAux | undefined) {
      committed = next;
    },
  };
}

// Render items store indices. Process groups and worked ranges only need to know whether
// an assistant body is nonblank. A queued prompt can follow the streaming row.
function sameGroupingMessages(
  previous: readonly ConversationMessageSnapshot[],
  next: readonly ConversationMessageSnapshot[],
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  // Reject a streaming tool or the first body chunk before scanning the history.
  for (let index = next.length - 1; index >= 0; index--) {
    const before = previous[index];
    const after = next[index]!;
    if (before === after) continue;
    if (
      !after.pending ||
      !isAssistantBodyTextMessage(after) ||
      !isAssistantBodyTextMessage(before) ||
      !jsonLikeEquals({ ...before, content: after.content }, after)
    ) {
      return false;
    }
  }
  return true;
}

type GroupingInput = {
  sessionId: string;
  scopeKey: string;
  messages: readonly ConversationMessageSnapshot[];
  options: Parameters<typeof buildConversationRenderItems>[2];
};

function createConversationGrouping() {
  type Grouping = GroupingInput & { items: ReturnType<typeof buildConversationRenderItems> };
  let committed: Grouping | undefined;
  return {
    resolve(input: GroupingInput): Grouping {
      const { sessionId, scopeKey, messages, options } = input;
      const items =
        committed &&
        committed.sessionId === sessionId &&
        committed.scopeKey === scopeKey &&
        sameGroupingMessages(committed.messages, messages) &&
        jsonLikeEquals(committed.options, options)
          ? committed.items
          : buildConversationRenderItems(messages, scopeKey, options);
      return { ...input, items };
    },
    commit(next: Grouping) {
      committed = next;
    },
  };
}

// A post-tool placeholder can disappear before the next tool preview arrives. Treating that
// as a rewind would remount the group, losing its open state and restarting the shimmer.
function historyLengthForRemount(messages: readonly ConversationMessageSnapshot[]): number {
  let count = messages.length;
  while (messages[count - 1]?.queued) {
    count -= 1;
  }
  const tail = messages[count - 1];
  return tail?.role === "assistant" && tail.pending && !tail.tool && !tail.content.trim()
    ? count - 1
    : count;
}

function createRemountEpochTracker(initialCount: number) {
  let committedCount = initialCount;
  let committedEpoch = 0;
  return {
    resolve(nextCount: number): number {
      return nextCount < committedCount ? committedEpoch + 1 : committedEpoch;
    },
    commit(nextCount: number, nextEpoch: number) {
      committedCount = nextCount;
      committedEpoch = nextEpoch;
    },
  };
}

/** IPC snapshot data is all JSON-derived (no function / Date / circular references); undefined fields are treated as absent */
export function jsonLikeEquals(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) {
    return false;
  }
  if (aIsArray) {
    const arrayA = a as readonly unknown[];
    const arrayB = b as readonly unknown[];
    if (arrayA.length !== arrayB.length) {
      return false;
    }
    for (let index = 0; index < arrayA.length; index += 1) {
      if (!jsonLikeEquals(arrayA[index], arrayB[index])) {
        return false;
      }
    }
    return true;
  }
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  const keysA = Object.keys(recordA).filter((key) => recordA[key] !== undefined);
  const keysB = Object.keys(recordB).filter((key) => recordB[key] !== undefined);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!jsonLikeEquals(recordA[key], recordB[key])) {
      return false;
    }
  }
  return true;
}

/**
 * When a snapshot arrives over IPC, all message objects are new references; reuse the previous
 * deeply-equal message objects positionally (reuse the whole array when nothing changed), so
 * downstream reference-comparing memos (MessageCard etc.) only re-render the rows that actually
 * changed on streaming deltas.
 */
export function stabilizeConversationMessages(
  previous: readonly ConversationMessageSnapshot[],
  next: readonly ConversationMessageSnapshot[],
): readonly ConversationMessageSnapshot[] {
  if (previous === next) {
    return next;
  }
  let allReused = previous.length === next.length;
  const merged: ConversationMessageSnapshot[] = Array.from({ length: next.length });
  for (let index = 0; index < next.length; index += 1) {
    const prevMessage = previous[index];
    const nextMessage = next[index]!;
    if (prevMessage && jsonLikeEquals(prevMessage, nextMessage)) {
      merged[index] = prevMessage;
    } else {
      merged[index] = nextMessage;
      allReused = false;
    }
  }
  return allReused ? previous : merged;
}

export type UseConversationViewStateOptions = {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  subagentViewActive: boolean;
  subagentViewer: SubagentViewer;
  compactionDemo: CompactionDemo;
  compactionDemoActive?: boolean;
  longConversationListDemo: LongConversationListDemo;
  longConversationListDemoActive?: boolean;
  approvalPreviewDemo: ApprovalPreviewDemo;
  approvalPreviewDemoActive?: boolean;
  toolCardPreviewDemo: ToolCardPreviewDemo;
  toolCardPreviewDemoActive?: boolean;
  t: TFunction;
  language: string;
  /** When true, composer interrupt/send state follows this pane snapshot, not global runtime. */
  useIsolatedPane?: boolean;
  conversationAbortShortcutTargetRef?: ConversationAbortShortcutTargetRef;
};

export function useConversationViewState({
  runtime,
  snapshot,
  subagentViewActive,
  subagentViewer,
  compactionDemo,
  compactionDemoActive,
  longConversationListDemo,
  longConversationListDemoActive,
  approvalPreviewDemo,
  approvalPreviewDemoActive,
  toolCardPreviewDemo,
  toolCardPreviewDemoActive,
  t,
  useIsolatedPane = false,
  conversationAbortShortcutTargetRef,
}: UseConversationViewStateOptions) {
  const effectiveCompactionDemoActive = compactionDemoActive ?? compactionDemo.active;
  const effectiveLongConversationListDemoActive =
    longConversationListDemoActive ?? longConversationListDemo.active;
  const effectiveApprovalPreviewDemoActive =
    approvalPreviewDemoActive ?? approvalPreviewDemo.active;
  const effectiveToolCardPreviewDemoActive =
    toolCardPreviewDemoActive ?? toolCardPreviewDemo.active;
  const models = snapshot?.config.models ?? EMPTY_MODELS;
  const sessionId = snapshot?.activeSession?.sessionId ?? "";
  const workspace =
    runtime.pendingWorkspaceSwitches?.get(useIsolatedPane && sessionId ? sessionId : undefined) ??
    snapshot;
  const workspaceDisplayLabel = useMemo(
    () =>
      resolveWorkspaceDisplayLabel(
        workspace?.workspaceRoot ?? "",
        workspace?.workspaceBinding ?? "project",
        snapshot?.availableWorkspaces ?? [],
      ),
    [snapshot?.availableWorkspaces, workspace?.workspaceBinding, workspace?.workspaceRoot],
  );
  // Not memoized: a new thread can roll a new variant for the same draft session ID.
  const doodleText = resolveDoodle(
    t,
    resolveDoodleVariantForSession(sessionId, {
      includeWorkspaceVariants: workspaceDisplayLabel !== null,
    }),
    workspaceDisplayLabel,
  );

  const sessionMessages = snapshot?.conversation.messages ?? EMPTY_MESSAGES;
  const rawMessages = subagentViewActive
    ? (snapshot?.subagentViewer?.messages ?? EMPTY_MESSAGES)
    : effectiveLongConversationListDemoActive
      ? longConversationListDemo.messages
      : effectiveCompactionDemoActive
        ? compactionDemo.messages
        : sessionMessages;
  // Every poll snapshot rebuilds all objects; structural sharing against the last committed
  // snapshot keeps unchanged rows and arrays reference-stable without setState during render.
  const [messagesStabilizer] = useState(createConversationMessagesStabilizer);
  const messages = useMemo(
    () => messagesStabilizer.stabilize(reconcileConversationHistory(rawMessages)),
    [messagesStabilizer, rawMessages],
  );
  useLayoutEffect(() => {
    messagesStabilizer.commit(messages);
  }, [messages, messagesStabilizer]);
  const conversationListScopeKey = resolveConversationListScopeKey({
    subagentViewActive,
    subagentToolCallId: subagentViewer.toolCallId,
    compactionDemoActive: effectiveCompactionDemoActive,
    longConversationListDemoActive: effectiveLongConversationListDemoActive,
    approvalPreviewDemoActive: effectiveApprovalPreviewDemoActive,
    toolCardPreviewDemoActive: effectiveToolCardPreviewDemoActive,
  });
  const conversationViewKey = `${sessionId.trim() || "__no-session__"}:${conversationListScopeKey}`;
  const processGroupManualOpenKey = useCallback(
    (groupId: string) => `${conversationViewKey}:${groupId}`,
    [conversationViewKey],
  );
  const rawPendingAuxState = subagentViewActive
    ? snapshot?.subagentViewer?.pendingAuxState
    : effectiveCompactionDemoActive
      ? compactionDemo.pendingAuxState
      : snapshot?.conversation.pendingAuxState;
  const [pendingAuxStabilizer] = useState(createPendingAuxStabilizer);
  const conversationPendingAuxState = useMemo(
    () => pendingAuxStabilizer.stabilize(rawPendingAuxState),
    [pendingAuxStabilizer, rawPendingAuxState],
  );
  useLayoutEffect(() => {
    pendingAuxStabilizer.commit(conversationPendingAuxState);
  }, [conversationPendingAuxState, pendingAuxStabilizer]);

  const isTurnBusy = subagentViewActive
    ? snapshot?.subagentViewer?.status === "running"
    : !effectiveCompactionDemoActive &&
      !effectiveLongConversationListDemoActive &&
      snapshot?.conversation.isBusy === true;
  const pendingAuxKind = conversationPendingAuxState?.kind;
  const titles =
    rawMessages === sessionMessages ? snapshot?.conversation.processGroupTitles : undefined;
  const [grouping] = useState(createConversationGrouping);
  const groups = useMemo(
    () =>
      grouping.resolve({
        sessionId,
        scopeKey: conversationListScopeKey,
        messages,
        options: { isBusy: isTurnBusy, titles, pendingAuxKind },
      }),
    [conversationListScopeKey, grouping, isTurnBusy, messages, pendingAuxKind, sessionId, titles],
  );
  useLayoutEffect(() => {
    grouping.commit(groups);
  }, [grouping, groups]);
  const conversationRenderItems = groups.items;

  const historyLength = historyLengthForRemount(sessionMessages);
  const [remountEpochTracker] = useState(() => createRemountEpochTracker(historyLength));
  const conversationListRemountEpoch = remountEpochTracker.resolve(historyLength);
  useLayoutEffect(() => {
    remountEpochTracker.commit(historyLength, conversationListRemountEpoch);
  }, [conversationListRemountEpoch, historyLength, remountEpochTracker]);

  const [processGroupManualOpen, setProcessGroupManualOpen] = useState<Record<string, boolean>>({});
  const shouldPlayProcessSealAnimation = useProcessSealAnimationGate({
    conversationViewKey,
    renderItems: conversationRenderItems,
    subagentViewActive,
    compactionDemoActive: effectiveCompactionDemoActive,
    longConversationListDemoActive: effectiveLongConversationListDemoActive,
    isBusy: snapshot?.conversation.isBusy,
    busyAction: useIsolatedPane
      ? snapshot?.conversation.isBusy
        ? "send"
        : ""
      : runtime.busyAction,
    pendingAuxState: conversationPendingAuxState,
    sessionMessages,
    planResetKey: conversationListRemountEpoch,
  });

  const continueSource = messages.length === rawMessages.length ? messages : rawMessages;
  const turnContinue = useMemo(
    () =>
      effectiveCompactionDemoActive ||
      effectiveLongConversationListDemoActive ||
      effectiveApprovalPreviewDemoActive ||
      effectiveToolCardPreviewDemoActive ||
      subagentViewActive
        ? undefined
        : resolveTurnContinuePresentation(messages, conversationRenderItems, continueSource),
    [
      effectiveCompactionDemoActive,
      continueSource,
      conversationRenderItems,
      effectiveLongConversationListDemoActive,
      effectiveApprovalPreviewDemoActive,
      effectiveToolCardPreviewDemoActive,
      messages,
      subagentViewActive,
    ],
  );

  const rewindWarnings = snapshot?.conversation.rewindWarnings ?? EMPTY_REWIND_WARNINGS;
  const pendingApproval = snapshot?.conversation.pendingToolApproval;
  const showPendingApprovalInComposer = Boolean(
    pendingApproval &&
    (!subagentViewActive ||
      pendingApproval.subagentSessionId === snapshot?.subagentViewer?.sessionId),
  );

  // Re-measure pre-paint on hero ↔ bottom dock layout switches; a demo injecting messages while the session is still empty also counts as non-hero.
  const initialSendPending =
    runtime.isInitialSendPending?.(useIsolatedPane ? sessionId : undefined) === true;
  const composerLayoutHero = resolveEffectiveEmptySession({
    sessionMessageCount: initialSendPending ? 0 : sessionMessages.length,
    subagentViewActive,
    compactionDemoActive: effectiveCompactionDemoActive,
    longConversationListDemoActive: effectiveLongConversationListDemoActive,
    approvalPreviewDemoActive: effectiveApprovalPreviewDemoActive,
    toolCardPreviewDemoActive: effectiveToolCardPreviewDemoActive,
  });
  const { ref: composerDockRef, heightPx: composerDockHeightPx } =
    useElementBoxHeight<HTMLDivElement>(composerLayoutHero);
  const conversationScrollBedPaddingPx =
    composerDockHeightPx > 0
      ? Math.max(
          CONVERSATION_COMPOSER_SCROLL_BED_FALLBACK_PX,
          composerDockHeightPx + CONVERSATION_SCROLL_BED_EXTRA_PX,
        )
      : CONVERSATION_COMPOSER_SCROLL_BED_FALLBACK_PX;
  const [conversationScrollOccludeMaskStyle, setConversationScrollOccludeMaskStyle] = useState<
    CSSProperties | undefined
  >(undefined);
  const lastConversationScrollOccludeMaskKeyRef = useRef<string>("");
  const onConversationScrollOccludeMaskStyleChange = useCallback(
    (style: CSSProperties | undefined) => {
      const nextKey = typeof style?.maskImage === "string" ? style.maskImage : "";
      if (lastConversationScrollOccludeMaskKeyRef.current === nextKey) {
        return;
      }
      lastConversationScrollOccludeMaskKeyRef.current = nextKey;
      setConversationScrollOccludeMaskStyle(style);
    },
    [],
  );

  const panePendingQuestions = snapshot?.conversation.pendingQuestions ?? null;
  const pendingQuestions = useIsolatedPane ? panePendingQuestions : runtime.pendingQuestions;
  const showPendingQuestionsInComposer = useIsolatedPane
    ? Boolean(panePendingQuestions)
    : Boolean(pendingQuestions);

  const paneSendBusy =
    useIsolatedPane && Boolean(sessionId) && runtime.paneSendBusySessionId === sessionId;
  const conversationInterruptible = useIsolatedPane
    ? resolvePaneCanInterrupt(snapshot) && !paneSendBusy
    : runtime.summary.canInterrupt && !busyActionBlocksConversationAbort(runtime.busyAction);
  const continueBusy = useIsolatedPane
    ? resolvePaneComposerBusy(snapshot, paneSendBusy)
    : Boolean(runtime.busyAction) || snapshot?.conversation.isBusy === true;
  const conversationAbortShortcutEligibleRef = useRef(false);
  useLayoutEffect(() => {
    conversationAbortShortcutEligibleRef.current = conversationInterruptible;
  }, [conversationInterruptible]);

  const hasMultipleVisiblePanes = countVisiblePaneSessions(snapshot) > 1;
  useLayoutEffect(() => {
    if (!conversationAbortShortcutTargetRef || hasMultipleVisiblePanes) {
      return;
    }
    conversationAbortShortcutTargetRef.current = {
      eligible: conversationInterruptible,
    };
    return () => {
      if (!conversationAbortShortcutTargetRef.current.sessionId) {
        conversationAbortShortcutTargetRef.current = { eligible: false };
      }
    };
  }, [conversationInterruptible, conversationAbortShortcutTargetRef, hasMultipleVisiblePanes]);

  const closeSubagentViewer = subagentViewer.close;
  const subagentViewerToolCallId = subagentViewer.toolCallId;
  const previousSessionIdRef = useRef(sessionId);

  const hasSnapshotSubagentViewer = Boolean(snapshot?.subagentViewer);
  const missingSubagentViewer =
    subagentViewActive &&
    !hasSnapshotSubagentViewer &&
    !(
      subagentViewerToolCallId &&
      isSubagentToolCallPending(
        snapshot?.conversation.messages ?? EMPTY_MESSAGES,
        subagentViewerToolCallId,
      )
    );

  useEffect(() => {
    const sessionChanged = previousSessionIdRef.current !== sessionId;
    previousSessionIdRef.current = sessionId;
    if (!subagentViewActive) {
      return;
    }
    if (sessionChanged || missingSubagentViewer) {
      void closeSubagentViewer();
    }
  }, [closeSubagentViewer, missingSubagentViewer, sessionId, subagentViewActive]);

  const stopCompactionDemo = compactionDemo.stop;
  const stopLongConversationListDemo = longConversationListDemo.stop;
  const stopApprovalPreviewDemo = approvalPreviewDemo.stop;
  const stopToolCardPreviewDemo = toolCardPreviewDemo.stop;
  const openSubagentViewer = subagentViewer.open;

  const handleOpenSubagentViewer = useCallback(
    (toolCallId: string) => {
      stopCompactionDemo();
      stopLongConversationListDemo();
      stopApprovalPreviewDemo();
      stopToolCardPreviewDemo();
      void openSubagentViewer(toolCallId);
    },
    [
      stopCompactionDemo,
      stopLongConversationListDemo,
      stopApprovalPreviewDemo,
      stopToolCardPreviewDemo,
      openSubagentViewer,
    ],
  );

  return {
    models,
    sessionId,
    sessionMessages,
    messages,
    conversationListScopeKey,
    conversationRenderItems,
    conversationViewKey,
    processGroupManualOpenKey,
    conversationPendingAuxState,
    conversationListRemountEpoch,
    shouldPlayProcessSealAnimation,
    processGroupManualOpen,
    setProcessGroupManualOpen,
    turnContinue,
    rewindWarnings,
    pendingApproval,
    showPendingApprovalInComposer,
    composerDockRef,
    conversationScrollBedPaddingPx,
    conversationScrollOccludeMaskStyle,
    onConversationScrollOccludeMaskStyleChange,
    pendingQuestions,
    showPendingQuestionsInComposer,
    conversationInterruptible,
    continueBusy,
    conversationAbortShortcutEligibleRef,
    doodleText,
    handleOpenSubagentViewer,
  };
}
