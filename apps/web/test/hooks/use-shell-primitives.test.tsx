/** @vitest-environment jsdom */

import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceProvider, useAppearance } from "@/hooks/useAppearance";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { useTruncatedElement } from "@/hooks/use-truncated-element";
import { APPEARANCE_STORAGE_KEY } from "@/lib/appearance";
import { applyReduceMotionToDocument, REDUCE_MOTION_CLASS } from "@/lib/reduce-motion";

describe("usePrefersReducedMotion", () => {
  afterEach(() => {
    document.documentElement.classList.remove(REDUCE_MOTION_CLASS);
  });

  it("reads initial reduced-motion state and reacts to external document preference changes", () => {
    document.documentElement.classList.remove(REDUCE_MOTION_CLASS);
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);

    act(() => {
      applyReduceMotionToDocument("on");
    });
    expect(result.current).toBe(true);

    act(() => {
      applyReduceMotionToDocument("off");
    });
    expect(result.current).toBe(false);
  });
});

describe("useTruncatedElement", () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  let observedTargets: Element[] = [];
  let disconnectedCount = 0;
  let resizeCallbacks: Array<() => void> = [];

  beforeEach(() => {
    observedTargets = [];
    disconnectedCount = 0;
    resizeCallbacks = [];
    globalThis.ResizeObserver = class {
      private cb: () => void;
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver);
        resizeCallbacks.push(this.cb);
      }
      observe(target: Element) {
        observedTargets.push(target);
      }
      unobserve() {}
      disconnect() {
        disconnectedCount += 1;
      }
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it("attaches and cleans up ResizeObserver across conditional mounting and DOM node replacement", () => {
    function Harness({ show, nodeKey, label }: { show: boolean; nodeKey: string; label: string }) {
      const { ref, isTruncated } = useTruncatedElement<HTMLSpanElement>(label);
      return (
        <div data-truncated={String(isTruncated)}>
          {show ? (
            <span key={nodeKey} ref={ref} data-testid="label">
              {label}
            </span>
          ) : null}
        </div>
      );
    }

    const { container, rerender, unmount } = render(
      <Harness show={false} nodeKey="a" label="short" />,
    );
    expect(observedTargets).toHaveLength(0);
    expect(container.firstElementChild?.getAttribute("data-truncated")).toBe("false");

    // Conditionally mount the observed element after initial render.
    rerender(<Harness show nodeKey="a" label="long-text" />);
    expect(observedTargets).toHaveLength(1);
    const firstSpan = container.querySelector('[data-testid="label"]') as HTMLSpanElement;
    expect(observedTargets[0]).toBe(firstSpan);

    Object.defineProperty(firstSpan, "scrollWidth", { configurable: true, value: 200 });
    Object.defineProperty(firstSpan, "clientWidth", { configurable: true, value: 80 });
    act(() => {
      resizeCallbacks.at(-1)?.();
    });
    expect(container.firstElementChild?.getAttribute("data-truncated")).toBe("true");

    // Replacing the DOM node disconnects the previous ResizeObserver and observes the new node.
    rerender(<Harness show nodeKey="b" label="long-text" />);
    expect(disconnectedCount).toBe(1);
    expect(observedTargets).toHaveLength(2);
    const secondSpan = container.querySelector('[data-testid="label"]') as HTMLSpanElement;
    expect(observedTargets[1]).toBe(secondSpan);
    expect(secondSpan).not.toBe(firstSpan);

    unmount();
    expect(disconnectedCount).toBe(2);
  });
});

describe("AppearanceProvider", () => {
  beforeEach(() => {
    window.localStorage.removeItem(APPEARANCE_STORAGE_KEY);
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    window.localStorage.removeItem(APPEARANCE_STORAGE_KEY);
    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    document.documentElement.className = "";
    delete document.documentElement.dataset.spiritAppearance;
  });

  it("invokes syncWindowFrame once when switching to system and ignores stale onSystemDarkResolved after switching away", async () => {
    const syncResolvers: Array<(realDark: boolean) => void> = [];
    const syncWindowFrame = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          syncResolvers.push(resolve);
        }),
    );

    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: {
        platform: "darwin",
        readOsPrefersDark: () => false,
        flushRendererStorage: vi.fn(),
        syncWindowFrame,
      },
    });
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, "light");

    const { result, unmount } = renderHook(() => useAppearance(), {
      wrapper: ({ children }) => <AppearanceProvider>{children}</AppearanceProvider>,
    });

    // Initial mount syncs "light" once.
    expect(syncWindowFrame).toHaveBeenCalledTimes(1);
    syncWindowFrame.mockClear();

    // Switching to "system" sends exactly one IPC (not two).
    act(() => {
      result.current.setAppearance("system");
    });
    expect(syncWindowFrame).toHaveBeenCalledTimes(1);
    expect(result.current.resolvedDark).toBe(false);

    // Switch back to "light" before the "system" IPC resolves.
    act(() => {
      result.current.setAppearance("light");
    });
    expect(syncWindowFrame).toHaveBeenCalledTimes(2);

    // Resolve the stale "system" IPC with dark=true — must not overwrite state after cleanup.
    await act(async () => {
      syncResolvers[1]?.(true);
      await Promise.resolve();
    });
    expect(result.current.appearance).toBe("light");
    expect(result.current.resolvedDark).toBe(false);

    // Switch to "system" again, then unmount before IPC resolves.
    act(() => {
      result.current.setAppearance("system");
    });
    unmount();
    await act(async () => {
      syncResolvers.at(-1)?.(true);
      await Promise.resolve();
    });
  });
});
