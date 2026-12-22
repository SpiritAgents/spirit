import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import { setI18n } from "react-i18next";
import { createAutomationI18n } from "../ui/lib/i18n.js";

setI18n(await createAutomationI18n("en-US"));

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
window.matchMedia ??= (media) =>
  Object.assign(new EventTarget(), {
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
  });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Testing Library cannot register auto-cleanup without Vitest globals.
afterEach(cleanup);
