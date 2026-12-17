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

describe("ChipShell keyboard accessibility", () => {
  it("exposes role=button, tabIndex=0, focus ring, and Enter/Space activation for navigable message-bubble chips", () => {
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
    const tokens = chip.className.split(/\s+/);
    expect(tokens).toContain("outline-none");
    expect(tokens).toContain("focus-visible:ring-2");
    expect(tokens).toContain("focus-visible:ring-ring/50");

    // Modified Enter/Space must not activate navigation.
    act(() => {
      chip.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
      );
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: " ", ctrlKey: true, bubbles: true }));
    });
    expect(onNavigate).not.toHaveBeenCalled();

    // Plain Enter and Space both navigate.
    act(() => {
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      chip.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(onNavigate).toHaveBeenCalledTimes(2);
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

  it("omits role, tabIndex, aria-label, and focus ring on non-navigable chips", () => {
    const chip = renderChip(
      <ChipShell navigable={false} trailingSpacer={false} aria-label="Review">
        <ChipLabel>Review</ChipLabel>
      </ChipShell>,
    );

    expect(chip.getAttribute("role")).toBeNull();
    expect(chip.getAttribute("tabindex")).toBeNull();
    expect(chip.getAttribute("aria-label")).toBeNull();
    expect(chip.className).not.toContain("focus-visible:ring-2");
  });
});
