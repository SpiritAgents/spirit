import { useCallback, useEffect, type ReactNode, type TransitionEvent } from "react";
import { useTranslation } from "react-i18next";
import { ThreadSidebarShell as SharedThreadSidebarShell } from "@spiritagent/ui/chrome/thread-sidebar-shell";
import { DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS } from "@spiritagent/ui/chrome/chrome-tokens";
import { cn } from "@spiritagent/ui/cn";

import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useIsRtl } from "@/lib/direction";
import { writeThreadSidebarWidthPx } from "@/lib/layout-prefs";
import { overlaySidebarTranslucencyMaskStyle } from "@/lib/mask-styles";
import { prefersReducedMotion } from "@/lib/reduce-motion";

/** Slightly longer than SharedThreadSidebarShell's 300ms width collapse transition. */
const DOCKED_AUTO_COLLAPSE_SETTLE_FALLBACK_MS = 360;

const HIGHER_LAYER_OVERLAY_SELECTOR = [
  '[data-slot="dialog-content"][data-state="open"]',
  '[data-slot="alert-dialog-content"][data-state="open"]',
  '[data-slot="dropdown-menu-content"][data-state="open"]',
  '[data-slot="context-menu-content"][data-state="open"]',
  '[data-slot="popover-content"][data-state="open"]',
  '[data-slot="select-content"][data-state="open"]',
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
].join(", ");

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
  const isRtl = useIsRtl();
  const {
    open,
    effectiveWidthPx,
    dockedMaxWidthPx,
    overlayMode,
    dockedAutoCollapsing,
    overlayWidth,
    finishDockedAutoCollapse,
    setWidthPx,
    setResizing,
    closeSidebar,
  } = useThreadSidebarChrome();

  useEffect(() => {
    if (!dockedAutoCollapsing) {
      return;
    }
    if (prefersReducedMotion()) {
      finishDockedAutoCollapse();
      return;
    }
    const timer = window.setTimeout(
      finishDockedAutoCollapse,
      DOCKED_AUTO_COLLAPSE_SETTLE_FALLBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [dockedAutoCollapsing, finishDockedAutoCollapse]);

  const handleDockedTransitionEnd = useCallback(
    (event: TransitionEvent<HTMLDivElement>) => {
      if (
        dockedAutoCollapsing &&
        event.target === event.currentTarget &&
        event.propertyName === "width"
      ) {
        finishDockedAutoCollapse();
      }
    },
    [dockedAutoCollapsing, finishDockedAutoCollapse],
  );

  useEffect(() => {
    if (!overlayMode || !open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      // Let higher-layer overlays (Dialog, AlertDialog, DropdownMenu, Popover, Select)
      // dismiss before closing the compact sidebar drawer.
      if (document.querySelector(HIGHER_LAYER_OVERLAY_SELECTOR) !== null) {
        return;
      }
      // Intercept at document bubble phase (after in-drawer inputs/controls, before window-level
      // surface Escape handlers such as Settings/Marketplace back navigation) and mark handled.
      event.preventDefault();
      closeSidebar();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeSidebar, open, overlayMode]);

  if (overlayMode) {
    return (
      <>
        <div
          data-spirit-surface="thread-sidebar-backdrop"
          data-state={open ? "open" : "closed"}
          data-translucency-mask={useTranslucency ? "true" : undefined}
          className={cn(
            "absolute inset-0 z-30 bg-black/20 transition-opacity duration-100 motion-reduce:transition-none motion-reduce:duration-0",
            open ? "opacity-100" : "pointer-events-none opacity-0",
          )}
          style={
            useTranslucency
              ? overlaySidebarTranslucencyMaskStyle(open, overlayWidth, isRtl)
              : undefined
          }
          onClick={open ? closeSidebar : undefined}
          aria-hidden
        />
        <div
          data-spirit-surface="thread-sidebar-shell"
          data-overlay="true"
          className={cn(
            "absolute inset-y-0 start-0 z-40 flex h-full min-h-0 flex-row overflow-hidden",
            useTranslucency ? DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS : "bg-chrome-background",
            open ? "border-e border-border/50 shadow-lg" : "pointer-events-none",
            "transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0",
            className,
          )}
          style={{ width: open ? overlayWidth : "0px" }}
          aria-hidden={!open}
          inert={!open}
        >
          <div
            data-spirit-surface="thread-sidebar"
            className="h-full min-w-0 shrink-0 overflow-hidden"
            style={{ width: overlayWidth }}
          >
            {children}
          </div>
        </div>
      </>
    );
  }

  return (
    <SharedThreadSidebarShell
      open={open}
      widthPx={effectiveWidthPx}
      onWidthChange={setWidthPx}
      onWidthCommit={writeThreadSidebarWidthPx}
      onResizingChange={setResizing}
      onTransitionEnd={dockedAutoCollapsing ? handleDockedTransitionEnd : undefined}
      resizeAriaLabel={t("threadSidebar.resizeWidth")}
      minWidthPx={minWidthPx}
      maxWidthPx={maxWidthPx ?? dockedMaxWidthPx}
      useTranslucency={useTranslucency}
      useContentTranslucency={useContentTranslucency}
      className={className}
    >
      {children}
    </SharedThreadSidebarShell>
  );
}
