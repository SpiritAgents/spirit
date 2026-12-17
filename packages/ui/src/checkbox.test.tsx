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
  it("advances an indeterminate checkbox to checked and unchecked on successive clicks", () => {
    const onCheckedChange = vi.fn();
    renderIntoContainer(
      <Checkbox
        defaultChecked="indeterminate"
        onCheckedChange={onCheckedChange}
        aria-label="Partial selection"
      />,
    );

    const checkbox = container.querySelector<HTMLButtonElement>('[data-slot="checkbox"]')!;
    expect(checkbox.getAttribute("aria-checked")).toBe("mixed");

    act(() => {
      checkbox.click();
    });
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(checkbox.getAttribute("aria-checked")).toBe("true");

    act(() => {
      checkbox.click();
    });
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
  });
});
