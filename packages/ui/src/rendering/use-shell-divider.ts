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
const DEFAULT_INSET_BOUNDS: ShellDividerInsetBounds = {
  topPx: 0,
  rightPx: 0,
  bottomPx: 0,
  leftPx: 0,
};

type DividerPatch =
  | { visible: false }
  | {
      visible: true;
      className: string;
      top: string;
      bottom: string;
      left: string;
      right: string;
      width: string;
      height: string;
    };

type DividerFrameContext = {
  getShellRect: (shell: HTMLElement) => DOMRect;
  getInsetBounds: (
    fn: ((shell: HTMLElement) => ShellDividerInsetBounds) | undefined,
    shell: HTMLElement,
  ) => ShellDividerInsetBounds;
};

type DividerSyncEntry = {
  measure: (ctx: DividerFrameContext) => DividerPatch;
  apply: (patch: DividerPatch) => void;
};

const shellDividerRefCountsByShell = new WeakMap<HTMLElement, Map<string, number>>();

type LastAppliedDividerStyle = {
  display: string | undefined;
  className: string | undefined;
  top: string | undefined;
  bottom: string | undefined;
  left: string | undefined;
  right: string | undefined;
  width: string | undefined;
  height: string | undefined;
};

const lastAppliedByDivider = new WeakMap<HTMLElement, LastAppliedDividerStyle>();

function getLastAppliedStyle(divider: HTMLElement): LastAppliedDividerStyle {
  let state = lastAppliedByDivider.get(divider);
  if (!state) {
    state = {
      display: undefined,
      className: divider.className,
      top: undefined,
      bottom: undefined,
      left: undefined,
      right: undefined,
      width: undefined,
      height: undefined,
    };
    lastAppliedByDivider.set(divider, state);
  }
  return state;
}
const activeDividerEntries = new Set<DividerSyncEntry>();
const pendingDividerEntries = new Set<DividerSyncEntry>();
let scheduledBatchRafId: number | null = null;
let sharedWindowResizeAttached = false;

function createFrameContext(): DividerFrameContext {
  const shellRects = new Map<HTMLElement, DOMRect>();
  const insetCache = new Map<
    (shell: HTMLElement) => ShellDividerInsetBounds,
    Map<HTMLElement, ShellDividerInsetBounds>
  >();

  return {
    getShellRect(shell) {
      let rect = shellRects.get(shell);
      if (!rect) {
        rect = shell.getBoundingClientRect();
        shellRects.set(shell, rect);
      }
      return rect;
    },
    getInsetBounds(fn, shell) {
      if (!fn) {
        return DEFAULT_INSET_BOUNDS;
      }
      let byShell = insetCache.get(fn);
      if (!byShell) {
        byShell = new Map<HTMLElement, ShellDividerInsetBounds>();
        insetCache.set(fn, byShell);
      }
      let cached = byShell.get(shell);
      if (!cached) {
        cached = fn(shell);
        byShell.set(shell, cached);
      }
      return cached;
    },
  };
}

/**
 * Executes a strict two-phase Read-then-Write pass across all dividers in `entries` so N
 * concurrent divider syncs collapse into a single browser layout calculation instead of N
 * back-to-back forced layouts.
 */
function flushDividerEntries(entries: readonly DividerSyncEntry[]): void {
  if (entries.length === 0) {
    return;
  }
  const ctx = createFrameContext();
  const patches = entries.map((entry) => entry.measure(ctx));
  for (let index = 0; index < entries.length; index += 1) {
    entries[index]!.apply(patches[index]!);
  }
}

function flushScheduledDividerBatch(): void {
  scheduledBatchRafId = null;
  if (pendingDividerEntries.size === 0) {
    return;
  }
  const batch = Array.from(pendingDividerEntries);
  pendingDividerEntries.clear();
  flushDividerEntries(batch);
}

function scheduleDividerEntry(entry: DividerSyncEntry): void {
  pendingDividerEntries.add(entry);
  if (scheduledBatchRafId !== null) {
    return;
  }
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    flushScheduledDividerBatch();
    return;
  }
  scheduledBatchRafId = window.requestAnimationFrame(flushScheduledDividerBatch);
}

function handleSharedWindowResize(): void {
  for (const entry of activeDividerEntries) {
    pendingDividerEntries.add(entry);
  }
  if (pendingDividerEntries.size === 0 || scheduledBatchRafId !== null) {
    return;
  }
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    flushScheduledDividerBatch();
    return;
  }
  scheduledBatchRafId = window.requestAnimationFrame(flushScheduledDividerBatch);
}

function registerActiveDividerEntry(entry: DividerSyncEntry): void {
  activeDividerEntries.add(entry);
  if (!sharedWindowResizeAttached && typeof window !== "undefined") {
    sharedWindowResizeAttached = true;
    window.addEventListener("resize", handleSharedWindowResize);
  }
}

function unregisterActiveDividerEntry(entry: DividerSyncEntry): void {
  activeDividerEntries.delete(entry);
  pendingDividerEntries.delete(entry);
  if (
    pendingDividerEntries.size === 0 &&
    scheduledBatchRafId !== null &&
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
  ) {
    window.cancelAnimationFrame(scheduledBatchRafId);
    scheduledBatchRafId = null;
  }
  if (
    activeDividerEntries.size === 0 &&
    sharedWindowResizeAttached &&
    typeof window !== "undefined"
  ) {
    sharedWindowResizeAttached = false;
    window.removeEventListener("resize", handleSharedWindowResize);
  }
}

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

    const lastApplied = getLastAppliedStyle(shellDivider);

    const entry: DividerSyncEntry = {
      measure(ctx) {
        const anchor = anchorRef.current;
        if (!anchor || anchor.getClientRects().length === 0) {
          return { visible: false };
        }

        const latest = latestOptionsRef.current;
        const toLocal = latest.localLengthFromViewportDelta ?? ((delta: number) => delta);
        const shellRect = ctx.getShellRect(shell);
        const anchorRect = anchor.getBoundingClientRect();
        const inset = ctx.getInsetBounds(latest.getInsetBounds, shell);
        const nextClassName =
          latest.active && latest.activeClassName ? latest.activeClassName : latest.className;

        if (orientation === "vertical") {
          const leftPx =
            edge === "right"
              ? toLocal(anchorRect.right - shellRect.left - 1)
              : toLocal(anchorRect.left - shellRect.left);
          return {
            visible: true,
            className: nextClassName,
            top: `${inset.topPx ?? 0}px`,
            bottom: `${inset.bottomPx ?? 0}px`,
            left: `${leftPx}px`,
            right: "",
            width: "1px",
            height: "",
          };
        }

        const topPx =
          edge === "bottom"
            ? toLocal(anchorRect.bottom - shellRect.top - 1)
            : toLocal(anchorRect.top - shellRect.top);
        return {
          visible: true,
          className: nextClassName,
          left: `${inset.leftPx ?? 0}px`,
          right: `${inset.rightPx ?? 0}px`,
          top: `${topPx}px`,
          bottom: "",
          width: "",
          height: "1px",
        };
      },
      apply(patch) {
        if (!patch.visible) {
          if (lastApplied.display !== "none") {
            lastApplied.display = "none";
            shellDivider.style.display = "none";
          }
          return;
        }
        if (lastApplied.display !== "block") {
          lastApplied.display = "block";
          shellDivider.style.display = "block";
        }
        if (lastApplied.className !== patch.className) {
          lastApplied.className = patch.className;
          shellDivider.className = patch.className;
        }
        if (lastApplied.top !== patch.top) {
          lastApplied.top = patch.top;
          shellDivider.style.top = patch.top;
        }
        if (lastApplied.bottom !== patch.bottom) {
          lastApplied.bottom = patch.bottom;
          shellDivider.style.bottom = patch.bottom;
        }
        if (lastApplied.left !== patch.left) {
          lastApplied.left = patch.left;
          shellDivider.style.left = patch.left;
        }
        if (lastApplied.right !== patch.right) {
          lastApplied.right = patch.right;
          shellDivider.style.right = patch.right;
        }
        if (lastApplied.width !== patch.width) {
          lastApplied.width = patch.width;
          shellDivider.style.width = patch.width;
        }
        if (lastApplied.height !== patch.height) {
          lastApplied.height = patch.height;
          shellDivider.style.height = patch.height;
        }
      },
    };

    const syncImmediate = (_invalidationKey?: string | number) => {
      pendingDividerEntries.delete(entry);
      flushDividerEntries([entry]);
    };

    syncRef.current = syncImmediate;
    registerActiveDividerEntry(entry);
    const registry = latestOptionsRef.current.syncRegistry;
    registry?.add(syncImmediate);
    syncImmediate();

    const resizeObserver = new ResizeObserver(() => scheduleDividerEntry(entry));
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

    return () => {
      syncRef.current = null;
      registry?.delete(syncImmediate);
      unregisterActiveDividerEntry(entry);
      resizeObserver.disconnect();
      const ownerCount = (refCounts.get(refCountKey) ?? 1) - 1;
      if (ownerCount <= 0) {
        refCounts.delete(refCountKey);
        if (onUnmountBehavior === "remove") {
          lastAppliedByDivider.delete(shellDivider);
          shellDivider.remove();
        } else {
          lastApplied.display = "none";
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
