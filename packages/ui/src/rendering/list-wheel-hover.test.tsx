/** @vitest-environment jsdom */

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Command, CommandInput, CommandItem, CommandList } from "../command.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../context-menu.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select.js";
import { render } from "../test/render.js";
import { observeListWheelHover } from "./list-wheel-hover.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("observeListWheelHover", () => {
  it("deduplicates overlapping observers on the same list and selector", () => {
    vi.useFakeTimers();
    const list = document.createElement("div");
    const row = document.createElement("div");
    row.setAttribute("role", "option");
    list.append(row);
    document.body.append(list);

    const moves = vi.fn();
    row.addEventListener("pointermove", moves);
    const originalHitTest = document.elementFromPoint;
    document.elementFromPoint = () => row;

    const stopA = observeListWheelHover(list, "[role=option]");
    const stopB = observeListWheelHover(list, "[role=option]");
    try {
      list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, clientX: 20, clientY: 20 }));
      vi.advanceTimersToNextFrame();
      expect(moves).toHaveBeenCalledTimes(1);

      stopA();
      list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, clientX: 20, clientY: 20 }));
      vi.advanceTimersToNextFrame();
      expect(moves).toHaveBeenCalledTimes(2);

      stopB();
      list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, clientX: 20, clientY: 20 }));
      vi.advanceTimersToNextFrame();
      expect(moves).toHaveBeenCalledTimes(2);
    } finally {
      stopA();
      stopB();
      document.elementFromPoint = originalHitTest;
      list.remove();
    }
  });
});

describe("default wheel hover across UI primitives", () => {
  it("updates Select highlight during stationary-pointer wheel scroll without snapping scrollTop", async () => {
    vi.useFakeTimers();
    render(
      <Select value="item-1" onValueChange={vi.fn()}>
        <SelectTrigger aria-label="Choose item">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Array.from({ length: 12 }, (_, index) => (
            <SelectItem key={index} value={`item-${index + 1}`}>
              {`Item ${index + 1}`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Choose item"]')!;
    await act(async () => {
      trigger.click();
    });

    const viewport = document.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    const options = Array.from(viewport.querySelectorAll<HTMLElement>("[role=option]"));
    expect(options.length).toBe(12);

    const point = { bubbles: true, clientX: 80, clientY: 120 };
    const originalHitTest = document.elementFromPoint;
    let hit: Element | null = options[1]!;
    document.elementFromPoint = (x, y) => (x === point.clientX && y === point.clientY ? hit : null);

    try {
      await act(async () => {
        options[1]!.dispatchEvent(
          new PointerEvent("pointermove", { ...point, pointerType: "mouse" }),
        );
      });
      expect(options[1]!.hasAttribute("data-highlighted")).toBe(true);

      await act(async () => {
        options[1]!.dispatchEvent(new WheelEvent("wheel", { ...point, deltaY: 120 }));
        viewport.scrollTop = 120;
        hit = options[6]!;
        viewport.dispatchEvent(new Event("scroll"));
        vi.advanceTimersToNextFrame();
      });

      expect(options[6]!.hasAttribute("data-highlighted")).toBe(true);
      expect(options[1]!.hasAttribute("data-highlighted")).toBe(false);
      expect(viewport.scrollTop).toBe(120);
    } finally {
      document.elementFromPoint = originalHitTest;
    }
  });

  it("updates CommandList highlight during wheel scroll and ignores clipped edge hover", async () => {
    vi.useFakeTimers();
    render(
      <Command filter={false}>
        <CommandInput placeholder="Filter" />
        <CommandList>
          {Array.from({ length: 10 }, (_, index) => (
            <CommandItem key={index} value={`cmd-${index + 1}`}>
              {`Command ${index + 1}`}
            </CommandItem>
          ))}
        </CommandList>
      </Command>,
    );

    const list = document.querySelector<HTMLElement>("[data-slot=command-list]")!;
    const options = Array.from(list.querySelectorAll<HTMLElement>("[role=option]"));
    expect(options.length).toBe(10);

    list.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120);
    for (const option of options) {
      option.getBoundingClientRect = () => new DOMRect(0, 10, 200, 30);
    }

    const point = { bubbles: true, clientX: 60, clientY: 60 };
    const originalHitTest = document.elementFromPoint;
    let hit: Element | null = options[1]!;
    document.elementFromPoint = (x, y) => (x === point.clientX && y === point.clientY ? hit : null);

    try {
      await act(async () => {
        options[1]!.dispatchEvent(
          new PointerEvent("pointermove", { ...point, pointerType: "mouse" }),
        );
      });
      expect(options[1]!.getAttribute("aria-selected")).toBe("true");

      await act(async () => {
        options[1]!.dispatchEvent(new WheelEvent("wheel", { ...point, deltaY: 90 }));
        list.scrollTop = 90;
        hit = options[5]!;
        list.dispatchEvent(new Event("scroll"));
        vi.advanceTimersToNextFrame();
      });

      expect(options[5]!.getAttribute("aria-selected")).toBe("true");
      expect(options[1]!.getAttribute("aria-selected")).toBe("false");

      // A partially clipped row at the bottom edge must not steal highlight and trigger scroll-into-view.
      options[8]!.getBoundingClientRect = () => new DOMRect(0, 105, 200, 30);
      await act(async () => {
        options[8]!.dispatchEvent(
          new PointerEvent("pointermove", { ...point, pointerType: "mouse" }),
        );
      });
      expect(options[8]!.getAttribute("aria-selected")).toBe("false");
      expect(options[5]!.getAttribute("aria-selected")).toBe("true");
    } finally {
      document.elementFromPoint = originalHitTest;
    }
  });

  it("updates ContextMenu highlight during stationary-pointer wheel scroll", async () => {
    vi.useFakeTimers();
    render(
      <ContextMenu>
        <ContextMenuTrigger>
          <div data-ctx-target="">Target</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {Array.from({ length: 10 }, (_, index) => (
            <ContextMenuItem key={index}>{`Action ${index + 1}`}</ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>,
    );

    const trigger = document.querySelector<HTMLElement>("[data-ctx-target]")!;
    await act(async () => {
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: 10,
          clientY: 10,
        }),
      );
    });

    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items.length).toBe(10);

    const point = { bubbles: true, clientX: 40, clientY: 80 };
    const originalHitTest = document.elementFromPoint;
    let hit: Element | null = items[1]!;
    document.elementFromPoint = (x, y) => (x === point.clientX && y === point.clientY ? hit : null);

    try {
      await act(async () => {
        items[1]!.dispatchEvent(
          new PointerEvent("pointermove", { ...point, pointerType: "mouse" }),
        );
      });
      expect(items[1]!.hasAttribute("data-highlighted")).toBe(true);

      await act(async () => {
        items[1]!.dispatchEvent(new WheelEvent("wheel", { ...point, deltaY: 100 }));
        menu.scrollTop = 100;
        hit = items[6]!;
        menu.dispatchEvent(new Event("scroll"));
        vi.advanceTimersToNextFrame();
      });

      expect(items[6]!.hasAttribute("data-highlighted")).toBe(true);
      expect(items[1]!.hasAttribute("data-highlighted")).toBe(false);
    } finally {
      document.elementFromPoint = originalHitTest;
    }
  });
});
