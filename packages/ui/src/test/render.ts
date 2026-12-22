import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";

if (!HTMLElement.prototype.showPopover) {
  // jsdom hides popovers in its UA stylesheet but cannot open them.
  const style = document.createElement("style");
  style.textContent = "[popover][data-open]:not([hidden]) { display: block !important; }";
  document.head.append(style);
}

const hadScrollIntoView = "scrollIntoView" in HTMLElement.prototype;
let mounted: { container: HTMLDivElement; root: Root } | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!("scrollIntoView" in HTMLElement.prototype)) {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value() {},
    });
  }
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  if (!globalThis.PointerEvent) {
    vi.stubGlobal("PointerEvent", MouseEvent);
  }
  if (!globalThis.matchMedia) {
    vi.stubGlobal("matchMedia", (media: string) =>
      Object.assign(new EventTarget(), {
        media,
        matches: false,
        onchange: null,
        addListener() {},
        removeListener() {},
      }),
    );
  }
});

// Each test reuses its root across renders so state and pending effects survive prop changes.
export function render(element: ReactNode): HTMLDivElement {
  if (!mounted) {
    const container = document.createElement("div");
    document.body.append(container);
    mounted = { container, root: createRoot(container) };
  }
  const { root, container } = mounted;
  act(() => root.render(element));
  return container;
}

export function unmount() {
  if (!mounted) return;
  const { root, container } = mounted;
  mounted = undefined;
  try {
    act(() => root.unmount());
  } finally {
    container.remove();
  }
}

afterEach(() => {
  try {
    unmount();
  } finally {
    if (!hadScrollIntoView) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

export function accessibleText(container: Element): string {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('[aria-hidden="true"]')) text += node.textContent;
  }
  return text.trim();
}
