/** @vitest-environment jsdom */

import "../components/setup";

import { act, renderHook } from "@testing-library/react";
import type { ComponentRef, RefObject } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { ScrollArea } from "@spiritagent/ui/scroll-area";
import { useConversationSessionScrollTail } from "@/hooks/useConversationSessionScrollTail";

function createScrollAreaRef(metrics: {
  clientHeight: number;
  scrollHeight: number;
  scrollTop?: number;
}) {
  const root = document.createElement("div");
  const viewport = document.createElement("div");
  viewport.setAttribute("data-slot", "scroll-area-viewport");
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: metrics.clientHeight,
  });
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: metrics.scrollHeight,
  });
  let scrollTop = metrics.scrollTop ?? 0;
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  root.appendChild(viewport);
  return {
    ref: { current: root } as unknown as RefObject<ComponentRef<typeof ScrollArea> | null>,
    viewport,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useConversationSessionScrollTail", () => {
  test("reveals immediately without rAF settling when a streaming thread fits inside the viewport", () => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const { ref } = createScrollAreaRef({ clientHeight: 600, scrollHeight: 240, scrollTop: 0 });

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useConversationSessionScrollTail({
          scrollAreaRef: ref,
          contentKey: "session-new:main:e0",
          enabled,
          streaming: true,
        }),
      { initialProps: { enabled: false } },
    );

    expect(result.current.listSettling).toBe(false);

    rerender({ enabled: true });

    expect(result.current.listSettling).toBe(false);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  test("keeps rAF settling when entering an overflowing streaming thread", () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const { ref } = createScrollAreaRef({ clientHeight: 600, scrollHeight: 2400, scrollTop: 0 });

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useConversationSessionScrollTail({
          scrollAreaRef: ref,
          contentKey: "session-long:main:e0",
          enabled,
          streaming: true,
        }),
      { initialProps: { enabled: false } },
    );

    rerender({ enabled: true });

    expect(result.current.listSettling).toBe(true);
    expect(callbacks.length).toBe(1);

    act(() => {
      callbacks.shift()!(16);
    });
    expect(result.current.listSettling).toBe(false);
  });
});
