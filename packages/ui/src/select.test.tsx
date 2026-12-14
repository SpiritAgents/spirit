/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof Element !== "undefined" && typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => {};
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

function renderSelect(position?: "popper" | "item-aligned") {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root?.render(
      <Select open defaultValue="alpha">
        <SelectTrigger aria-label="Options">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position={position}>
          <SelectItem value="alpha">Alpha</SelectItem>
          <SelectItem value="beta">Beta</SelectItem>
        </SelectContent>
      </Select>,
    );
  });

  return document.querySelector<HTMLElement>('[data-slot="select-content"]');
}

describe("SelectContent", () => {
  it("applies valid bracketed Tailwind v4 data-side offset variants in popper mode", () => {
    const content = renderSelect();
    expect(content).not.toBeNull();

    const tokens = content?.className.split(/\s+/) ?? [];
    expect(tokens).toContain("data-[side=bottom]:translate-y-1");
    expect(tokens).toContain("data-[side=top]:-translate-y-1");
    expect(tokens).not.toContain("data-side=bottom:translate-y-1");
    expect(tokens).not.toContain("data-side=top:-translate-y-1");
  });

  it("omits popper vertical offset classes in item-aligned mode", () => {
    const content = renderSelect("item-aligned");
    expect(content).not.toBeNull();

    const tokens = content?.className.split(/\s+/) ?? [];
    expect(tokens).not.toContain("data-[side=bottom]:translate-y-1");
    expect(tokens).not.toContain("data-[side=top]:-translate-y-1");
  });
});
