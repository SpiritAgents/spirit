import { memo, useCallback, useLayoutEffect, useRef } from "react";

import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { useConversationSplit } from "@/contexts/conversation-split-context";
import {
  useWorkspaceToolsChromeFullScreen,
  useWorkspaceToolsChromeWidthFlight,
} from "@/contexts/workspace-tools-chrome-context";
import type { useComposerController } from "@/hooks/useComposerController";
import type { useConversationViewState } from "@/hooks/useConversationViewState";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import { useFocusedPaneComposerInsertCallbacks } from "@/lib/focused-pane-composer-insert";
import type { DesktopSnapshot } from "@/types";
import { cn } from "@/lib/utils";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;
type ConversationViewState = ReturnType<typeof useConversationViewState>;
type ComposerController = ReturnType<typeof useComposerController>;
type WorkspaceToolsController = ReturnType<typeof useWorkspaceToolsController>;

const EMPTY_EXTENSIONS_LIST: DesktopSnapshot["extensionsList"] = [];
const EMPTY_PLAN: DesktopSnapshot["plan"] = { path: "", exists: false };

export type ConversationWorkspaceToolsDockProps = {
  useTranslucency: boolean;
  snapshot: DesktopSnapshot | null;
  runtime: DesktopRuntime;
  conversation: ConversationViewState;
  composer: ComposerController;
  workspaceTools: WorkspaceToolsController;
};

/** App-level workspace tools panel; spans the full conversation split area (not a single pane). */
export const ConversationWorkspaceToolsDock = memo(function ConversationWorkspaceToolsDock({
  useTranslucency,
  snapshot,
  runtime,
  conversation,
  composer,
  workspaceTools,
}: ConversationWorkspaceToolsDockProps) {
  const split = useConversationSplit();
  const fullScreen = useWorkspaceToolsChromeFullScreen();
  const widthFlight = useWorkspaceToolsChromeWidthFlight();
  const composerInsert = useFocusedPaneComposerInsertCallbacks(split.getFocusedPaneComposerInsert, {
    handleBrowserElementPicked: composer.handleBrowserElementPicked,
    handlePrDiffAddToThread: composer.handlePrDiffAddToThread,
    handleGitCommitAddToThread: composer.handleGitCommitAddToThread,
    handleTerminalAddToThread: composer.handleTerminalAddToThread,
    handleFileSnippetAddToThread: composer.handleFileSnippetAddToThread,
    handleWorkspaceFileAddToThread: composer.handleWorkspaceFileAddToThread,
    handleMessageQuoteAddToThread: composer.handleMessageQuoteAddToThread,
  });

  const handleComposerAgentModeChangeRef = useRef(composer.handleComposerAgentModeChange);
  const submitStartImplementingRef = useRef(runtime.submitStartImplementing);
  useLayoutEffect(() => {
    handleComposerAgentModeChangeRef.current = composer.handleComposerAgentModeChange;
    submitStartImplementingRef.current = runtime.submitStartImplementing;
  });

  const handleStartImplementing = useCallback(() => {
    handleComposerAgentModeChangeRef.current("agent");
    void submitStartImplementingRef.current();
  }, []);

  // Settled full screen: the wrapper (the conversation row's direct flex item) takes the full row
  // width so the shell's 100% resolves against a definite containing block and the conversation
  // column is squeezed to 0. Mid-flight the wrapper stays content-sized to track the shell's
  // animating px width.
  const wrapperFullWidth = fullScreen && widthFlight === null;
  return (
    <div
      data-spirit-surface="workspace-dock"
      className={cn("flex min-h-0 shrink-0", wrapperFullWidth && "w-full")}
    >
      <WorkspaceToolsDock
        useTranslucency={useTranslucency}
        workspaceRoot={snapshot?.workspaceRoot ?? ""}
        sessionKey={snapshot?.activeSession?.sessionId ?? ""}
        extensionsList={snapshot?.extensionsList ?? EMPTY_EXTENSIONS_LIST}
        onExtensionTabRequest={runtime.invokeExtensionTabRequest}
        onExtensionTabChrome={runtime.setExtensionTabChrome}
        subscribeExtensionTabEvents={runtime.subscribeExtensionTabEvents}
        onExtensionWebView={runtime.invokeExtensionWebView}
        subscribeExtensionWebViewEvents={runtime.subscribeExtensionWebViewEvents}
        listExplorerChildren={runtime.listWorkspaceExplorerChildren}
        readWorkspaceTextFile={runtime.readWorkspaceTextFile}
        writeWorkspaceTextFile={runtime.writeWorkspaceTextFile}
        readHostTextFile={runtime.readHostTextFile}
        writeHostTextFile={runtime.writeHostTextFile}
        readManagedImagePreviewDataUrl={runtime.readManagedImagePreviewDataUrl}
        readLocalImagePreviewDataUrl={runtime.readLocalImagePreviewDataUrl}
        readLocalVideoPreviewUrl={runtime.readLocalVideoPreviewUrl}
        plan={snapshot?.plan ?? EMPTY_PLAN}
        onStartImplementing={handleStartImplementing}
        startImplementingDisabled={
          conversation.startImplementingDisabled || !snapshot?.plan?.exists
        }
        autoRevealPlanNonce={workspaceTools.workspaceFilesPlanRevealNonce}
        planRevealTabId={workspaceTools.workspaceFilesPlanRevealTargetId}
        autoRevealFileNonce={workspaceTools.workspaceFileRevealNonce}
        fileRevealTabId={workspaceTools.workspaceFileRevealTargetId}
        fileRevealPath={workspaceTools.workspaceFileRevealPath}
        fileRevealAbsolutePath={workspaceTools.workspaceFileRevealAbsolutePath}
        fileRevealScope={workspaceTools.workspaceFileRevealScope}
        fileRevealViewMode={workspaceTools.workspaceFileRevealViewMode}
        fileRevealDirectoryOnly={workspaceTools.workspaceFileRevealDirectoryOnly}
        fileRevealLine={workspaceTools.workspaceFileRevealLine}
        fileRevealColumn={workspaceTools.workspaceFileRevealColumn}
        searchWorkspaceContent={runtime.searchWorkspaceContent}
        onOpenWorkspaceFile={workspaceTools.openWorkspaceFile}
        onOpenWorkspaceFileInNewTab={workspaceTools.openWorkspaceFileInNewTab}
        tabs={workspaceTools.workspaceToolTabs}
        activeTabId={workspaceTools.activeWorkspaceToolTabId}
        onTabsChange={workspaceTools.setWorkspaceToolTabs}
        onActiveTabIdChange={workspaceTools.setActiveWorkspaceToolTabId}
        onBrowserElementPicked={composerInsert.handleBrowserElementPicked}
        onPrDiffAddToThread={composerInsert.handlePrDiffAddToThread}
        onTerminalAddToThread={composerInsert.handleTerminalAddToThread}
        onFileSnippetAddToThread={composerInsert.handleFileSnippetAddToThread}
        onWorkspaceFileAddToThread={composerInsert.handleWorkspaceFileAddToThread}
        onGitCommitAddToThread={composerInsert.handleGitCommitAddToThread}
        browserTabEnabled={workspaceTools.browserTabEnabled}
        codeCompletionEnabled={snapshot?.codeCompletion?.userEnabled !== false}
        widthRatio={workspaceTools.workspaceToolsWidthRatio}
        onWidthRatioChange={workspaceTools.setWorkspaceToolsWidthRatio}
        gitSnapshot={snapshot?.git}
        workspaceContentInvalidation={snapshot?.workspaceContentInvalidation}
        gitChipBusy={composer.gitChipBusy}
        readGitWorkingTree={runtime.readGitWorkingTree}
        readGitHistory={runtime.readGitHistory}
        readGitCommitMessage={runtime.readGitCommitMessage}
        submitGitChip={runtime.submitGitChip}
      />
    </div>
  );
});
