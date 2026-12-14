// One viewport-space band is shared by every mounted Skeleton. Restart only after
// the highlight has fully cleared the rightmost target so leftover cannot loop.

const SKELETON_SHIMMER_BAND_RATIO = 0.55;
const SKELETON_SHIMMER_CYCLE_SEC = 1.2;
/** Same curve as the launch logo shimmer: `cubic-bezier(0.45, 0.05, 0.55, 0.95)`. */
const SKELETON_SHIMMER_EASE = [0.45, 0.05, 0.55, 0.95] as const;
const LOCAL_X_VAR = "--skeleton-shimmer-local-x";
const BAND_VAR = "--skeleton-shimmer-band";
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
};

function bezier1d(t: number, a: number, b: number): number {
  const rest = 1 - t;
  return 3 * rest * rest * t * a + 3 * rest * t * t * b + t * t * t;
}

function bezier1dDerivative(t: number, a: number, b: number): number {
  const rest = 1 - t;
  return 3 * rest * rest * a + 6 * rest * t * (b - a) + 3 * t * t * (1 - b);
}

function cubicBezierProgress(time: number, x1: number, y1: number, x2: number, y2: number): number {
  if (time <= 0) {
    return 0;
  }
  if (time >= 1) {
    return 1;
  }
  let guess = time;
  for (let i = 0; i < 6; i += 1) {
    const current = bezier1d(guess, x1, x2);
    const slope = bezier1dDerivative(guess, x1, x2);
    if (slope === 0) {
      break;
    }
    guess = Math.min(1, Math.max(0, guess - (current - time) / slope));
  }
  return bezier1d(guess, y1, y2);
}

const targets = new Set<HTMLElement>();

let rafId = 0;
let progress = 0;
let lastTs = 0;
let classObserver: MutationObserver | null = null;
let reducedMotionMediaQuery: MediaQueryList | null = null;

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

  for (const el of targets) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    items.push({ el, left: rect.left });
  }

  if (!Number.isFinite(left) || !Number.isFinite(right) || items.length === 0) {
    return null;
  }

  return { left, right, width: right - left, items };
}

function shimmerBandPx(unionWidth: number): number {
  return unionWidth * SKELETON_SHIMMER_BAND_RATIO;
}

function paint(items: readonly MeasuredTarget[], x: number, bandPx: number): void {
  const band = `${bandPx}px`;
  for (const item of items) {
    item.el.style.setProperty(BAND_VAR, band);
    item.el.style.setProperty(LOCAL_X_VAR, `${x - item.left}px`);
  }
}

function clearTargetProperties(): void {
  for (const el of targets) {
    el.style.removeProperty(LOCAL_X_VAR);
    el.style.removeProperty(BAND_VAR);
  }
}

function stopLoop(clearProperties = false): void {
  if (rafId !== 0) {
    globalThis.cancelAnimationFrame(rafId);
    rafId = 0;
  }
  lastTs = 0;
  progress = 0;
  if (clearProperties) {
    clearTargetProperties();
  }
}

function syncMotionPreference(): void {
  if (targets.size === 0) {
    stopLoop();
    return;
  }
  if (prefersReducedMotion()) {
    stopLoop(true);
  } else {
    ensureLoop();
  }
}

function attachMotionListeners(): void {
  if (
    !classObserver &&
    typeof document !== "undefined" &&
    typeof MutationObserver !== "undefined"
  ) {
    const root = document.documentElement;
    if (root) {
      classObserver = new MutationObserver(syncMotionPreference);
      classObserver.observe(root, {
        attributes: true,
        attributeFilter: ["class", REDUCE_MOTION_ATTR],
      });
    }
  }
  if (!reducedMotionMediaQuery) {
    const mediaQuery = globalThis.matchMedia?.(REDUCE_MOTION_QUERY) ?? null;
    if (mediaQuery) {
      reducedMotionMediaQuery = mediaQuery;
      mediaQuery.addEventListener?.("change", syncMotionPreference);
    }
  }
}

function detachMotionListeners(): void {
  if (classObserver) {
    classObserver.disconnect();
    classObserver = null;
  }
  if (reducedMotionMediaQuery) {
    reducedMotionMediaQuery.removeEventListener?.("change", syncMotionPreference);
    reducedMotionMediaQuery = null;
  }
}

function tick(ts: number): void {
  rafId = 0;
  if (targets.size === 0 || prefersReducedMotion()) {
    stopLoop(targets.size > 0);
    return;
  }

  const dt = lastTs === 0 ? 0 : Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;

  const measurement = measureTargets();
  if (!measurement) {
    rafId = globalThis.requestAnimationFrame(tick);
    return;
  }

  progress += dt / SKELETON_SHIMMER_CYCLE_SEC;
  if (progress >= 1) {
    progress = 0;
  }
  const bandPx = shimmerBandPx(measurement.width);
  const start = measurement.left - bandPx;
  const end = measurement.right;
  const eased = cubicBezierProgress(progress, ...SKELETON_SHIMMER_EASE);
  const isRtl = typeof document !== "undefined" && document.documentElement?.dir === "rtl";
  const x = isRtl ? end - (end - start) * eased : start + (end - start) * eased;
  paint(measurement.items, x, bandPx);
  rafId = globalThis.requestAnimationFrame(tick);
}

function ensureLoop(): void {
  if (rafId !== 0 || prefersReducedMotion()) {
    return;
  }
  lastTs = 0;
  rafId = globalThis.requestAnimationFrame(tick);
}

export function registerSkeletonSweepTarget(el: HTMLElement): () => void {
  const wasEmpty = targets.size === 0;
  targets.add(el);
  if (wasEmpty) {
    attachMotionListeners();
  }
  ensureLoop();
  return () => {
    targets.delete(el);
    el.style.removeProperty(LOCAL_X_VAR);
    el.style.removeProperty(BAND_VAR);
    if (targets.size === 0) {
      stopLoop();
      detachMotionListeners();
    }
  };
}
