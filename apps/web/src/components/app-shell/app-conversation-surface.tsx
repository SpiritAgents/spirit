import type { TFunction } from "i18next";

import { ConversationPaneHost } from "@/components/conversation/conversation-pane-host";
import { ConversationSplitRoot } from "@/components/conversation/conversation-split-root";
import { ConversationWorkspaceToolsDock } from "@/components/conversation/conversation-workspace-tools-dock";
import type { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import type { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import type { useComposerController } from "@/hooks/useComposerController";
import type { useConversationViewState } from "@/hooks/useConversationViewState";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import type { useSubagentViewer } from "@/hooks/useSubagentViewer";
import type { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import { desktopTranslucencyTintInnerClass } from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export interface AppConversationSurfaceProps {
  useContentTranslucency: boolean;
  hidden: boolean;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  conversation: ReturnType<typeof useConversationViewState>;
  composer: ReturnType<typeof useComposerController>;
  workspaceTools: ReturnType<typeof useWorkspaceToolsController>;
  subagentViewActive: boolean;
  subagentViewer: ReturnType<typeof useSubagentViewer>;
  compactionDemo: ReturnType<typeof useCompactionUiDemo>;
  longConversationListDemo: ReturnType<typeof useLongConversationListDemo>;
  approvalPreviewDemo: ReturnType<typeof useApprovalPreviewDemo>;
  toolCardPreviewDemo: ReturnType<typeof useToolCardPreviewDemo>;
  newThreadBusy: boolean;
  sessionMutationBusy: boolean;
  onNewThread: () => void;
  t: TFunction;
  language: string;
}

export function AppConversationSurface({
  useContentTranslucency,
  hidden,
  runtime,
  snapshot,
  conversation,
  composer,
  workspaceTools,
  subagentViewActive,
  subagentViewer,
  compactionDemo,
  longConversationListDemo,
  approvalPreviewDemo,
  toolCardPreviewDemo,
  newThreadBusy,
  sessionMutationBusy,
  onNewThread,
  t,
  language,
}: AppConversationSurfaceProps) {
  return (
    <div
      data-spirit-surface="conversation-surface"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
        desktopTranslucencyTintInnerClass(useContentTranslucency),
        hidden && "hidden",
      )}
      aria-hidden={hidden}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
        <div
          data-spirit-surface="conversation-main-column"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <ConversationSplitRoot
            useTranslucency={useContentTranslucency}
            renderPane={(pane) => (
              <ConversationPaneHost
                key={pane.paneId}
                runtime={runtime}
                baseSnapshot={snapshot}
                sessionId={pane.sessionId}
                paneId={pane.paneId}
                isFocused={pane.isFocused}
                isAnchorPane={pane.isAnchorPane}
                isThreadSidebarAnchorPane={pane.isThreadSidebarAnchorPane}
                useIsolatedPane={pane.useIsolatedPane}
                splitPaneCount={pane.splitPaneCount}
                onFocusPane={pane.onFocusPane}
                onSideChat={pane.onSideChat}
                onSplit={pane.onSplit}
                onSplitVertical={pane.onSplitVertical}
                onClosePane={pane.onClosePane}
                showClosePane={pane.showClosePane}
                paneReorderEnabled={pane.paneReorderEnabled}
                onPaneDragStart={pane.onPaneDragStart}
                onPaneDragLeave={pane.onPaneDragLeave}
                onPaneDrop={pane.onPaneDrop}
                onSidebarSessionDrop={pane.onSidebarSessionDrop}
                paneDropOverlayActive={pane.paneDropOverlayActive}
                paneDragSourcePaneId={pane.paneDragSourcePaneId}
                sidebarSessionDragActive={pane.sidebarSessionDragActive}
                useTranslucency={useContentTranslucency}
                subagentViewActive={subagentViewActive}
                subagentViewer={subagentViewer}
                compactionDemo={compactionDemo}
                longConversationListDemo={longConversationListDemo}
                approvalPreviewDemo={approvalPreviewDemo}
                toolCardPreviewDemo={toolCardPreviewDemo}
                newThreadBusy={newThreadBusy}
                onNewThread={onNewThread}
                deleteSessionBusy={sessionMutationBusy}
                onDeleteSession={(sessionId) => runtime.deleteSession(sessionId)}
                renameSessionBusy={sessionMutationBusy}
                onRenameSession={(sessionId, displayName) =>
                  runtime.renameSession(sessionId, displayName)
                }
                onTogglePinSession={(sessionId, pinned) =>
                  runtime.setSessionPinned(sessionId, pinned)
                }
                workspaceTools={workspaceTools}
                onCompactionDemoStop={compactionDemo.stop}
                onLongConversationListDemoStop={longConversationListDemo.stop}
                onApprovalPreviewDemoStop={approvalPreviewDemo.stop}
                onToolCardPreviewDemoStop={toolCardPreviewDemo.stop}
                t={t}
                language={language}
              />
            )}
          />
        </div>
        <ConversationWorkspaceToolsDock
          useTranslucency={useContentTranslucency}
          snapshot={snapshot}
          runtime={runtime}
          conversation={conversation}
          composer={composer}
          workspaceTools={workspaceTools}
        />
      </div>
    </div>
  );
}
