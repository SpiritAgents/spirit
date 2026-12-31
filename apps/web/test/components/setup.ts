import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import "@/lib/i18n";

if (!HTMLElement.prototype.showPopover) {
  // jsdom hides popovers in its UA stylesheet but cannot open them.
  const style = document.createElement("style");
  style.textContent = "[popover][data-open]:not([hidden]) { display: block !important; }";
  document.head.append(style);
}

// jsdom has no layout engine. Tests that drive layout changes supply their own observers.
class LayoutObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= LayoutObserver;
globalThis.IntersectionObserver ??= class extends LayoutObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];
  takeRecords() {
    return [];
  }
};
HTMLElement.prototype.scrollIntoView ??= () => {};
HTMLElement.prototype.scrollTo ??= () => {};
window.matchMedia ??= (media) =>
  Object.assign(new EventTarget(), {
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
  });

// Use jsdom storage even when Node exposes a localStorage global without a backing file.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: (globalThis as typeof globalThis & { jsdom: { window: Window } }).jsdom.window
    .localStorage,
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Testing Library cannot register auto-cleanup without Vitest globals.
afterEach(cleanup);
