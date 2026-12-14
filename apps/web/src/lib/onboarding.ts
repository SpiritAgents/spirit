import { isDocumentRtl } from "./direction";

/**
 * First-run onboarding (OOBE) gating: decides whether to show the wizard based only on the host snapshot and persisted flags.
 */

export type OnboardingVisibilityInput = {
  /** Whether the persisted onboardingCompleted flag is known (host snapshot, or a sync on-disk read). */
  snapshotReady: boolean;
  /** Persisted "first-run onboarding completed" flag (config.json). */
  onboardingCompleted: boolean;
  /** Done was clicked to close during this session. */
  dismissedThisSession: boolean;
};

/** Whether the OOBE flow should be entered (independent of whether the snapshot is ready). */
export function resolveOnboardingExpected(
  input: Omit<OnboardingVisibilityInput, "snapshotReady">,
): boolean {
  if (input.dismissedThisSession) {
    return false;
  }
  return !input.onboardingCompleted;
}

export function resolveOnboardingVisible(input: OnboardingVisibilityInput): boolean {
  if (!input.snapshotReady) {
    return false;
  }
  return resolveOnboardingExpected(input);
}

/**
 * Snapshot is the source of truth once ready. Before that, a sync on-disk read (same pattern as
 * translucency) may already know the flag; the settings default `false` must not be used while unknown.
 */
export function resolveOnboardingCompletedKnown(input: {
  snapshotReady: boolean;
  snapshotOnboardingCompleted: boolean;
  storedOnboardingCompleted: boolean | undefined;
}): { known: boolean; completed: boolean } {
  if (input.snapshotReady) {
    return { known: true, completed: input.snapshotOnboardingCompleted };
  }
  if (input.storedOnboardingCompleted === undefined) {
    return { known: false, completed: false };
  }
  return { known: true, completed: input.storedOnboardingCompleted };
}

/** First-run OOBE skips the small LaunchSplash; returning users keep it until the snapshot arrives. */
export function resolveLaunchSplashActive(input: {
  snapshotReady: boolean;
  onboardingVisible: boolean;
  hasHostError: boolean;
  hasRuntimeError: boolean;
}): boolean {
  if (input.onboardingVisible || input.hasHostError || input.hasRuntimeError) {
    return false;
  }
  return !input.snapshotReady;
}

const ONBOARDING_INTERACTIVE_TARGET_SELECTOR = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="treeitem"]',
  '[role="gridcell"]',
].join(", ");

const ONBOARDING_OPEN_OVERLAY_SELECTOR = [
  '[data-slot="dialog-content"][data-state="open"]',
  '[data-slot="dialog-content"][data-open]:not([data-open="false"])',
  '[data-slot="select-content"][data-state="open"]',
  '[data-slot="select-content"][data-open]:not([data-open="false"])',
  '[data-slot="popover-content"][data-state="open"]',
  '[data-slot="popover-content"][data-open]:not([data-open="false"])',
  '[data-slot="dropdown-menu-content"][data-state="open"]',
  '[data-slot="dropdown-menu-content"][data-open]:not([data-open="false"])',
  '[role="dialog"][data-state="open"]',
  '[role="dialog"][data-open]:not([data-open="false"])',
  '[role="alertdialog"][data-state="open"]',
  '[role="alertdialog"][data-open]:not([data-open="false"])',
].join(", ");

type ElementLike = {
  closest?: (selector: string) => unknown;
  isContentEditable?: boolean;
};

function isOnboardingInteractiveTarget(node: EventTarget | null): boolean {
  if (!node || typeof node !== "object") {
    return false;
  }
  const element = node as ElementLike;
  if (element.isContentEditable === true) {
    return true;
  }
  if (typeof element.closest !== "function") {
    return false;
  }
  return element.closest(ONBOARDING_INTERACTIVE_TARGET_SELECTOR) !== null;
}

function hasOpenOnboardingOverlay(
  doc: Pick<Document, "querySelector"> | null | undefined,
): boolean {
  if (!doc || typeof doc.querySelector !== "function") {
    return false;
  }
  return doc.querySelector(ONBOARDING_OPEN_OVERLAY_SELECTOR) !== null;
}

export type OnboardingEnterKeyEventLike = Pick<
  KeyboardEvent,
  "defaultPrevented" | "key" | "repeat" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
> & {
  isComposing?: boolean;
  keyCode?: number;
  target: EventTarget | null;
};

/**
 * Plain Enter advances the active OOBE step (or completes on the final step) when no interactive
 * control is focused and no overlay (dialog, select, popover, or menu) is open.
 */
export function shouldTriggerOnboardingEnterAdvance(
  event: OnboardingEnterKeyEventLike,
  options?: {
    activeElement?: EventTarget | null;
    doc?: Pick<Document, "querySelector"> | null;
  },
): boolean {
  if (
    event.defaultPrevented ||
    event.key !== "Enter" ||
    event.repeat ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  ) {
    return false;
  }
  const doc =
    options?.doc === undefined ? (typeof document === "undefined" ? null : document) : options.doc;
  if (hasOpenOnboardingOverlay(doc)) {
    return false;
  }
  const activeElement =
    options?.activeElement === undefined
      ? typeof document === "undefined"
        ? null
        : document.activeElement
      : options.activeElement;
  if (isOnboardingInteractiveTarget(activeElement) || isOnboardingInteractiveTarget(event.target)) {
    return false;
  }
  return true;
}

export type OnboardingSwipeDirection = "forward" | "backward";

export type OnboardingTrackpadWheelEventLike = Pick<
  WheelEvent,
  | "defaultPrevented"
  | "deltaMode"
  | "deltaX"
  | "deltaY"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
> & {
  target?: EventTarget | null;
  timeStamp?: number;
};

/** Horizontal trackpad travel (px) required within a single gesture to change step. */
export const ONBOARDING_SWIPE_THRESHOLD_PX = 60;
const ONBOARDING_SWIPE_AXIS_LOCK_PX = 12;
const ONBOARDING_SWIPE_HORIZONTAL_DOMINANCE = 1.5;
const ONBOARDING_SWIPE_IDLE_RESET_MS = 140;
const ONBOARDING_SWIPE_REVERSE_MIN_MS = 180;
const ONBOARDING_SWIPE_REVERSE_MIN_DELTA_PX = 6;
const ONBOARDING_SWIPE_REACCEL_MIN_MS = 280;
const ONBOARDING_SWIPE_REACCEL_VALLEY_MAX_PX = 6;
const ONBOARDING_SWIPE_REACCEL_MIN_SPIKE_PX = 18;
const ONBOARDING_SWIPE_REACCEL_SPIKE_RATIO = 3;

function hasHorizontalScrollRoom(target: EventTarget | null | undefined, deltaX: number): boolean {
  if (!target || typeof target !== "object" || deltaX === 0) {
    return false;
  }
  let current = target as {
    parentElement?: unknown;
    scrollWidth?: number;
    clientWidth?: number;
    scrollLeft?: number;
    tagName?: string;
  } | null;
  while (current && typeof current === "object") {
    const scrollWidth = current.scrollWidth ?? 0;
    const clientWidth = current.clientWidth ?? 0;
    if (scrollWidth > clientWidth + 1) {
      const isTextControl = current.tagName === "INPUT" || current.tagName === "TEXTAREA";
      let scrollableX = isTextControl;
      if (
        !scrollableX &&
        typeof window !== "undefined" &&
        typeof Element !== "undefined" &&
        current instanceof Element
      ) {
        const overflowX = window.getComputedStyle(current).overflowX;
        scrollableX = overflowX === "auto" || overflowX === "scroll";
      }
      if (scrollableX) {
        const scrollLeft = current.scrollLeft ?? 0;
        const isRtl =
          typeof window !== "undefined" &&
          typeof Element !== "undefined" &&
          current instanceof Element &&
          window.getComputedStyle(current).direction === "rtl";
        const canScroll = isRtl
          ? deltaX > 0
            ? scrollLeft < -1
            : scrollLeft > -(scrollWidth - clientWidth) + 1
          : deltaX > 0
            ? scrollLeft + clientWidth < scrollWidth - 1
            : scrollLeft > 1;
        if (canScroll) {
          return true;
        }
      }
    }
    current = (current.parentElement as typeof current) ?? null;
  }
  return false;
}

type SwipeGestureState =
  | { kind: "idle" }
  | {
      kind: "tracking";
      axis: "undecided" | "horizontal";
      sumX: number;
      sumY: number;
      lastEventAt: number;
    }
  | {
      kind: "vertical";
      lastEventAt: number;
    }
  | {
      kind: "locked";
      direction: 1 | -1;
      lockedAt: number;
      lastEventAt: number;
      minAbsDeltaX: number;
    };

/**
 * Recognizes discrete macOS two-finger horizontal trackpad swipes from pixel `wheel` streams.
 * Locks out vertical scrolls (such as Step 3's provider list) and absorbs post-trigger macOS
 * momentum/inertia tails so one flick changes at most one step while still allowing a deliberate
 * reversal or rapid follow-up flick.
 */
export function createOnboardingTrackpadSwipeTracker() {
  let state: SwipeGestureState = { kind: "idle" };

  const reset = () => {
    state = { kind: "idle" };
  };

  const handleWheel = (
    event: OnboardingTrackpadWheelEventLike,
    options?: {
      now?: number;
      doc?:
        | (Pick<Document, "querySelector"> & {
            documentElement?: { dir?: string } | null;
            defaultView?: Pick<Window, "getComputedStyle"> | null;
          })
        | null;
    },
  ): OnboardingSwipeDirection | null => {
    if (
      event.defaultPrevented ||
      event.deltaMode !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return null;
    }
    const { deltaX, deltaY } = event;
    if (deltaX === 0 && deltaY === 0) {
      return null;
    }
    const doc =
      options?.doc === undefined
        ? typeof document === "undefined"
          ? null
          : document
        : options.doc;
    if (hasOpenOnboardingOverlay(doc)) {
      reset();
      return null;
    }
    if (hasHorizontalScrollRoom(event.target, deltaX)) {
      return null;
    }

    const now =
      options?.now ??
      (typeof event.timeStamp === "number" &&
      Number.isFinite(event.timeStamp) &&
      event.timeStamp > 0
        ? event.timeStamp
        : Date.now());

    if (state.kind !== "idle" && now - state.lastEventAt >= ONBOARDING_SWIPE_IDLE_RESET_MS) {
      state = { kind: "idle" };
    }

    if (state.kind === "vertical") {
      state.lastEventAt = now;
      return null;
    }

    if (state.kind === "locked") {
      const absDeltaX = Math.abs(deltaX);
      const elapsedSinceLock = now - state.lockedAt;
      const reversed =
        deltaX !== 0 &&
        Math.sign(deltaX) === -state.direction &&
        elapsedSinceLock >= ONBOARDING_SWIPE_REVERSE_MIN_MS &&
        absDeltaX >= ONBOARDING_SWIPE_REVERSE_MIN_DELTA_PX;
      const reaccelerated =
        deltaX !== 0 &&
        Math.sign(deltaX) === state.direction &&
        elapsedSinceLock >= ONBOARDING_SWIPE_REACCEL_MIN_MS &&
        state.minAbsDeltaX <= ONBOARDING_SWIPE_REACCEL_VALLEY_MAX_PX &&
        absDeltaX >=
          Math.max(
            ONBOARDING_SWIPE_REACCEL_MIN_SPIKE_PX,
            state.minAbsDeltaX * ONBOARDING_SWIPE_REACCEL_SPIKE_RATIO,
          );

      if (!reversed && !reaccelerated) {
        state.lastEventAt = now;
        if (absDeltaX > 0 && absDeltaX < state.minAbsDeltaX) {
          state.minAbsDeltaX = absDeltaX;
        }
        return null;
      }
      state = { kind: "idle" };
    }

    if (state.kind === "idle") {
      state = {
        kind: "tracking",
        axis: "undecided",
        sumX: 0,
        sumY: 0,
        lastEventAt: now,
      };
    }

    state.sumX += deltaX;
    state.sumY += deltaY;
    state.lastEventAt = now;

    const absX = Math.abs(state.sumX);
    const absY = Math.abs(state.sumY);

    if (state.axis === "undecided") {
      if (
        absY >= ONBOARDING_SWIPE_AXIS_LOCK_PX &&
        absX < absY * ONBOARDING_SWIPE_HORIZONTAL_DOMINANCE
      ) {
        state = { kind: "vertical", lastEventAt: now };
        return null;
      }
      if (
        absX >= ONBOARDING_SWIPE_AXIS_LOCK_PX &&
        absX >= absY * ONBOARDING_SWIPE_HORIZONTAL_DOMINANCE
      ) {
        state.axis = "horizontal";
      }
    }

    if (
      state.axis === "horizontal" &&
      absX >= ONBOARDING_SWIPE_THRESHOLD_PX &&
      absX >= absY * ONBOARDING_SWIPE_HORIZONTAL_DOMINANCE
    ) {
      const direction: 1 | -1 = state.sumX > 0 ? 1 : -1;
      state = {
        kind: "locked",
        direction,
        lockedAt: now,
        lastEventAt: now,
        minAbsDeltaX: Math.abs(deltaX),
      };
      const rtl = doc ? isDocumentRtl(doc as Document) : false;
      const isForward = rtl ? direction < 0 : direction > 0;
      return isForward ? "forward" : "backward";
    }

    return null;
  };

  return { handleWheel, reset };
}
