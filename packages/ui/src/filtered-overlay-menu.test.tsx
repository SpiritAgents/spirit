/** @vitest-environment jsdom */

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DropdownMenuCheckboxItem, DropdownMenuItem } from "./dropdown-menu.js";
import { FilteredOverlayMenu, FilteredOverlayMenuTrigger } from "./filtered-overlay-menu.js";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
const originalMatchMedia = window.matchMedia;

let container: HTMLDivElement;
let root: Root;

function renderIntoContainer(element: React.ReactNode): void {
  act(() => {
    root.render(element);
  });
}

async function flushFocusScope(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function dispatchKeyDown(target: EventTarget, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    media: "",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  window.matchMedia = originalMatchMedia;
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

describe("FilteredOverlayMenu keyboard accessibility", () => {
  it("restores focus to the trigger on Escape and item selection, and honors explicit onCloseAutoFocus", async () => {
    function ControlledMenu({ customCloseFocus }: { customCloseFocus?: HTMLButtonElement | null }) {
      const [open, setOpen] = useState(true);
      const [filter, setFilter] = useState("");
      return (
        <FilteredOverlayMenu
          open={open}
          onOpenChange={setOpen}
          filterValue={filter}
          onFilterChange={setFilter}
          filterPlaceholder="Filter items"
          onCloseAutoFocus={
            customCloseFocus
              ? (event) => {
                  event.preventDefault();
                  customCloseFocus.focus();
                }
              : undefined
          }
          trigger={
            <FilteredOverlayMenuTrigger asChild>
              <button type="button">Open Menu</button>
            </FilteredOverlayMenuTrigger>
          }
        >
          <DropdownMenuItem onSelect={() => setOpen(false)}>First Action</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setOpen(false)}>Second Action</DropdownMenuItem>
        </FilteredOverlayMenu>
      );
    }

    // 1. Escape restores focus to trigger.
    renderIntoContainer(<ControlledMenu key="escape" />);
    const trigger1 = container.querySelector("button") as HTMLButtonElement;
    const filterInput1 = document.querySelector<HTMLInputElement>(
      'input[placeholder="Filter items"]',
    )!;
    act(() => {
      filterInput1.focus();
    });

    dispatchKeyDown(filterInput1, "Escape");
    await flushFocusScope();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger1);

    // 2. Selecting a menu item restores focus to trigger.
    renderIntoContainer(<ControlledMenu key="select" />);
    const trigger2 = container.querySelector("button") as HTMLButtonElement;
    const firstItem = document.querySelector<HTMLElement>('[role="menuitem"]')!;
    act(() => {
      firstItem.focus();
    });
    dispatchKeyDown(firstItem, "Enter");
    await flushFocusScope();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger2);

    // 3. Explicit caller onCloseAutoFocus override can redirect focus elsewhere.
    const externalTarget = document.createElement("button");
    externalTarget.type = "button";
    document.body.appendChild(externalTarget);

    try {
      renderIntoContainer(<ControlledMenu key="custom" customCloseFocus={externalTarget} />);
      const filterInput3 = document.querySelector<HTMLInputElement>(
        'input[placeholder="Filter items"]',
      )!;
      act(() => {
        filterInput3.focus();
      });
      dispatchKeyDown(filterInput3, "Escape");
      await flushFocusScope();
      expect(document.activeElement).toBe(externalTarget);
    } finally {
      externalTarget.remove();
    }
  });

  it("navigates menuitem, menuitemcheckbox, and menuitemradio entries and skips disabled items when filtered", () => {
    renderIntoContainer(
      <FilteredOverlayMenu
        open
        filterValue=""
        onFilterChange={() => {}}
        filterPlaceholder="Search entries"
        trigger={
          <FilteredOverlayMenuTrigger asChild>
            <button type="button">Trigger</button>
          </FilteredOverlayMenuTrigger>
        }
      >
        <DropdownMenuItem>Plain Item</DropdownMenuItem>
        <DropdownMenuCheckboxItem checked>Checkbox Item</DropdownMenuCheckboxItem>
        <DropdownMenuItem disabled>Disabled Item</DropdownMenuItem>
        <DropdownMenuPrimitive.RadioGroup value="a">
          <DropdownMenuPrimitive.RadioItem value="a">Radio Item</DropdownMenuPrimitive.RadioItem>
        </DropdownMenuPrimitive.RadioGroup>
      </FilteredOverlayMenu>,
    );

    const filterInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="Search entries"]',
    )!;
    const plainItem = document.querySelector<HTMLElement>(
      '[role="menuitem"]:not([data-disabled])',
    )!;
    const checkboxItem = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    const radioItem = document.querySelector<HTMLElement>('[role="menuitemradio"]')!;

    act(() => {
      filterInput.focus();
    });

    dispatchKeyDown(filterInput, "ArrowDown");
    expect(document.activeElement).toBe(plainItem);

    dispatchKeyDown(plainItem, "ArrowDown");
    expect(document.activeElement).toBe(checkboxItem);

    dispatchKeyDown(checkboxItem, "ArrowDown");
    expect(document.activeElement).toBe(radioItem);

    dispatchKeyDown(radioItem, "ArrowUp");
    expect(document.activeElement).toBe(checkboxItem);

    dispatchKeyDown(checkboxItem, "ArrowUp");
    expect(document.activeElement).toBe(plainItem);

    dispatchKeyDown(plainItem, "ArrowUp");
    expect(document.activeElement).toBe(filterInput);
  });

  it("delegates ArrowUp and ArrowDown to Radix when filter is hidden, including checkbox and footer items", async () => {
    renderIntoContainer(
      <FilteredOverlayMenu
        open
        trigger={
          <FilteredOverlayMenuTrigger asChild>
            <button type="button">Trigger</button>
          </FilteredOverlayMenuTrigger>
        }
        footer={<DropdownMenuItem>Footer Action</DropdownMenuItem>}
      >
        <DropdownMenuItem>Alpha</DropdownMenuItem>
        <DropdownMenuCheckboxItem checked>Beta Checkbox</DropdownMenuCheckboxItem>
      </FilteredOverlayMenu>,
    );

    const alphaItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (element) => element.textContent === "Alpha",
    )!;
    const betaCheckbox = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    const footerAction = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((element) => element.textContent === "Footer Action")!;

    act(() => {
      alphaItem.focus();
    });
    // ArrowDown flows through Radix from Alpha -> Beta Checkbox -> Footer Action.
    dispatchKeyDown(alphaItem, "ArrowDown");
    await flushFocusScope();
    expect(document.activeElement).toBe(betaCheckbox);

    dispatchKeyDown(betaCheckbox, "ArrowDown");
    await flushFocusScope();
    expect(document.activeElement).toBe(footerAction);

    // ArrowUp flows back through Radix without dead-ending.
    dispatchKeyDown(footerAction, "ArrowUp");
    await flushFocusScope();
    expect(document.activeElement).toBe(betaCheckbox);

    dispatchKeyDown(betaCheckbox, "ArrowUp");
    await flushFocusScope();
    expect(document.activeElement).toBe(alphaItem);
  });
});
