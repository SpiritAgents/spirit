/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { Command, CommandDialog, CommandInput } from "./command.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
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

function renderDialog(element: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root?.render(element);
  });
}

describe("CommandDialog", () => {
  it("unmounts its title and description when closed", () => {
    renderDialog(
      <CommandDialog open={false} title="Command Palette" description="Search commands">
        <Command>
          <CommandInput placeholder="Search" />
        </Command>
      </CommandDialog>,
    );

    expect(document.querySelector('[data-slot="dialog-title"]')).toBeNull();
    expect(document.querySelector('[data-slot="dialog-description"]')).toBeNull();
  });

  it("links the open dialog to its accessible title and description", () => {
    renderDialog(
      <CommandDialog open title="Command Palette" description="Search commands">
        <Command>
          <CommandInput placeholder="Search" />
        </Command>
      </CommandDialog>,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const title = document.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    const description = document.querySelector<HTMLElement>('[data-slot="dialog-description"]');

    expect(dialog).not.toBeNull();
    expect(title).not.toBeNull();
    expect(description).not.toBeNull();
    expect(dialog?.contains(title)).toBe(true);
    expect(dialog?.contains(description)).toBe(true);
    expect(dialog?.getAttribute("aria-labelledby")).toBe(title?.id);
    expect(dialog?.getAttribute("aria-describedby")).toBe(description?.id);
  });
});
