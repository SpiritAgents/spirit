/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  installMacControlEnterActivationGuard,
} from "./context-menu.js";
import { render } from "./test/render.js";

function pressEnter(target: HTMLElement, ctrlKey = true) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    ctrlKey,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("Context menu keyboard activation", () => {
  it.each([
    { platform: "MacIntel", opens: true },
    { platform: "Win32", opens: false },
  ])(
    "handles Control+Enter on $platform without intercepting text input",
    ({ platform, opens }) => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(platform);
      const container = render(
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

      expect(pressEnter(container.querySelector("input")!)).toBe(false);
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(pressEnter(container.querySelector("button")!)).toBe(opens);
      expect(Boolean(document.querySelector('[role="menu"]'))).toBe(opens);
    },
  );

  it("guards macOS button and link activation until the last installer disposes", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const disposeFirst = installMacControlEnterActivationGuard(document);
    const disposeSecond = installMacControlEnterActivationGuard(document);
    try {
      const container = render(
        <div>
          <button type="button">Standalone Button</button>
          <a href="#details">Details Link</a>
          <input type="text" aria-label="Text Field" />
        </div>,
      );

      const button = container.querySelector("button")!;
      expect(pressEnter(button)).toBe(true);
      expect(pressEnter(container.querySelector("a")!)).toBe(true);
      expect(pressEnter(button, false)).toBe(false);
      expect(pressEnter(container.querySelector("input")!)).toBe(false);

      disposeFirst();
      expect(pressEnter(button)).toBe(true);
      disposeSecond();
      expect(pressEnter(button)).toBe(false);
    } finally {
      disposeFirst();
      disposeSecond();
    }
  });
});
