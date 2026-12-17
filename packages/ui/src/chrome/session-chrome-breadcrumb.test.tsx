/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { SessionChromeBreadcrumb } from "./session-chrome-breadcrumb.js";

describe("SessionChromeBreadcrumb", () => {
  it("makes the title non-interactive when renaming is unavailable", () => {
    const container = render(<SessionChromeBreadcrumb sessionTitle="Release Checklist" />);

    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("Release Checklist");
  });

  it("triggers onRenameStart on Enter, F2, and double-click when interactive", () => {
    const onRenameStart = vi.fn();
    const container = render(
      <SessionChromeBreadcrumb sessionTitle="Release Checklist" onRenameStart={onRenameStart} />,
    );

    const button = container.querySelector<HTMLButtonElement>("button");
    expect(button).not.toBeNull();

    act(() => {
      button?.click();
    });
    expect(onRenameStart).not.toHaveBeenCalled();

    act(() => {
      button?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
      button?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
      );
      button?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F2", ctrlKey: true, bubbles: true }),
      );
    });
    expect(onRenameStart).not.toHaveBeenCalled();

    act(() => {
      button?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRenameStart).toHaveBeenCalledTimes(1);

    act(() => {
      button?.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    });
    expect(onRenameStart).toHaveBeenCalledTimes(2);

    act(() => {
      button?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onRenameStart).toHaveBeenCalledTimes(3);
  });
});
