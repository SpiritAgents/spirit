/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "./animated-collapse.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

describe("AnimatedCollapseTrigger", () => {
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

  it("composes caller onClick with collapse toggling", () => {
    const onClick = vi.fn();
    const onOpenChange = vi.fn();
    const container = renderTree(
      <AnimatedCollapse defaultOpen={false} onOpenChange={onOpenChange}>
        <AnimatedCollapseTrigger onClick={onClick}>Details</AnimatedCollapseTrigger>
        <AnimatedCollapseContent>Body</AnimatedCollapseContent>
      </AnimatedCollapse>,
    );

    const trigger = container.querySelector("button");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      trigger?.click();
    });

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  });

  it("skips toggling when caller onClick calls preventDefault()", () => {
    const onOpenChange = vi.fn();
    const container = renderTree(
      <AnimatedCollapse defaultOpen={false} onOpenChange={onOpenChange}>
        <AnimatedCollapseTrigger onClick={(event) => event.preventDefault()}>
          Details
        </AnimatedCollapseTrigger>
        <AnimatedCollapseContent>Body</AnimatedCollapseContent>
      </AnimatedCollapse>,
    );

    const trigger = container.querySelector("button");
    act(() => {
      trigger?.click();
    });

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
  });
});
