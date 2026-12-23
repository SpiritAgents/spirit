import { scrollElementIntoViewport } from "@/lib/scroll-area-viewport";

const REVEAL_MARGIN_PX = 32;
const REVEAL_SETTLE_MS = 1000;

const FOCUSABLE_CONTROL =
  "[data-settings-control] :is(button, input, textarea, [tabindex='0']):not(:disabled, [tabindex='-1'], [aria-hidden='true'])";

/** Focus outline for a row whose card supplies the horizontal padding. */
export const SETTINGS_ROW_ANCHOR_CLASS =
  "relative outline-none focus-visible:before:pointer-events-none focus-visible:before:absolute focus-visible:before:-inset-x-2 focus-visible:before:inset-y-1.5 focus-visible:before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-ring/50";

/** Focus outline for a row that spans its card edge to edge. */
export const SETTINGS_LIST_ITEM_ANCHOR_CLASS =
  "outline-none focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50";

export function settingsAnchorProps(anchor: string) {
  return { "data-settings-item": anchor, tabIndex: -1 } as const;
}

/** A settings page to show, plus the row to reveal on it. Each navigation is a new object. */
export type SettingsRevealRequest = {
  /** Null reveals the top of the page. */
  anchor: string | null;
};

/**
 * Jumps to a rendered setting and focuses its control, or the row itself when it has no
 * enabled setting control, so list rows never put focus on a destructive action.
 */
export function revealSettingsItem(
  viewport: HTMLElement,
  { anchor }: SettingsRevealRequest,
): (() => void) | undefined {
  if (anchor === null) {
    viewport.scrollTop = 0;
    return;
  }
  const row = Array.from(viewport.querySelectorAll<HTMLElement>("[data-settings-item]")).find(
    (element) => element.dataset.settingsItem === anchor,
  );
  if (!row) return;

  const scroll = () => scrollElementIntoViewport(viewport, row, REVEAL_MARGIN_PX);
  scroll();
  const target = row.querySelector<HTMLElement>(FOCUSABLE_CONTROL) ?? row;
  const focus = () => target.focus({ preventScroll: true });
  focus();
  // A picker that opened this setting still holds focus until it has closed.
  const frame = requestAnimationFrame(focus);

  // Lazily loaded content above the row can push it back out of view until the user takes over.
  const observer = new ResizeObserver(scroll);
  if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
  const userEvents = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  const stop = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.clearTimeout(timer);
    for (const type of userEvents) window.removeEventListener(type, stop, true);
  };
  const timer = window.setTimeout(stop, REVEAL_SETTLE_MS);
  for (const type of userEvents) {
    window.addEventListener(type, stop, { capture: true, passive: true });
  }
  return stop;
}
