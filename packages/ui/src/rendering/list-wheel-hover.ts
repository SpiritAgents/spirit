const wheelHovers = new WeakSet<Event>();

export function isListWheelHover(event: Event) {
  return wheelHovers.has(event);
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
  return () => {
    cancel();
    list.removeEventListener("wheel", onWheel);
    list.removeEventListener("scrollend", endScroll);
    list.removeEventListener("pointermove", trackPointer);
    list.removeEventListener("pointerleave", cancel);
    list.removeEventListener("pointerdown", cancel);
    doc.removeEventListener("keydown", cancel, true);
  };
}
