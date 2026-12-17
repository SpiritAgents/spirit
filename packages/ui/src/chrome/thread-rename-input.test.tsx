/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { SessionChromeBreadcrumb } from "./session-chrome-breadcrumb.js";
import { SessionListRow } from "./thread-sidebar-primitives.js";

type RenderTarget = {
  name: string;
  render(options: {
    renaming: boolean;
    onRenameCommit: () => void;
    onRenameCancel: () => void;
  }): HTMLDivElement;
};

const TARGETS: readonly RenderTarget[] = [
  {
    name: "SessionChromeBreadcrumb",
    render({ renaming, onRenameCommit, onRenameCancel }) {
      return render(
        <SessionChromeBreadcrumb
          sessionTitle="Thread Alpha"
          renaming={renaming}
          renameValue="Renamed Thread"
          onRenameCommit={onRenameCommit}
          onRenameCancel={onRenameCancel}
        />,
      );
    },
  },
  {
    name: "SessionListRow",
    render({ renaming, onRenameCommit, onRenameCancel }) {
      return render(
        <SessionListRow
          sessionKey="session-1"
          displayName="Thread Alpha"
          nested={false}
          selected={false}
          labels={{ running: "Running", blocked: "Blocked", completed: "Completed" }}
          onSelect={vi.fn()}
          renaming={renaming}
          renameValue="Renamed Thread"
          onRenameCommit={onRenameCommit}
          onRenameCancel={onRenameCancel}
        />,
      );
    },
  },
];

function dispatchKeyDown(
  target: HTMLElement,
  init: KeyboardEventInit & { keyCode?: number },
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: init.keyCode });
  }
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe.each(TARGETS)("$name rename input", (target) => {
  it("ignores Enter while IME composition is active (isComposing or keyCode 229)", () => {
    const onRenameCommit = vi.fn();
    const onRenameCancel = vi.fn();
    const container = target.render({ renaming: true, onRenameCommit, onRenameCancel });

    const input = container.querySelector<HTMLInputElement>("input")!;
    expect(input).toBeTruthy();

    const composingEnter = dispatchKeyDown(input, { key: "Enter", isComposing: true });
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(onRenameCommit).not.toHaveBeenCalled();

    const imeKeyCodeEnter = dispatchKeyDown(input, { key: "Enter", keyCode: 229 });
    expect(imeKeyCodeEnter.defaultPrevented).toBe(false);
    expect(onRenameCommit).not.toHaveBeenCalled();

    const ctrlEnter = dispatchKeyDown(input, { key: "Enter", ctrlKey: true });
    expect(ctrlEnter.defaultPrevented).toBe(false);
    expect(onRenameCommit).not.toHaveBeenCalled();

    const realEnter = dispatchKeyDown(input, { key: "Enter" });
    expect(realEnter.defaultPrevented).toBe(true);
    expect(onRenameCommit).toHaveBeenCalledTimes(1);

    act(() => {
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(onRenameCommit).toHaveBeenCalledTimes(1);
  });

  it("suppresses onBlur commit after Escape cancel and resets for subsequent rename sessions", () => {
    const onRenameCommit = vi.fn();
    const onRenameCancel = vi.fn();
    const container = target.render({ renaming: true, onRenameCommit, onRenameCancel });

    const input = container.querySelector<HTMLInputElement>("input")!;
    const escapeEvent = dispatchKeyDown(input, { key: "Escape" });
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(onRenameCancel).toHaveBeenCalledTimes(1);

    act(() => {
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    });
    expect(onRenameCommit).not.toHaveBeenCalled();

    // Even if Escape unmounts the input before blur fires, a new rename session still commits on blur.
    dispatchKeyDown(input, { key: "Escape" });
    target.render({ renaming: false, onRenameCommit, onRenameCancel });
    target.render({ renaming: true, onRenameCommit, onRenameCancel });

    const reopenedInput = container.querySelector<HTMLInputElement>("input")!;
    act(() => {
      reopenedInput.focus();
      reopenedInput.blur();
    });
    expect(onRenameCommit).toHaveBeenCalledTimes(1);
  });
});
