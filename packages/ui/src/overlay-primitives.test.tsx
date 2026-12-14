/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  installMacControlEnterActivationGuard,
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

  it("opens ContextMenu on macOS Control+Enter with preventDefault so focused buttons do not activate, while skipping editable inputs", () => {
    const platformSpy = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    try {
      act(() => {
        root.render(
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div>
                <button type="button">Row Action</button>
                <input type="text" aria-label="Rename" />
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem>Rename</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>,
        );
      });

      const input = container.querySelector<HTMLInputElement>("input")!;
      const inputEvent = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        input.dispatchEvent(inputEvent);
      });
      expect(inputEvent.defaultPrevented).toBe(false);
      expect(document.body.querySelector('[data-slot="context-menu-content"]')).toBeNull();

      const button = container.querySelector<HTMLButtonElement>("button")!;
      const buttonEvent = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        button.dispatchEvent(buttonEvent);
      });
      expect(buttonEvent.defaultPrevented).toBe(true);
      expect(document.body.querySelector('[data-slot="context-menu-content"]')).toBeTruthy();
    } finally {
      platformSpy.mockRestore();
    }
  });

  it("does not intercept Control+Enter on non-macOS platforms", () => {
    const platformSpy = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
    const uaSpy = vi
      .spyOn(window.navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    try {
      act(() => {
        root.render(
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button type="button">Row Action</button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem>Rename</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>,
        );
      });

      const button = container.querySelector<HTMLButtonElement>("button")!;
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        button.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(document.body.querySelector('[data-slot="context-menu-content"]')).toBeNull();
    } finally {
      platformSpy.mockRestore();
      uaSpy.mockRestore();
    }
  });

  it("installMacControlEnterActivationGuard prevents default Enter activation on standalone macOS buttons and links without affecting plain Enter or text inputs", () => {
    const platformSpy = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    const disposeFirst = installMacControlEnterActivationGuard(document);
    const disposeSecond = installMacControlEnterActivationGuard(document);
    try {
      act(() => {
        root.render(
          <div>
            <button type="button">Standalone Button</button>
            <a href="#details">Details Link</a>
            <input type="text" aria-label="Text Field" />
          </div>,
        );
      });

      const button = container.querySelector<HTMLButtonElement>("button")!;
      const link = container.querySelector<HTMLAnchorElement>("a")!;
      const input = container.querySelector<HTMLInputElement>("input")!;

      const buttonCtrlEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(buttonCtrlEnter);
      expect(buttonCtrlEnter.defaultPrevented).toBe(true);

      const linkCtrlEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(linkCtrlEnter);
      expect(linkCtrlEnter.defaultPrevented).toBe(true);

      const buttonPlainEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(buttonPlainEnter);
      expect(buttonPlainEnter.defaultPrevented).toBe(false);

      const inputCtrlEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(inputCtrlEnter);
      expect(inputCtrlEnter.defaultPrevented).toBe(false);

      // Ref-counted disposal keeps the guard active until all installers dispose.
      disposeFirst();
      const stillGuarded = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(stillGuarded);
      expect(stillGuarded.defaultPrevented).toBe(true);

      disposeSecond();
      const afterDispose = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(afterDispose);
      expect(afterDispose.defaultPrevented).toBe(false);
    } finally {
      disposeFirst();
      disposeSecond();
      platformSpy.mockRestore();
    }
  });
});
