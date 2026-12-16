import { ThreadSidebarToggleButton as SharedThreadSidebarToggleButton } from "@spiritagent/ui/chrome/thread-sidebar-toggle-button";
import { useTranslation } from "react-i18next";

import { ThreadSidebarShortcutKbd } from "@/components/layout/desktop-shortcut-kbds";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { isMacDesktopPlatform } from "@/lib/desktop-shell";

export function ThreadSidebarToggleButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { open: threadSidebarOpen, toggle: onToggleThreadSidebar } = useThreadSidebarChrome();
  const label = threadSidebarOpen ? t("app.hideSidebar") : t("app.showSidebar");
  const tooltipAlign = threadSidebarOpen || isMacDesktopPlatform() ? "center" : "start";

  return (
    <SharedThreadSidebarToggleButton
      open={threadSidebarOpen}
      onToggle={onToggleThreadSidebar}
      panelId="thread-sidebar-panel"
      ariaLabel={label}
      tooltipContent={
        <>
          {label} <ThreadSidebarShortcutKbd />
        </>
      }
      tooltipAlign={tooltipAlign}
      className={className}
    />
  );
}
