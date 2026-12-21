/** Pixels of movement before a pointer down becomes marquee drag (not element click). */
export const MIN_MARQUEE_PX = 3;

export type MarqueeRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PickerMarqueeResult = MarqueeRect & {
  tagName: string;
  outerHTML: string;
};

export type PickerScriptOutcome = PickerMarqueeResult | { cancelled: true } | null;

/** The native WebView covers renderer DOM, so the picker overlay runs inside the page. */
export function buildPickerInjectScript(): string {
  // Resolve tokens in the extension document before crossing into the guest page.
  const theme = getComputedStyle(document.documentElement);
  const ring = theme.getPropertyValue("--selection-overlay-ring").trim();
  const fill = theme.getPropertyValue("--selection-overlay-fill").trim();
  return `
(function() {
  if (window.__spiritPickerCleanup) window.__spiritPickerCleanup();

  return new Promise(function(resolve) {
    var MARQUEE_THRESHOLD = ${MIN_MARQUEE_PX};
    var startX = 0;
    var startY = 0;
    var pointerDown = false;
    var marqueeDrag = false;
    var overlayMotionEnabled = false;
    var settled = false;
    var ELEMENT_OVERLAY_TRANSITION =
      'left 120ms ease-out, top 120ms ease-out, width 120ms ease-out, height 120ms ease-out, opacity 150ms ease-out';

    var overlayEl = document.createElement('div');
    overlayEl.id = '__spiritPickerOverlay';
    overlayEl.setAttribute('aria-hidden', 'true');
    overlayEl.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;opacity:0;pointer-events:none;z-index:2147483647;box-sizing:border-box;';
    overlayEl.style.boxShadow = ${JSON.stringify(ring)};
    overlayEl.style.background = ${JSON.stringify(fill)};
    overlayEl.style.borderRadius = '2px';
    document.documentElement.appendChild(overlayEl);

    function paintOverlayGeometry(rect) {
      overlayEl.style.left = rect.x + 'px';
      overlayEl.style.top = rect.y + 'px';
      overlayEl.style.width = rect.width + 'px';
      overlayEl.style.height = rect.height + 'px';
    }

    function enableOverlayMotionNextFrame() {
      requestAnimationFrame(function() {
        requestAnimationFrame(function() {
          if (!settled && window.__spiritPickerRectMode === 'element') {
            overlayEl.style.transition = ELEMENT_OVERLAY_TRANSITION;
            overlayMotionEnabled = true;
          }
        });
      });
    }

    function applyOverlayBox(rect, mode) {
      if (!rect || (mode !== 'element' && mode !== 'marquee')) {
        overlayEl.style.opacity = '0';
        return;
      }

      if (mode === 'marquee') {
        overlayEl.style.transition = 'none';
        paintOverlayGeometry(rect);
        overlayEl.style.opacity = '1';
        return;
      }

      if (!overlayMotionEnabled) {
        overlayEl.style.transition = 'none';
        paintOverlayGeometry(rect);
        overlayEl.style.opacity = '0';
        void overlayEl.offsetWidth;
        overlayEl.style.transition = 'opacity 150ms ease-out';
        overlayEl.style.opacity = '1';
        enableOverlayMotionNextFrame();
        return;
      }

      overlayEl.style.transition = ELEMENT_OVERLAY_TRANSITION;
      paintOverlayGeometry(rect);
      overlayEl.style.opacity = '1';
    }

    function setPickerRect(rect, mode) {
      window.__spiritPickerRect = rect;
      window.__spiritPickerRectMode = mode;
      applyOverlayBox(rect, mode);
    }

    function normalizeRect(x0, y0, x1, y1) {
      var x = Math.min(x0, x1);
      var y = Math.min(y0, y1);
      var w = Math.max(Math.abs(x1 - x0), 1);
      var h = Math.max(Math.abs(y1 - y0), 1);
      return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
    }

    function elementRect(el) {
      var r = el.getBoundingClientRect();
      return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    }

    function resetPointer() {
      pointerDown = false;
      marqueeDrag = false;
    }

    function finish(outcome) {
      if (settled) return;
      settled = true;
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', resetPointer);
      window.removeEventListener('pagehide', onPageHide);
      resetPointer();
      overlayMotionEnabled = false;
      setPickerRect(null, null);
      if (overlayEl.parentNode) {
        overlayEl.parentNode.removeChild(overlayEl);
      }
      if (window.__spiritPickerCleanup === cleanup) {
        window.__spiritPickerCleanup = null;
      }
      resolve(outcome);
    }

    function cleanup() {
      finish(null);
    }

    function hoverElement(e) {
      if (pointerDown) return;
      var el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el.id === '__spiritPickerOverlay') {
        setPickerRect(null, null);
        return;
      }
      setPickerRect(elementRect(el), 'element');
    }

    function onDown(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      pointerDown = true;
      marqueeDrag = false;
      startX = e.clientX;
      startY = e.clientY;
    }

    function onMove(e) {
      if (!pointerDown) {
        hoverElement(e);
        return;
      }
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (!marqueeDrag) {
        if (Math.abs(dx) < MARQUEE_THRESHOLD && Math.abs(dy) < MARQUEE_THRESHOLD) {
          return;
        }
        marqueeDrag = true;
      }
      e.preventDefault();
      e.stopPropagation();
      setPickerRect(normalizeRect(startX, startY, e.clientX, e.clientY), 'marquee');
    }

    function onUp(e) {
      if (!pointerDown) return;
      e.preventDefault();
      e.stopPropagation();
      pointerDown = false;
      setPickerRect(null, null);

      if (marqueeDrag) {
        marqueeDrag = false;
        var rect = normalizeRect(startX, startY, e.clientX, e.clientY);
        var cx = Math.round(rect.x + rect.width / 2);
        var cy = Math.round(rect.y + rect.height / 2);
        var centerEl = document.elementFromPoint(cx, cy);
        if (!centerEl) return;
        finish({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          tagName: centerEl.tagName,
          outerHTML: centerEl.outerHTML,
        });
        return;
      }

      var el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el) return;
      var picked = elementRect(el);
      finish({
        x: picked.x,
        y: picked.y,
        width: picked.width,
        height: picked.height,
        tagName: el.tagName,
        outerHTML: el.outerHTML,
      });
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish({ cancelled: true });
      }
    }

    function onPageHide() {
      finish({ cancelled: true });
    }

    window.addEventListener('blur', resetPointer);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
    document.addEventListener('keydown', onKeyDown, true);

    window.__spiritPickerRect = null;
    window.__spiritPickerRectMode = null;
    window.__spiritPickerCleanup = cleanup;
  });
})();
`.trim();
}

export const PICKER_INJECT_CSS =
  "* { cursor: crosshair !important; user-select: none !important; -webkit-user-select: none !important; }";
