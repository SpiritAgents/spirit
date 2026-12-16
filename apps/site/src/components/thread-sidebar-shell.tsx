import { ThreadSidebarShell as SharedThreadSidebarShell } from "@spiritagent/ui/chrome/thread-sidebar-shell";
import type { ReactNode } from "react";

import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useTranslation } from "@/lib/desktop-preview-i18n";
import { writeThreadSidebarWidthPx } from "@/lib/layout-prefs";

export type ThreadSidebarShellProps = {
  minWidthPx?: number;
  maxWidthPx?: number;
  onResizingChange?: (resizing: boolean) => void;
  useTranslucency?: boolean;
  useContentTranslucency?: boolean;
  children: ReactNode;
  className?: string;
};

export function ThreadSidebarShell({
  minWidthPx,
  maxWidthPx,
  onResizingChange,
  useTranslucency = false,
  useContentTranslucency = false,
  children,
  className,
}: ThreadSidebarShellProps) {
  const { t } = useTranslation();
  const { open, widthPx, setWidthPx } = useThreadSidebarChrome();

  return (
    <SharedThreadSidebarShell
      open={open}
      widthPx={widthPx}
      onWidthChange={setWidthPx}
      onWidthCommit={writeThreadSidebarWidthPx}
      onResizingChange={onResizingChange}
      resizeAriaLabel={t("threadSidebar.resizeWidth")}
      minWidthPx={minWidthPx}
      maxWidthPx={maxWidthPx}
      useTranslucency={useTranslucency}
      useContentTranslucency={useContentTranslucency}
      className={className}
    >
      {children}
    </SharedThreadSidebarShell>
  );
}
