/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { ApprovalLevelMenu } from "./chrome/approval-level-menu.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu.js";
import { render } from "./test/render.js";
import { TooltipProvider } from "./tooltip.js";

async function pressKey(key: string) {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

describe("Dropdown menu interaction", () => {
  it("restores the trigger hint when Escape returns keyboard focus from the menu", async () => {
    vi.useFakeTimers();
    const host = render(
      <TooltipProvider>
        <ApprovalLevelMenu
          approvalLevel="default"
          labels={{
            selectApprovalLevel: "Choose",
            defaultLevel: "Default",
            bypassApproval: "Bypass",
          }}
          onApprovalLevelChange={vi.fn()}
        />
      </TooltipProvider>,
    );
    const trigger = host.querySelector("button")!;
    const hint = () => document.getElementById(trigger.getAttribute("aria-describedby") ?? "");
    await pressKey("Tab");
    act(() => trigger.focus());
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(hint()?.role).toBe("tooltip");
    await pressKey("ArrowDown");
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    expect(hint()).toBeNull();
    await pressKey("Escape");
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(document.activeElement).toBe(trigger);
    expect(hint()?.role).toBe("tooltip");
  });

  it("respects a child button's disabled state on pointer down, before a click", () => {
    const onOpenChange = vi.fn();
    function view(disabled: boolean) {
      return (
        <DropdownMenu onOpenChange={onOpenChange}>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={disabled}>
              Actions
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Rename</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      );
    }

    const host = render(view(true));
    const press = () => {
      act(() => {
        host
          .querySelector("button")!
          .dispatchEvent(
            new PointerEvent("pointerdown", { button: 0, bubbles: true, cancelable: true }),
          );
      });
    };
    press();
    expect(onOpenChange).not.toHaveBeenCalled();

    render(view(false));
    press();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });

  it("keeps Escape local to a submenu and returns focus to the original trigger after selection", async () => {
    const select = vi.fn();
    const host = render(
      <DropdownMenu>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onSelect={select}>Rename</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = host.querySelector("button")!;
    act(() => trigger.focus());
    await pressKey("ArrowDown");
    const parentItem = document.activeElement;
    expect(parentItem?.textContent).toBe("More");
    await pressKey("ArrowRight");
    expect(document.activeElement?.textContent).toBe("Rename");
    await pressKey("Escape");
    expect(document.activeElement).toBe(parentItem);

    await pressKey("ArrowRight");
    await pressKey("Enter");
    expect(select).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("activates a sibling on the first click after moving straight off an open submenu trigger", async () => {
    const select = vi.fn();
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={select}>Preferences</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Layout</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>Reset Layout</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const [preferences, layout] = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    await act(async () => layout.click());
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2);

    const mouse = {
      pointerType: "mouse",
      clientX: 30,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    };
    await act(async () => {
      layout.dispatchEvent(new PointerEvent("pointermove", { ...mouse, clientY: 40 }));
      layout.dispatchEvent(
        new PointerEvent("pointerout", { ...mouse, relatedTarget: preferences }),
      );
      layout.dispatchEvent(
        new PointerEvent("pointerleave", { ...mouse, relatedTarget: preferences, bubbles: false }),
      );
      preferences.dispatchEvent(new PointerEvent("pointermove", mouse));
      preferences.dispatchEvent(new PointerEvent("pointerdown", mouse));
      preferences.dispatchEvent(new PointerEvent("pointerup", mouse));
      preferences.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 1 }));
    });
    expect(select).toHaveBeenCalledTimes(1);
  });
});
