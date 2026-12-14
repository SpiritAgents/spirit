/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { SessionChromeBreadcrumb } from "./session-chrome-breadcrumb.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("SessionChromeBreadcrumb", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function renderTree(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
    return host;
  }

  it("renders a non-interactive span instead of a dead button when onRenameStart is omitted", () => {
    const container = renderTree(<SessionChromeBreadcrumb sessionTitle="Release Checklist" />);

    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("Release Checklist");
  });

  it("triggers onRenameStart on Enter, F2, and double-click when interactive", () => {
    const onRenameStart = vi.fn();
    const container = renderTree(
      <SessionChromeBreadcrumb sessionTitle="Release Checklist" onRenameStart={onRenameStart} />,
    );

    const button = container.querySelector<HTMLButtonElement>("button");
    expect(button).not.toBeNull();
    expect(button?.className).toContain("focus-visible:ring-2");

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
