/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Checkbox } from "./checkbox.js";

let container: HTMLDivElement;
let root: Root;

function renderIntoContainer(element: React.ReactNode): void {
  act(() => {
    root.render(element);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

describe("Checkbox", () => {
  it("renders a filled primary box with a minus icon in controlled indeterminate state", () => {
    renderIntoContainer(<Checkbox checked="indeterminate" aria-label="Select all" />);

    const checkbox = container.querySelector<HTMLButtonElement>('[data-slot="checkbox"]')!;
    expect(checkbox.getAttribute("data-state")).toBe("indeterminate");
    expect(checkbox.getAttribute("aria-checked")).toBe("mixed");

    const classes = checkbox.className.split(/\s+/);
    expect(classes).toContain("data-[state=indeterminate]:bg-primary");
    expect(classes).toContain("data-[state=indeterminate]:border-primary");
    expect(classes).toContain("enabled:hover:data-unchecked:bg-outline-fill");
    expect(classes).toContain("content-translucent:data-unchecked:bg-content-translucent-fill");
    expect(classes).not.toContain("enabled:hover:not-data-checked:bg-outline-fill");
    expect(classes).not.toContain(
      "content-translucent:not-data-checked:bg-content-translucent-fill",
    );

    const indicator = checkbox.querySelector('[data-slot="checkbox-indicator"]')!;
    expect(indicator.getAttribute("data-state")).toBe("indeterminate");
    const svg = indicator.querySelector("svg")!;
    expect(svg).toBeTruthy();
    expect(svg.classList.contains("spirit-icon-check")).toBe(false);
    expect(svg.getAttribute("stroke-width")).toBe("1.75");
  });

  it("renders a check icon when checked and no indicator when unchecked", () => {
    renderIntoContainer(<Checkbox checked aria-label="Enable feature" />);

    const checkbox = container.querySelector<HTMLButtonElement>('[data-slot="checkbox"]')!;
    expect(checkbox.getAttribute("data-state")).toBe("checked");
    const svg = checkbox.querySelector('[data-slot="checkbox-indicator"] svg')!;
    expect(svg).toBeTruthy();
    expect(svg.classList.contains("spirit-icon-check")).toBe(true);
    expect(svg.getAttribute("stroke-width")).toBe("1.75");

    renderIntoContainer(<Checkbox checked={false} aria-label="Enable feature" />);
    expect(checkbox.getAttribute("data-state")).toBe("unchecked");
    expect(checkbox.querySelector('[data-slot="checkbox-indicator"]')).toBeNull();
  });

  it("transitions from minus to check to unchecked in uncontrolled defaultChecked indeterminate mode", () => {
    const onCheckedChange = vi.fn();
    renderIntoContainer(
      <Checkbox
        defaultChecked="indeterminate"
        onCheckedChange={onCheckedChange}
        aria-label="Partial selection"
      />,
    );

    const checkbox = container.querySelector<HTMLButtonElement>('[data-slot="checkbox"]')!;
    expect(checkbox.getAttribute("data-state")).toBe("indeterminate");
    expect(
      checkbox
        .querySelector('[data-slot="checkbox-indicator"] svg')
        ?.classList.contains("spirit-icon-check"),
    ).toBe(false);

    act(() => {
      checkbox.click();
    });
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(checkbox.getAttribute("data-state")).toBe("checked");
    expect(
      checkbox
        .querySelector('[data-slot="checkbox-indicator"] svg')
        ?.classList.contains("spirit-icon-check"),
    ).toBe(true);

    act(() => {
      checkbox.click();
    });
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(checkbox.getAttribute("data-state")).toBe("unchecked");
    expect(checkbox.querySelector('[data-slot="checkbox-indicator"]')).toBeNull();
  });
});
