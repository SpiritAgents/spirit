import { memo, useCallback, useEffect, useLayoutEffect } from "react";

import { ConversationView } from "@/components/conversation/conversation-view";
import { ComposerChipNavigateProvider } from "@/contexts/composer-chip-navigate-context";
import { useConversationSplit } from "@/contexts/conversation-split-context";
import { useFocusedPaneComposerStore } from "@/contexts/focused-pane-composer-context";
import { canBeginSideChat } from "@/lib/fork-eligibility";
import { findLastForkableAssistantMessageId } from "@/lib/fork-session-utils";
import { useConversationPaneController } from "@/hooks/useConversationPaneController";
import type { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import type { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import type { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import type { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useSubagentViewer } from "@/hooks/useSubagentViewer";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { PaneDropZone } from "@/lib/conversation-split-layout";
import type { DesktopSnapshot } from "@/types";
import type { TFunction } from "i18next";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;
type SubagentViewer = ReturnType<typeof useSubagentViewer>;
type CompactionDemo = ReturnType<typeof useCompactionUiDemo>;
type LongConversationListDemo = ReturnType<typeof useLongConversationListDemo>;
type ApprovalPreviewDemo = ReturnType<typeof useApprovalPreviewDemo>;
type ToolCardPreviewDemo = ReturnType<typeof useToolCardPreviewDemo>;
type WorkspaceTools = ReturnType<typeof useWorkspaceToolsController>;

export type ConversationPaneHostProps = {
  runtime: DesktopRuntime;
  baseSnapshot: DesktopSnapshot | null;
  sessionId: string;
  paneId: string;
  isFocused: boolean;
  isAnchorPane: boolean;
  isThreadSidebarAnchorPane: boolean;
  useIsolatedPane: boolean;
  splitPaneCount: number;
  onFocusPane: () => void;
  onSideChat: () => void;
  onSplit: () => void;
  onSplitVertical: () => void;
  onClosePane: () => void;
  showClosePane: boolean;
  useTranslucency: boolean;
  subagentViewActive: boolean;
  subagentViewer: SubagentViewer;
  compactionDemo: CompactionDemo;
  longConversationListDemo: LongConversationListDemo;
  approvalPreviewDemo: ApprovalPreviewDemo;
  toolCardPreviewDemo: ToolCardPreviewDemo;
  newThreadBusy: boolean;
  onNewThread?: () => void;
  deleteSessionBusy?: boolean;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  renameSessionBusy?: boolean;
  onRenameSession?: (sessionId: string, displayName: string) => void | Promise<void>;
  onTogglePinSession?: (sessionId: string, pinned: boolean) => void | Promise<void>;
  workspaceTools: WorkspaceTools;

  onCompactionDemoStop: () => void;
  onLongConversationListDemoStop: () => void;
  onApprovalPreviewDemoStop: () => void;
  onToolCardPreviewDemoStop: () => void;
  paneReorderEnabled: boolean;
  onPaneDragStart?: (paneId: string) => void;
  onPaneDragLeave?: () => void;
  onPaneDrop?: (targetPaneId: string, zone: PaneDropZone) => void;
  onSidebarSessionDrop?: (
    targetPaneId: string,
    zone: import("@/lib/conversation-split-layout").PaneRepositionZone,
  ) => void;
  paneDropOverlayActive: boolean;
  paneDragSourcePaneId: string | null;
  sidebarSessionDragActive: boolean;
  t: TFunction;
  language: string;
};

export const ConversationPaneHost = memo(function ConversationPaneHost({
  sessionId,
  paneId,
  isFocused,
  isAnchorPane,
  isThreadSidebarAnchorPane,
  useIsolatedPane,
  splitPaneCount,
  onFocusPane,
  onSideChat,
  onSplit,
  onSplitVertical,
  onClosePane,
  showClosePane,
  useTranslucency,
  paneReorderEnabled,
  onPaneDragStart,
  onPaneDragLeave,
  onPaneDrop,
  onSidebarSessionDrop,
  paneDropOverlayActive,
  paneDragSourcePaneId,
  sidebarSessionDragActive,
  ...controllerInput
}: ConversationPaneHostProps) {
  const split = useConversationSplit();
  const focusedPaneComposerStore = useFocusedPaneComposerStore();
  const pane = useConversationPaneController({
    ...controllerInput,
    onBeginSideChat: onSideChat,
    sessionId,
    isFocused,
    isAnchorPane,
    useIsolatedPane,
    splitPaneCount,
    conversationAbortShortcutTargetRef: split.conversationAbortShortcutTargetRef ?? undefined,
  });

  const registerPaneComposerInsert = split.registerPaneComposerInsert;
  const registerPaneComposerControls = split.registerPaneComposerControls;

  // Register this Pane's composer capabilities by paneId unconditionally; readers pick by focusedPaneId,
  // non-focused Panes never write, so sibling effect execution order no longer affects the result
  useEffect(() => {
    registerPaneComposerInsert(paneId, pane.composerInsertHandlers);
    return () => {
      registerPaneComposerInsert(paneId, null);
    };
  }, [paneId, pane.composerInsertHandlers, registerPaneComposerInsert]);

  useEffect(() => {
    registerPaneComposerControls(paneId, pane.composerControls);
    return () => {
      registerPaneComposerControls(paneId, null);
    };
  }, [paneId, pane.composerControls, registerPaneComposerControls]);

  // Publish live composer state for the currently focused pane so the fullscreen workspace tools
  // floating composer stays bound to the exact same single source of truth.
  useLayoutEffect(() => {
    if (!focusedPaneComposerStore || !isFocused) {
      return;
    }
    focusedPaneComposerStore.publishFocusedBinding({
      paneId,
      sessionId,
      snapshot: pane.paneSnapshot,
      baseSnapshot: controllerInput.baseSnapshot,
      runtime: controllerInput.runtime,
      workspaceTools: controllerInput.workspaceTools,
      activeSessionReadOnly: pane.list.activeSessionReadOnly,
      composerDock: pane.composerDock,
      onPaneKeyDown: pane.onPaneKeyDown,
    });
  }, [
    controllerInput.baseSnapshot,
    controllerInput.runtime,
    controllerInput.workspaceTools,
    focusedPaneComposerStore,
    isFocused,
    pane.composerDock,
    pane.list.activeSessionReadOnly,
    pane.onPaneKeyDown,
    pane.paneSnapshot,
    paneId,
    sessionId,
  ]);

  useLayoutEffect(() => {
    if (!focusedPaneComposerStore) {
      return;
    }
    if (!isFocused) {
      focusedPaneComposerStore.clearFocusedBinding(paneId);
      return;
    }
    return () => {
      focusedPaneComposerStore.clearFocusedBinding(paneId);
    };
  }, [focusedPaneComposerStore, isFocused, paneId]);
  const handleDeleteSession = useCallback(
    async (targetSessionId: string) => {
      if (splitPaneCount > 1) {
        if (controllerInput.runtime.apiReady) {
          await controllerInput.runtime.deleteSession(targetSessionId);
        }
        return;
      }
      if (controllerInput.onDeleteSession) {
        await controllerInput.onDeleteSession(targetSessionId);
      }
    },
    [controllerInput, splitPaneCount],
  );
  const handleDeleteSessionOverlayClosed = useCallback(() => {
    if (splitPaneCount > 1) {
      void split.collapsePaneLayoutById(paneId);
    }
  }, [paneId, split, splitPaneCount]);

  const handleRenameSession = useCallback(
    async (targetSessionId: string, displayName: string) => {
      if (controllerInput.onRenameSession) {
        await controllerInput.onRenameSession(targetSessionId, displayName);
      }
    },
    [controllerInput],
  );

  const handleTogglePinSession = useCallback(
    async (targetSessionId: string, pinned: boolean) => {
      if (controllerInput.onTogglePinSession) {
        await controllerInput.onTogglePinSession(targetSessionId, pinned);
      }
    },
    [controllerInput],
  );

  const handleOpenMcpAppExternalUrl = useCallback(
    async (url: string) => {
      if (controllerInput.runtime.hostKind === "electron") {
        controllerInput.workspaceTools.openWorkspaceUrl(url);
        return;
      }
      const handled = await controllerInput.runtime.openExtensionLink({ url });
      if (!handled && typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [controllerInput.runtime, controllerInput.workspaceTools],
  );

  const sessionPinned = controllerInput.runtime.sessions.some(
    (session) => session.sessionId === sessionId && typeof session.pinnedAtUnixMs === "number",
  );

  const showSideChat =
    !pane.paneIsEmptySession &&
    Boolean(findLastForkableAssistantMessageId(pane.paneSnapshot?.conversation.messages ?? [])) &&
    canBeginSideChat({
      conversationBusy: pane.paneSnapshot?.conversation.isBusy === true,
      activeSessionReadOnly: pane.paneSnapshot?.activeSession?.readOnly === true,
      forkBusy: controllerInput.runtime.busyAction === "fork",
      sideChatBusy: controllerInput.runtime.busyAction === "side-chat",
      hasForkableAssistantMessage: true,
    });
  const isSideChatPane = pane.paneSnapshot?.activeSession?.sideChat === true;

  return (
    <ComposerChipNavigateProvider
      runtime={controllerInput.runtime}
      snapshot={pane.paneSnapshot}
      baseSnapshot={controllerInput.baseSnapshot}
      workspaceTools={controllerInput.workspaceTools}
      paneId={paneId}
      paneSessionId={sessionId}
    >
      <ConversationView
        useTranslucency={useTranslucency}
        snapshot={pane.paneSnapshot}
        isEmptySession={pane.paneIsEmptySession}
        paneContentStatus={pane.paneContentStatus}
        showComposerDock
        showThreadSidebarToggle={splitPaneCount <= 1 || isThreadSidebarAnchorPane}
        showWorkspaceToggle={isAnchorPane}
        showSplitMenu
        showSideChat={showSideChat}
        sessionTitleSuffix={isSideChatPane ? controllerInput.t("app.sideChat") : null}
        showClosePane={showClosePane}
        onSideChat={onSideChat}
        onSplit={onSplit}
        onSplitVertical={onSplitVertical}
        onClosePane={onClosePane}
        paneId={paneId}
        onPaneFocus={onFocusPane}
        onPaneDragStart={paneReorderEnabled ? onPaneDragStart : undefined}
        onPaneDragLeave={paneReorderEnabled ? onPaneDragLeave : undefined}
        onPaneDrop={paneReorderEnabled ? onPaneDrop : undefined}
        onSidebarSessionDrop={onSidebarSessionDrop}
        paneDropOverlayActive={paneDropOverlayActive}
        paneDragSourcePaneId={paneDragSourcePaneId}
        sidebarSessionDragActive={sidebarSessionDragActive}
        subagentViewActive={pane.subagentViewActive}
        onExitSubagentViewer={pane.onExitSubagentViewer}
        onNewThread={controllerInput.onNewThread}
        newThreadBusy={controllerInput.newThreadBusy}
        showDeleteSession={!pane.paneIsEmptySession && Boolean(controllerInput.onDeleteSession)}
        deleteSessionId={sessionId}
        deleteSessionDisplayName={pane.paneSnapshot?.activeSession?.displayName ?? null}
        deleteSessionBusy={controllerInput.deleteSessionBusy}
        conversationBusy={pane.paneSnapshot?.conversation.isBusy === true}
        onDeleteSession={handleDeleteSession}
        onDeleteSessionOverlayClosed={handleDeleteSessionOverlayClosed}
        showRenameSession={
          !isSideChatPane && !pane.paneIsEmptySession && Boolean(controllerInput.onRenameSession)
        }
        renameSessionId={sessionId}
        renameSessionDisplayName={pane.paneSnapshot?.activeSession?.displayName ?? null}
        renameSessionBusy={controllerInput.renameSessionBusy}
        onRenameSession={handleRenameSession}
        sessionPinned={sessionPinned}
        onTogglePinSession={controllerInput.onTogglePinSession ? handleTogglePinSession : undefined}
        compactionDemoActive={pane.compactionDemoActive}
        onCompactionDemoStop={controllerInput.onCompactionDemoStop}
        longConversationListDemoActive={pane.longConversationListDemoActive}
        onLongConversationListDemoStop={controllerInput.onLongConversationListDemoStop}
        longConversationListDemoStats={controllerInput.longConversationListDemo.stats}
        approvalPreviewDemoActive={pane.approvalPreviewDemoActive}
        onApprovalPreviewDemoStop={controllerInput.onApprovalPreviewDemoStop}
        approvalPreviewDemoApprovals={pane.approvalPreviewDemoApprovals}
        toolCardPreviewDemoActive={pane.toolCardPreviewDemoActive}
        onToolCardPreviewDemoStop={controllerInput.onToolCardPreviewDemoStop}
        toolCardPreviewDemoTools={pane.toolCardPreviewDemoTools}
        onPaneKeyDown={pane.onPaneKeyDown}
        rewindDraft={pane.rewindDraft}
        onRewindDraftClear={pane.onRewindDraftClear}
        conversationScrollBedPaddingPx={pane.conversationScrollBedPaddingPx}
        conversationScrollOccludeMaskStyle={pane.conversationScrollOccludeMaskStyle}
        list={pane.list}
        composerDock={pane.composerDock}
        branchCheckout={pane.branchCheckout}
        onOpenMcpAppExternalUrl={handleOpenMcpAppExternalUrl}
      />
    </ComposerChipNavigateProvider>
  );
});
