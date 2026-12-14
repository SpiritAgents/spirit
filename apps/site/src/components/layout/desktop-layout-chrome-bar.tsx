import { DesktopLayoutChromeBar as SharedDesktopLayoutChromeBar } from "@spiritagent/ui/chrome/desktop-layout-chrome-bar";
import { cn } from "@spiritagent/ui/cn";

import {
  NewThreadShortcutKbd,
  ThreadSidebarShortcutKbd,
  WorkspaceToolsShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { SessionChromeBreadcrumb } from "@/components/session-chrome-breadcrumb";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useTranslation } from "@/lib/desktop-preview-i18n";
import { desktopTranslucencyTintClass } from "@/lib/desktop-translucency-surface";

export function DesktopLayoutChromeBar({
  useTranslucency,
  baseToneClassName,
  threadSidebarPanelId,
  workspaceToolsPanelId,
  showWorkspaceToggle,
  workspaceToolsOpen = false,
  onToggleWorkspaceTools,
  sessionTitle,
  subagentPromptText,
  onExitSubagentViewer,
  onNewThread,
  newThreadBusy = false,
}: {
  useTranslucency: boolean;
  baseToneClassName?: string;
  threadSidebarPanelId?: string;
  workspaceToolsPanelId?: string;
  showWorkspaceToggle: boolean;
  workspaceToolsOpen?: boolean;
  onToggleWorkspaceTools?: () => void;
  sessionTitle?: string | null;
  subagentPromptText?: string | null;
  onExitSubagentViewer?: () => void;
  onNewThread?: () => void;
  newThreadBusy?: boolean;
}) {
  const { t } = useTranslation();
  const { open: threadSidebarOpen, toggle: onToggleThreadSidebar } = useThreadSidebarChrome();
  const trimmedSessionTitle = sessionTitle?.trim() ?? "";
  const sidebarToggleLabel = threadSidebarOpen ? t("app.hideSidebar") : t("app.showSidebar");
  const workspaceToggleLabel = workspaceToolsOpen ? t("app.collapseTools") : t("app.expandTools");

  return (
    <SharedDesktopLayoutChromeBar
      toolbarAriaLabel={t("app.sidebarAndTools")}
      threadSidebarOpen={threadSidebarOpen}
      threadSidebarPanelId={threadSidebarPanelId}
      onToggleThreadSidebar={onToggleThreadSidebar}
      sidebarToggleAriaLabel={sidebarToggleLabel}
      sidebarToggleTooltipContent={
        <>
          {sidebarToggleLabel} <ThreadSidebarShortcutKbd />
        </>
      }
      onNewThread={onNewThread}
      newThreadBusy={newThreadBusy}
      newThreadAriaLabel={t("threadSidebar.newThread")}
      newThreadTooltipContent={
        <>
          {t("threadSidebar.newThread")} <NewThreadShortcutKbd />
        </>
      }
      breadcrumb={
        trimmedSessionTitle ? (
          <SessionChromeBreadcrumb
            sessionTitle={trimmedSessionTitle}
            subagentPromptText={subagentPromptText}
            onExitSubagentViewer={onExitSubagentViewer}
          />
        ) : null
      }
      showWorkspaceToggle={showWorkspaceToggle}
      workspaceToolsOpen={workspaceToolsOpen}
      workspaceToolsPanelId={workspaceToolsPanelId}
      onToggleWorkspaceTools={onToggleWorkspaceTools}
      workspaceToggleAriaLabel={workspaceToggleLabel}
      workspaceToggleTooltipContent={
        <>
          {workspaceToggleLabel} <WorkspaceToolsShortcutKbd />
        </>
      }
      className={cn(
        "px-1.5",
        useTranslucency
          ? desktopTranslucencyTintClass(useTranslucency)
          : (baseToneClassName ?? "bg-background dark:bg-[#0a0a0a]"),
      )}
    />
  );
}
