/**
 * Scroll-time :hover keepalive.
 *
 * Blink re-evaluates :hover and pointer boundary events only after its hover state is
 * marked dirty, which happens after a layout pass or when a scroll finishes
 * (ScrollableArea::OnScrollFinished). A continuous scroll gesture — trackpad momentum
 * or a smooth-scroll animation — triggers neither per frame, so :hover freezes on
 * whatever element the pointer rested on until the gesture ends. Discrete wheel
 * notches are unaffected because each notch is a finished scroll.
 *
 * Toggling a layout-affecting property on a zero-sized hidden node once per user-driven
 * scroll frame dirties layout for that frame's normal Blink layout pass, which marks
 * the hover state dirty and lets Chromium recompute hover under the stationary pointer
 * without forcing synchronous mid-frame reflows (`document.body.offsetHeight`) or running
 * during programmatic auto-scrolls / scrolls outside the pointer's container.
 */

const USER_SCROLL_GESTURE_WINDOW_MS = 350;
const CONTINUOUS_SCROLL_FRAME_GAP_MS = 120;
const MAX_CONTINUOUS_SCROLL_DURATION_MS = 2500;

const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

function isElementNode(node: EventTarget | null): node is Element {
  return node !== null && typeof node === "object" && "nodeType" in node && node.nodeType === 1;
}

function isNode(target: EventTarget | null): target is Node {
  return target !== null && typeof target === "object" && "nodeType" in target;
}

let installed = false;

export function observeScrollHoverKeepalive(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win) {
    return () => {};
  }

  // Touch-primary devices have no stationary pointer hover to keep alive.
  if (
    typeof win.matchMedia === "function" &&
    !win.matchMedia("(hover: hover) and (pointer: fine)").matches
  ) {
    return () => {};
  }

  const node = doc.createElement("div");
  node.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:0;visibility:hidden;pointer-events:none;";
  node.setAttribute("aria-hidden", "true");
  node.dataset.scrollHoverKeepalive = "";

  const attachNode = () => {
    if (doc.body && !node.isConnected) {
      doc.body.appendChild(node);
    }
  };
  let waitingForBody = false;
  if (doc.body) {
    attachNode();
  } else {
    waitingForBody = true;
    doc.addEventListener("DOMContentLoaded", attachNode, { once: true });
  }

  let frame = 0;
  let toggled = false;
  let pointerInsideWindow = false;
  let pointerPressed = false;
  let lastUserScrollAt = -Infinity;
  let lastPointerTarget: Node | null = null;
  let activeScrollTarget: EventTarget | null = null;
  let activeScrollStartedAt = -Infinity;
  let lastActiveScrollAt = -Infinity;

  const clearActiveScroll = () => {
    activeScrollTarget = null;
    activeScrollStartedAt = -Infinity;
    lastActiveScrollAt = -Infinity;
  };

  const clearPointerState = () => {
    pointerInsideWindow = false;
    pointerPressed = false;
    lastPointerTarget = null;
    clearActiveScroll();
  };

  const onPointerMoveOrOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      clearPointerState();
      return;
    }
    pointerInsideWindow = true;
    if (event.buttons === 0) {
      pointerPressed = false;
    }
    const target = isNode(event.target) ? event.target : null;
    lastPointerTarget = target;
    if (
      activeScrollTarget &&
      isElementNode(activeScrollTarget) &&
      (!target || !activeScrollTarget.contains(target))
    ) {
      clearActiveScroll();
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      clearPointerState();
      return;
    }
    pointerInsideWindow = true;
    pointerPressed = true;
    lastPointerTarget = isNode(event.target) ? event.target : null;
  };

  const onPointerUp = () => {
    if (pointerPressed) {
      // Stamp gesture window on pointer release so scrollbar track clicks authenticate
      // the smooth scroll that begins immediately after mouseup.
      lastUserScrollAt = Date.now();
    }
    pointerPressed = false;
  };

  const onPointerOut = (event: PointerEvent) => {
    if (event.relatedTarget === null) {
      clearPointerState();
    }
  };

  const onWheel = (event: WheelEvent) => {
    pointerInsideWindow = true;
    lastUserScrollAt = Date.now();
    const target = isNode(event.target) ? event.target : null;
    if (target) {
      lastPointerTarget = target;
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key)) {
      lastUserScrollAt = Date.now();
    }
  };

  const onScrollEnd = (event: Event) => {
    const rawTarget = event.target;
    const normalizedTarget =
      rawTarget === doc || rawTarget === doc.documentElement || rawTarget === doc.body
        ? doc
        : rawTarget;
    if (activeScrollTarget === normalizedTarget) {
      clearActiveScroll();
    }
  };

  const onScroll = (event: Event) => {
    if (frame || !pointerInsideWindow) {
      return;
    }

    const rawTarget = event.target;
    const isDocumentScroll =
      rawTarget === doc || rawTarget === doc.documentElement || rawTarget === doc.body;
    const normalizedTarget: EventTarget = isDocumentScroll ? doc : (rawTarget as EventTarget);

    if (!isDocumentScroll) {
      if (!isElementNode(rawTarget)) {
        return;
      }
      if (lastPointerTarget && lastPointerTarget.isConnected) {
        if (!rawTarget.contains(lastPointerTarget)) {
          return;
        }
      } else if (activeScrollTarget !== rawTarget) {
        return;
      }
    }

    const now = Date.now();
    const freshUserGesture =
      pointerPressed || now - lastUserScrollAt <= USER_SCROLL_GESTURE_WINDOW_MS;
    const continuingGesture =
      activeScrollTarget === normalizedTarget &&
      now - lastActiveScrollAt <= CONTINUOUS_SCROLL_FRAME_GAP_MS &&
      now - activeScrollStartedAt <= MAX_CONTINUOUS_SCROLL_DURATION_MS;

    if (!freshUserGesture && !continuingGesture) {
      return;
    }

    if (
      activeScrollTarget !== normalizedTarget ||
      now - lastActiveScrollAt > CONTINUOUS_SCROLL_FRAME_GAP_MS
    ) {
      activeScrollStartedAt = now;
    }
    activeScrollTarget = normalizedTarget;
    lastActiveScrollAt = now;

    frame = win.requestAnimationFrame(() => {
      frame = 0;
      toggled = !toggled;
      // The node's stylesheet width starts at 1px, so the first write must differ
      // from it; a same-value write would not dirty layout for this frame's layout pass.
      node.style.width = toggled ? "0.5px" : "1px";
    });
  };

  doc.addEventListener("pointermove", onPointerMoveOrOver, { capture: true, passive: true });
  doc.addEventListener("pointerover", onPointerMoveOrOver, { capture: true, passive: true });
  doc.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  doc.addEventListener("pointerup", onPointerUp, { capture: true, passive: true });
  doc.addEventListener("pointercancel", onPointerUp, { capture: true, passive: true });
  doc.addEventListener("pointerout", onPointerOut, { capture: true, passive: true });
  doc.addEventListener("wheel", onWheel, { capture: true, passive: true });
  doc.addEventListener("keydown", onKeyDown, { capture: true, passive: true });
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  doc.addEventListener("scrollend", onScrollEnd, { capture: true, passive: true });
  win.addEventListener("blur", clearPointerState);

  return () => {
    if (waitingForBody) {
      doc.removeEventListener("DOMContentLoaded", attachNode);
    }
    if (frame) {
      win.cancelAnimationFrame(frame);
      frame = 0;
    }
    doc.removeEventListener("pointermove", onPointerMoveOrOver, true);
    doc.removeEventListener("pointerover", onPointerMoveOrOver, true);
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointerup", onPointerUp, true);
    doc.removeEventListener("pointercancel", onPointerUp, true);
    doc.removeEventListener("pointerout", onPointerOut, true);
    doc.removeEventListener("wheel", onWheel, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("scroll", onScroll, true);
    doc.removeEventListener("scrollend", onScrollEnd, true);
    win.removeEventListener("blur", clearPointerState);
    node.remove();
  };
}

export function installScrollHoverKeepalive(): void {
  if (installed || typeof document === "undefined") {
    return;
  }
  installed = true;
  observeScrollHoverKeepalive(document);
}
