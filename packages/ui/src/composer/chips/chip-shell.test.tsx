/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChipLabel, ChipShell } from "./chip-shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function renderChip(element: React.ReactElement): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  const chip = container.querySelector<HTMLElement>('[data-spirit-chip="true"]');
  if (!chip) {
    throw new Error("Expected rendered ChipShell");
  }
  return chip;
}

describe("ChipShell navigation", () => {
  it("enables keyboard navigation for interactive message chips", () => {
    const onNavigate = vi.fn();
    const chip = renderChip(
      <ChipShell
        navigable
        trailingSpacer={false}
        aria-label="src/app.ts:10-20"
        onNavigate={onNavigate}
      >
        <ChipLabel>src/app.ts:10-20</ChipLabel>
      </ChipShell>,
    );

    expect(chip.getAttribute("role")).toBe("button");
    expect(chip.getAttribute("tabindex")).toBe("0");
    expect(chip.getAttribute("aria-label")).toBe("src/app.ts:10-20");
    act(() => {
      chip.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
      );
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: " ", ctrlKey: true, bubbles: true }));
    });
    expect(onNavigate).not.toHaveBeenCalled();

    act(() => {
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it("distinguishes a click from a diagonal drag", () => {
    const onNavigate = vi.fn();
    const chip = renderChip(
      <ChipShell navigable onNavigate={onNavigate}>
        <ChipLabel>Notes</ChipLabel>
      </ChipShell>,
    );
    const press = () => chip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    act(() => {
      press();
      chip.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 3, clientY: 3 }));
    });
    expect(onNavigate).not.toHaveBeenCalled();
    act(() => {
      press();
      chip.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 1, clientY: 1 }));
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("omits tabIndex inside contentEditable composer chips while preserving role=button", () => {
    const onNavigate = vi.fn();
    const chip = renderChip(
      <ChipShell navigable trailingSpacer aria-label="README.md" onNavigate={onNavigate}>
        <ChipLabel>README.md</ChipLabel>
      </ChipShell>,
    );

    expect(chip.getAttribute("role")).toBe("button");
    expect(chip.getAttribute("tabindex")).toBeNull();
    expect(chip.getAttribute("aria-label")).toBe("README.md");
  });

  it("excludes non-interactive chips from keyboard navigation", () => {
    const chip = renderChip(
      <ChipShell navigable={false} trailingSpacer={false} aria-label="Review">
        <ChipLabel>Review</ChipLabel>
      </ChipShell>,
    );

    expect(chip.getAttribute("role")).toBeNull();
    expect(chip.getAttribute("tabindex")).toBeNull();
    expect(chip.getAttribute("aria-label")).toBeNull();
  });
});
