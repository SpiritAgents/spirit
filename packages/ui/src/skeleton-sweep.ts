// One viewport-space band is shared by every mounted Skeleton. Geometry is measured once on
// mount/resize/direction changes and driven by a GPU-composited CSS transform animation so
// mounted skeletons incur zero per-frame JS layout reads or main-thread repaints.

const SKELETON_SHIMMER_BAND_RATIO = 0.55;
const SKELETON_SHIMMER_CYCLE_SEC = 1.2;
const BAND_VAR = "--skeleton-shimmer-band";
const FROM_X_VAR = "--skeleton-shimmer-from-x";
const TO_X_VAR = "--skeleton-shimmer-to-x";
const DELAY_VAR = "--skeleton-shimmer-delay";
const REDUCE_MOTION_CLASS = "spirit-reduce-motion";
const REDUCE_MOTION_ATTR = "data-spirit-reduce-motion";
const REDUCE_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type MeasuredTarget = {
  el: HTMLElement;
  left: number;
};

type SweepMeasurement = {
  left: number;
  right: number;
  width: number;
  items: MeasuredTarget[];
  hidden: HTMLElement[];
};

const targets = new Set<HTMLElement>();

let rafId = 0;
let sweepEpochMs = 0;
let rootObserver: MutationObserver | null = null;
let targetResizeObserver: ResizeObserver | null = null;
let reducedMotionMediaQuery: MediaQueryList | null = null;
let windowResizeAttached = false;

function prefersReducedMotion(): boolean {
  const root = typeof document === "undefined" ? null : document.documentElement;
  if (root?.classList.contains(REDUCE_MOTION_CLASS)) {
    return true;
  }
  if (root?.getAttribute(REDUCE_MOTION_ATTR) === "off") {
    return false;
  }
  return globalThis.matchMedia?.(REDUCE_MOTION_QUERY)?.matches === true;
}

function measureTargets(): SweepMeasurement | null {
  let left = Infinity;
  let right = -Infinity;
  const items: MeasuredTarget[] = [];
  const hidden: HTMLElement[] = [];

  for (const el of targets) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      hidden.push(el);
      continue;
    }
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    items.push({ el, left: rect.left });
  }

  if (!Number.isFinite(left) || !Number.isFinite(right) || items.length === 0) {
    return hidden.length > 0 ? { left: 0, right: 0, width: 0, items, hidden } : null;
  }

  return { left, right, width: right - left, items, hidden };
}

function clearElementProperties(el: HTMLElement): void {
  el.style.removeProperty(BAND_VAR);
  el.style.removeProperty(FROM_X_VAR);
  el.style.removeProperty(TO_X_VAR);
  el.style.removeProperty(DELAY_VAR);
}

function clearAllTargetProperties(): void {
  for (const el of targets) {
    clearElementProperties(el);
  }
  sweepEpochMs = 0;
}

function cancelPendingMeasure(): void {
  if (rafId !== 0) {
    globalThis.cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function computePhaseDelay(nowMs: number): string {
  if (sweepEpochMs === 0) {
    sweepEpochMs = nowMs;
    return "0s";
  }
  const elapsedSec = Math.max(0, (nowMs - sweepEpochMs) / 1000);
  const phaseSec = elapsedSec % SKELETON_SHIMMER_CYCLE_SEC;
  return phaseSec === 0 ? "0s" : `-${phaseSec.toFixed(4)}s`;
}

function applyMeasurement(ts: number): void {
  rafId = 0;
  if (targets.size === 0 || prefersReducedMotion()) {
    cancelPendingMeasure();
    if (targets.size > 0) {
      clearAllTargetProperties();
    }
    return;
  }

  const measurement = measureTargets();
  if (!measurement) {
    return;
  }

  for (const hiddenEl of measurement.hidden) {
    clearElementProperties(hiddenEl);
  }
  if (measurement.items.length === 0) {
    return;
  }

  const bandPx = measurement.width * SKELETON_SHIMMER_BAND_RATIO;
  const start = measurement.left - bandPx;
  const end = measurement.right;
  const isRtl = typeof document !== "undefined" && document.documentElement?.dir === "rtl";
  const fromViewportX = isRtl ? end : start;
  const toViewportX = isRtl ? start : end;
  const band = `${bandPx}px`;
  const delay = computePhaseDelay(ts);

  for (const item of measurement.items) {
    item.el.style.setProperty(BAND_VAR, band);
    item.el.style.setProperty(FROM_X_VAR, `${fromViewportX - item.left}px`);
    item.el.style.setProperty(TO_X_VAR, `${toViewportX - item.left}px`);
    // Only assign animation-delay when starting a skeleton's animation (newly mounted,
    // newly visible, or after reduced-motion reset); mutating delay on an already-running
    // animation shifts activeTime without resetting startTime and desynchronizes targets.
    if (!item.el.style.getPropertyValue(DELAY_VAR)) {
      item.el.style.setProperty(DELAY_VAR, delay);
    }
  }
}

function scheduleMeasure(): void {
  if (rafId !== 0 || targets.size === 0 || prefersReducedMotion()) {
    return;
  }
  rafId = globalThis.requestAnimationFrame(applyMeasurement);
}

function syncMotionAndDirection(): void {
  if (targets.size === 0) {
    cancelPendingMeasure();
    return;
  }
  if (prefersReducedMotion()) {
    cancelPendingMeasure();
    clearAllTargetProperties();
  } else {
    scheduleMeasure();
  }
}

function attachListeners(): void {
  if (!rootObserver && typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    const root = document.documentElement;
    if (root) {
      rootObserver = new MutationObserver(syncMotionAndDirection);
      rootObserver.observe(root, {
        attributes: true,
        attributeFilter: ["class", REDUCE_MOTION_ATTR, "dir"],
      });
    }
  }
  if (!targetResizeObserver && typeof ResizeObserver !== "undefined") {
    targetResizeObserver = new ResizeObserver(scheduleMeasure);
  }
  if (!reducedMotionMediaQuery) {
    const mediaQuery = globalThis.matchMedia?.(REDUCE_MOTION_QUERY) ?? null;
    if (mediaQuery) {
      reducedMotionMediaQuery = mediaQuery;
      mediaQuery.addEventListener?.("change", syncMotionAndDirection);
    }
  }
  if (!windowResizeAttached && typeof window !== "undefined") {
    windowResizeAttached = true;
    window.addEventListener("resize", scheduleMeasure, { passive: true });
  }
}

function detachListeners(): void {
  if (rootObserver) {
    rootObserver.disconnect();
    rootObserver = null;
  }
  if (targetResizeObserver) {
    targetResizeObserver.disconnect();
    targetResizeObserver = null;
  }
  if (reducedMotionMediaQuery) {
    reducedMotionMediaQuery.removeEventListener?.("change", syncMotionAndDirection);
    reducedMotionMediaQuery = null;
  }
  if (windowResizeAttached && typeof window !== "undefined") {
    windowResizeAttached = false;
    window.removeEventListener("resize", scheduleMeasure);
  }
}

export function registerSkeletonSweepTarget(el: HTMLElement): () => void {
  const wasEmpty = targets.size === 0;
  targets.add(el);
  if (wasEmpty) {
    sweepEpochMs = 0;
    attachListeners();
  }
  targetResizeObserver?.observe(el);
  scheduleMeasure();
  return () => {
    targets.delete(el);
    targetResizeObserver?.unobserve(el);
    clearElementProperties(el);
    if (targets.size === 0) {
      cancelPendingMeasure();
      sweepEpochMs = 0;
      detachListeners();
    } else {
      scheduleMeasure();
    }
  };
}
