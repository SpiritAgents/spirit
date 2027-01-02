const wheelHovers = new WeakSet<Event>();
const activeObservers = new WeakMap<
  HTMLElement,
  Map<string, { count: number; stop: () => void }>
>();

export function isListWheelHover(event: Event) {
  return wheelHovers.has(event);
}

/**
 * `@ui-sdk/core` Select and Menu deduplicate pointermove by `(clientX, clientY)`,
 * ignoring stationary-pointer wheel replays. Provide a distinct synthetic point
 * only to the item's own handler while leaving the DOM event intact for global
 * listeners (tooltips, submenu safe-area checks).
 */
export function distinctWheelHoverPointerEvent<
  E extends {
    type: string;
    pointerType: string;
    clientY: number;
    nativeEvent: Event;
  },
>(event: E): E {
  if (!isListWheelHover(event.nativeEvent)) return event;
  const nativeEvent = new PointerEvent(event.type, {
    pointerType: event.pointerType,
    clientX: -1 - event.nativeEvent.timeStamp,
    clientY: event.clientY,
  });
  return { ...event, nativeEvent };
}

export function isHighlightedOption(item: Element) {
  return item.hasAttribute("data-highlighted");
}

/**
 * `@ui-sdk/core` Command reveals every highlighted option. Canceling an
 * `item-hover` onto a partially clipped edge row prevents it from scrolling
 * the next row under a stationary pointer.
 */
export function cancelClippedHover(
  details: { reason: string; event?: Event; cancel(): void },
  viewport?: HTMLElement | null,
  itemSelector = "[role=option]",
  fallbackContainerSelector = "[data-slot=command-list]",
): boolean {
  const { reason, event } = details;
  if (reason !== "item-hover" || !(event?.target instanceof Element)) return false;
  const row = event.target.closest(itemSelector)?.getBoundingClientRect();
  const list =
    viewport?.getBoundingClientRect() ??
    event.target.closest(fallbackContainerSelector)?.getBoundingClientRect();
  if (row && list && (row.top < list.top || row.bottom > list.bottom)) {
    details.cancel();
    return true;
  }
  return false;
}

/**
 * Chromium can scroll rows past a stationary pointer without emitting a
 * pointermove, even when CSS :hover updates.
 * Replay the row's normal handler at most once per frame, including momentum.
 */
export function observeListWheelHover(
  list: HTMLElement,
  itemSelector: string,
  isActive: (item: Element) => boolean = (item) => item.getAttribute("aria-selected") === "true",
) {
  let bySelector = activeObservers.get(list);
  if (!bySelector) {
    bySelector = new Map();
    activeObservers.set(list, bySelector);
  }
  const existing = bySelector.get(itemSelector);
  if (existing) {
    existing.count += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      existing.count -= 1;
      if (existing.count <= 0) {
        bySelector.delete(itemSelector);
        existing.stop();
      }
    };
  }

  const doc = list.ownerDocument;
  let frame = 0;
  let clientX = 0;
  let clientY = 0;

  const selectRowUnderPointer = () => {
    frame = 0;
    const hit = doc.elementFromPoint(clientX, clientY);
    const item = hit?.closest(itemSelector);
    if (!item || !list.contains(item) || isActive(item)) return;
    const event = new PointerEvent("pointermove", {
      bubbles: true,
      pointerType: "mouse",
      clientX,
      clientY,
    });
    wheelHovers.add(event);
    item.dispatchEvent(event);
  };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(selectRowUnderPointer);
  };

  const endScroll = () => {
    list.removeEventListener("scroll", schedule);
  };

  // Keyboard navigation scrolls the selected row into view. A pending wheel
  // frame must never turn that scroll back into a pointer selection.
  const cancel = () => {
    endScroll();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const trackPointer = (event: MouseEvent) => {
    clientX = event.clientX;
    clientY = event.clientY;
  };

  const onWheel = (event: WheelEvent) => {
    trackPointer(event);
    list.addEventListener("scroll", schedule, { passive: true });
    schedule();
  };

  list.addEventListener("wheel", onWheel, { passive: true });
  list.addEventListener("scrollend", endScroll);
  list.addEventListener("pointermove", trackPointer, { passive: true });
  list.addEventListener("pointerleave", cancel);
  list.addEventListener("pointerdown", cancel);
  doc.addEventListener("keydown", cancel, true);

  const stop = () => {
    cancel();
    list.removeEventListener("wheel", onWheel);
    list.removeEventListener("scrollend", endScroll);
    list.removeEventListener("pointermove", trackPointer);
    list.removeEventListener("pointerleave", cancel);
    list.removeEventListener("pointerdown", cancel);
    doc.removeEventListener("keydown", cancel, true);
  };

  const entry = { count: 1, stop };
  bySelector.set(itemSelector, entry);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.count -= 1;
    if (entry.count <= 0) {
      bySelector.delete(itemSelector);
      stop();
    }
  };
}
