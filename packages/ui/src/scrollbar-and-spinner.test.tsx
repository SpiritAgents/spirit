/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ScrollArea, ScrollBar } from "./scroll-area.js";
import { Spinner } from "./spinner.js";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe("ScrollBar", () => {
  it("uses valid CSS transition properties instead of invalid transition-[opacity,colors]", () => {
    act(() => {
      root.render(
        <ScrollArea type="always">
          <div>Content</div>
          <ScrollBar forceMount />
        </ScrollArea>,
      );
    });

    const scrollbar = container.querySelector<HTMLElement>('[data-slot="scroll-area-scrollbar"]')!;
    expect(scrollbar).toBeTruthy();
    expect(scrollbar.className).toContain(
      "transition-[opacity,color,background-color,border-color]",
    );
    expect(scrollbar.className).not.toContain("transition-[opacity,colors]");
  });
});

describe("Spinner", () => {
  it("delegates aria-hidden to createSpiritIcon so role and aria-labelledby are not hidden", () => {
    act(() => {
      root.render(
        <div>
          <Spinner data-testid="decorative" />
          <Spinner data-testid="labeled" aria-label="Loading" />
          <span id="loading-lbl">Loading items</span>
          <Spinner data-testid="labelledby" role="status" aria-labelledby="loading-lbl" />
          <Spinner data-testid="role-only" role="status" />
        </div>,
      );
    });

    const decorative = container.querySelector<SVGSVGElement>('[data-testid="decorative"]')!;
    const labeled = container.querySelector<SVGSVGElement>('[data-testid="labeled"]')!;
    const labelledby = container.querySelector<SVGSVGElement>('[data-testid="labelledby"]')!;
    const roleOnly = container.querySelector<SVGSVGElement>('[data-testid="role-only"]')!;

    expect(decorative.getAttribute("aria-hidden")).toBe("true");
    expect(labeled.getAttribute("aria-hidden")).toBeNull();
    expect(labelledby.getAttribute("aria-hidden")).toBeNull();
    expect(labelledby.getAttribute("role")).toBe("status");
    expect(labelledby.getAttribute("aria-labelledby")).toBe("loading-lbl");
    expect(roleOnly.getAttribute("aria-hidden")).toBeNull();
    expect(roleOnly.getAttribute("role")).toBe("status");
  });
});
