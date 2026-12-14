import { useLayoutEffect, useState, type RefObject } from "react";

import { isElementRtl } from "@/lib/direction";

const THREAD_SIDEBAR_SHELL_SELECTOR = '[data-spirit-surface="thread-sidebar-shell"]';
const THREAD_SIDEBAR_DIVIDER_SELECTOR = '[data-spirit-edge="thread-sidebar-divider"]';

/**
 * Computes the logical inline-start inset from the titlebar anchor to the sidebar's
 * trailing vertical divider edge (supports both LTR and RTL layouts).
 */
export function computeSidebarShellInlineEndInsetPx(input: {
  anchorRect: Pick<DOMRect, "left" | "right">;
  shellRect: Pick<DOMRect, "left" | "right">;
  sidebarDividerRect?: Pick<DOMRect, "left" | "right"> | null;
  rtl: boolean;
}): number {
  const { anchorRect, shellRect, sidebarDividerRect, rtl } = input;
  const raw = rtl
    ? sidebarDividerRect
      ? anchorRect.right - sidebarDividerRect.right
      : anchorRect.right - shellRect.left
    : sidebarDividerRect
      ? sidebarDividerRect.left - anchorRect.left
      : shellRect.right - anchorRect.left;
  return Math.max(0, Math.round(raw));
}

/** Inline-start edge of the title bar divider: aligned with the sidebar vertical line (including collapse/expand CSS transition frames). */
export function useThreadSidebarShellRightInsetPx(
  anchorRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): number {
  const [insetPx, setInsetPx] = useState(0);

  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }

    const sync = () => {
      const anchor = anchorRef.current;
      const shell = document.querySelector(THREAD_SIDEBAR_SHELL_SELECTOR);
      if (!anchor || !shell || shell.getAttribute("data-overlay") === "true") {
        setInsetPx(0);
        return;
      }
      const anchorRect = anchor.getBoundingClientRect();
      const shellRect = shell.getBoundingClientRect();
      const sidebarDivider = shell.querySelector(THREAD_SIDEBAR_DIVIDER_SELECTOR);
      const sidebarDividerRect = sidebarDivider?.getBoundingClientRect();
      const nextInset = computeSidebarShellInlineEndInsetPx({
        anchorRect,
        shellRect,
        sidebarDividerRect,
        rtl: isElementRtl(anchor),
      });
      setInsetPx(nextInset);
    };

    sync();
    const shell = document.querySelector(THREAD_SIDEBAR_SHELL_SELECTOR);
    if (!shell) {
      return;
    }

    const ro = new ResizeObserver(sync);
    ro.observe(shell);
    window.addEventListener("resize", sync);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [anchorRef, enabled]);

  return enabled ? insetPx : 0;
}
