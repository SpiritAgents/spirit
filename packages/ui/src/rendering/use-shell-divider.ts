import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

export type ShellDividerOrientation = "horizontal" | "vertical";
export type ShellDividerEdge = "top" | "bottom" | "left" | "right";

export type ShellDividerInsetBounds = {
  topPx?: number;
  rightPx?: number;
  bottomPx?: number;
  leftPx?: number;
};

export type UseShellDividerOptions = {
  getShell: () => HTMLElement | null;
  dividerAttr: string;
  /** Optional attribute value (e.g. a split id). When omitted/empty, matches `[dividerAttr]`. */
  dividerAttrValue?: string;
  orientation: ShellDividerOrientation;
  /** Which anchor edge the divider aligns with. Defaults to `"top"` (horizontal) or `"left"` (vertical). */
  edge?: ShellDividerEdge;
  enabled?: boolean;
  active?: boolean;
  className?: string;
  activeClassName?: string;
  /** Re-sync when these elements resize (e.g. sibling panes or clipping bounds container). */
  watchRefs?: ReadonlyArray<RefObject<HTMLElement | null>>;
  /** Computes container-relative inset bounds for the divider span. */
  getInsetBounds?: (shell: HTMLElement) => ShellDividerInsetBounds;
  /** Converts viewport getBoundingClientRect deltas to shell-local CSS pixels. */
  localLengthFromViewportDelta?: (delta: number) => number;
  /** Whether releasing the last owner hides or removes the injected element. Defaults to `"hide"`. */
  onUnmountBehavior?: "hide" | "remove";
  /** Optional shared registry invoked by external bulk-sync helpers. */
  syncRegistry?: Set<() => void>;
  /** Single primitive key that triggers a re-sync when external layout state changes. */
  layoutKey?: string | number;
};

const DEFAULT_LINE_CLASS = "pointer-events-none absolute z-20 bg-border/40";

const shellDividerRefCountsByShell = new WeakMap<HTMLElement, Map<string, number>>();

function getShellRefCountMap(shell: HTMLElement): Map<string, number> {
  let map = shellDividerRefCountsByShell.get(shell);
  if (!map) {
    map = new Map<string, number>();
    shellDividerRefCountsByShell.set(shell, map);
  }
  return map;
}

function buildDividerSelector(dividerAttr: string, dividerAttrValue: string): string {
  if (!dividerAttrValue) {
    return `[${dividerAttr}]`;
  }
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(dividerAttrValue)
      : dividerAttrValue.replace(/["\\]/gu, "\\$&");
  return `[${dividerAttr}="${escaped}"]`;
}

/**
 * Shared imperative divider primitive that injects and positions a 1px horizontal or vertical
 * rule inside an overlay shell container, aligned to an anchor element's edge.
 */
export function useShellDivider(
  anchorRef: RefObject<HTMLElement | null>,
  options: UseShellDividerOptions,
): { sync: () => void } {
  const {
    getShell,
    dividerAttr,
    dividerAttrValue = "",
    orientation,
    edge = orientation === "vertical" ? "left" : "top",
    enabled = true,
    active = false,
    className = DEFAULT_LINE_CLASS,
    activeClassName,
    watchRefs = [],
    getInsetBounds,
    localLengthFromViewportDelta,
    onUnmountBehavior = "hide",
    syncRegistry,
    layoutKey,
  } = options;

  const syncRef = useRef<((invalidationKey?: string | number) => void) | null>(null);
  const latestOptionsRef = useRef({
    getShell,
    active,
    className,
    activeClassName,
    watchRefs,
    getInsetBounds,
    localLengthFromViewportDelta,
    syncRegistry,
  });

  useLayoutEffect(() => {
    latestOptionsRef.current = {
      getShell,
      active,
      className,
      activeClassName,
      watchRefs,
      getInsetBounds,
      localLengthFromViewportDelta,
      syncRegistry,
    };
  }, [
    active,
    activeClassName,
    className,
    getInsetBounds,
    getShell,
    localLengthFromViewportDelta,
    syncRegistry,
    watchRefs,
  ]);

  useLayoutEffect(() => {
    if (!enabled || !dividerAttr.trim()) {
      syncRef.current = null;
      return;
    }

    const shell = latestOptionsRef.current.getShell();
    if (!shell) {
      syncRef.current = null;
      return;
    }

    const selector = buildDividerSelector(dividerAttr, dividerAttrValue);
    let shellDivider = shell.querySelector<HTMLElement>(selector);
    if (!shellDivider) {
      shellDivider = document.createElement("div");
      shellDivider.setAttribute(dividerAttr, dividerAttrValue);
      shellDivider.className = latestOptionsRef.current.className;
      shell.appendChild(shellDivider);
    }

    const refCounts = getShellRefCountMap(shell);
    const refCountKey = `${dividerAttr}=${dividerAttrValue}`;
    refCounts.set(refCountKey, (refCounts.get(refCountKey) ?? 0) + 1);

    const sync = (_invalidationKey?: string | number) => {
      const anchor = anchorRef.current;
      if (!anchor || anchor.getClientRects().length === 0) {
        shellDivider.style.display = "none";
        return;
      }

      const latest = latestOptionsRef.current;
      const toLocal = latest.localLengthFromViewportDelta ?? ((delta: number) => delta);
      const shellRect = shell.getBoundingClientRect();
      const anchorRect = anchor.getBoundingClientRect();
      const inset = latest.getInsetBounds?.(shell) ?? {
        topPx: 0,
        rightPx: 0,
        bottomPx: 0,
        leftPx: 0,
      };

      shellDivider.style.display = "block";
      shellDivider.className =
        latest.active && latest.activeClassName ? latest.activeClassName : latest.className;

      if (orientation === "vertical") {
        const leftPx =
          edge === "right"
            ? toLocal(anchorRect.right - shellRect.left - 1)
            : toLocal(anchorRect.left - shellRect.left);
        shellDivider.style.top = `${inset.topPx ?? 0}px`;
        shellDivider.style.bottom = `${inset.bottomPx ?? 0}px`;
        shellDivider.style.left = `${leftPx}px`;
        shellDivider.style.right = "";
        shellDivider.style.width = "1px";
        shellDivider.style.height = "";
      } else {
        const topPx =
          edge === "bottom"
            ? toLocal(anchorRect.bottom - shellRect.top - 1)
            : toLocal(anchorRect.top - shellRect.top);
        shellDivider.style.left = `${inset.leftPx ?? 0}px`;
        shellDivider.style.right = `${inset.rightPx ?? 0}px`;
        shellDivider.style.top = `${topPx}px`;
        shellDivider.style.bottom = "";
        shellDivider.style.width = "";
        shellDivider.style.height = "1px";
      }
    };

    syncRef.current = sync;
    const registry = latestOptionsRef.current.syncRegistry;
    registry?.add(sync);
    sync();

    const resizeObserver = new ResizeObserver(() => sync());
    const anchor = anchorRef.current;
    if (anchor) {
      resizeObserver.observe(anchor);
    }
    resizeObserver.observe(shell);
    for (const watchRef of latestOptionsRef.current.watchRefs) {
      const node = watchRef.current;
      if (node) {
        resizeObserver.observe(node);
      }
    }
    const onWindowResize = () => sync();
    window.addEventListener("resize", onWindowResize);

    return () => {
      syncRef.current = null;
      registry?.delete(sync);
      resizeObserver.disconnect();
      window.removeEventListener("resize", onWindowResize);
      const ownerCount = (refCounts.get(refCountKey) ?? 1) - 1;
      if (ownerCount <= 0) {
        refCounts.delete(refCountKey);
        if (onUnmountBehavior === "remove") {
          shellDivider.remove();
        } else {
          shellDivider.style.display = "none";
        }
      } else {
        refCounts.set(refCountKey, ownerCount);
      }
    };
  }, [anchorRef, dividerAttr, dividerAttrValue, edge, enabled, onUnmountBehavior, orientation]);

  useLayoutEffect(() => {
    syncRef.current?.(
      `${String(layoutKey ?? "")}:${active ? "1" : "0"}:${className}:${activeClassName ?? ""}`,
    );
  }, [active, activeClassName, className, layoutKey]);

  const sync = useCallback(() => {
    syncRef.current?.();
  }, []);

  return { sync };
}
