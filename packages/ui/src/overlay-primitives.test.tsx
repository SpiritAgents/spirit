/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./context-menu.js";
import { Menubar, MenubarContent, MenubarItem, MenubarMenu, MenubarTrigger } from "./menubar.js";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.js";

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

describe("overlay focus and viewport scroll primitives", () => {
  it("renders visible keyboard focus styling on MenubarTrigger", () => {
    act(() => {
      root.render(
        <Menubar>
          <MenubarMenu>
            <MenubarTrigger>File</MenubarTrigger>
            <MenubarContent>
              <MenubarItem>New</MenubarItem>
            </MenubarContent>
          </MenubarMenu>
        </Menubar>,
      );
    });

    const trigger = container.querySelector<HTMLElement>('[data-slot="menubar-trigger"]')!;
    expect(trigger).toBeTruthy();
    expect(trigger.className).toContain("focus:bg-canvas-hover");
    expect(trigger.className).toContain("focus-visible:ring-2");
    expect(trigger.className).toContain("focus-visible:ring-ring/50");
  });

  it("caps ContextMenuContent height to available viewport space with vertical scrolling", () => {
    act(() => {
      root.render(
        <ContextMenu>
          <ContextMenuTrigger>Right click</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Copy</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>,
      );
    });

    const trigger = container.querySelector<HTMLElement>('[data-slot="context-menu-trigger"]')!;
    act(() => {
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
    });

    const content = document.body.querySelector<HTMLElement>('[data-slot="context-menu-content"]')!;
    expect(content).toBeTruthy();
    expect(content.className).toContain(
      "max-h-[var(--radix-context-menu-content-available-height)]",
    );
    expect(content.className).toContain("overflow-y-auto");
  });

  it("applies outline-none to PopoverContent", () => {
    act(() => {
      root.render(
        <Popover open>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>Body</PopoverContent>
        </Popover>,
      );
    });

    const content = document.body.querySelector<HTMLElement>('[data-slot="popover-content"]')!;
    expect(content).toBeTruthy();
    expect(content.className).toContain("outline-none");
  });
});
