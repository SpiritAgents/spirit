import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ThreadSidebarShell as SharedThreadSidebarShell } from "@spiritagent/ui/chrome/thread-sidebar-shell";

import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { writeThreadSidebarWidthPx } from "@/lib/layout-prefs";

export type ThreadSidebarShellProps = {
  minWidthPx?: number;
  maxWidthPx?: number;
  useTranslucency?: boolean;
  /** All-mode content tint; when false with native material on, the split uses the stronger Sidebar-only line. */
  useContentTranslucency?: boolean;
  children: ReactNode;
  className?: string;
};

export function ThreadSidebarShell({
  minWidthPx,
  maxWidthPx,
  useTranslucency = false,
  useContentTranslucency = false,
  children,
  className,
}: ThreadSidebarShellProps) {
  const { t } = useTranslation();
  const { open, widthPx, setWidthPx, setResizing } = useThreadSidebarChrome();

  return (
    <SharedThreadSidebarShell
      open={open}
      widthPx={widthPx}
      onWidthChange={setWidthPx}
      onWidthCommit={writeThreadSidebarWidthPx}
      onResizingChange={setResizing}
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
