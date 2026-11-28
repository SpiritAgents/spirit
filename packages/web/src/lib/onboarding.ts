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
