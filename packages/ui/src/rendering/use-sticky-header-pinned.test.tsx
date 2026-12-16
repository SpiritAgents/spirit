/** @vitest-environment jsdom */

import { act, StrictMode, useCallback, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { scrollAreaViewport, useStickyHeaderPinned } from "./use-sticky-header-pinned.js";

type MockObserverRecord = {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed: Element[];
  disconnected: boolean;
  trigger: (isIntersecting: boolean) => void;
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("useStickyHeaderPinned", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;
  let observers: MockObserverRecord[] = [];

  beforeEach(() => {
    observers = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class MockIntersectionObserver implements IntersectionObserver {
        readonly root: Element | Document | null;
        readonly rootMargin = "0px";
        readonly scrollMargin = "0px";
        readonly thresholds: ReadonlyArray<number>;
        private readonly record: MockObserverRecord;

        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          this.root = options?.root ?? null;
          this.thresholds = Array.isArray(options?.threshold)
            ? options.threshold
            : [options?.threshold ?? 0];
          const record: MockObserverRecord = {
            callback,
            options,
            observed: [],
            disconnected: false,
            trigger: (isIntersecting: boolean) => {
              const target = record.observed[0];
              if (!target || record.disconnected) {
                return;
              }
              callback(
                [
                  {
                    isIntersecting,
                    target,
                  } as IntersectionObserverEntry,
                ],
                this,
              );
            },
          };
          this.record = record;
          observers.push(record);
        }

        observe(target: Element): void {
          this.record.observed.push(target);
        }

        unobserve(target: Element): void {
          this.record.observed = this.record.observed.filter((item) => item !== target);
        }

        disconnect(): void {
          this.record.disconnected = true;
        }

        takeRecords(): IntersectionObserverEntry[] {
          return [];
        }
      },
    );

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    vi.unstubAllGlobals();
  });

  function Harness({
    enabled = true,
    scrollRootKey = "first",
  }: {
    enabled?: boolean;
    scrollRootKey?: string;
  }) {
    const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    const getScrollViewport = useCallback(() => scrollAreaViewport(scrollRoot), [scrollRoot]);
    const pinned = useStickyHeaderPinned(sentinelRef, getScrollViewport, enabled);

    return (
      <div data-pinned={String(pinned)}>
        <div key={scrollRootKey} ref={setScrollRoot} data-testid={`root-${scrollRootKey}`}>
          <div data-radix-scroll-area-viewport="" data-testid={`viewport-${scrollRootKey}`}>
            <div ref={sentinelRef} data-testid="sentinel" />
          </div>
        </div>
      </div>
    );
  }

  it("attaches IntersectionObserver once a callback-ref scroll root mounts and re-attaches when it swaps", () => {
    act(() => {
      root?.render(
        <StrictMode>
          <Harness scrollRootKey="first" />
        </StrictMode>,
      );
    });

    const firstViewport = host!.querySelector<HTMLDivElement>('[data-testid="viewport-first"]')!;
    const firstSentinel = host!.querySelector<HTMLDivElement>('[data-testid="sentinel"]')!;
    const activeObservers = observers.filter((observer) => !observer.disconnected);
    expect(activeObservers).toHaveLength(1);
    expect(activeObservers[0]!.options?.root).toBe(firstViewport);
    expect(activeObservers[0]!.observed).toEqual([firstSentinel]);

    const status = () => host!.querySelector<HTMLDivElement>("[data-pinned]")!.dataset.pinned;
    expect(status()).toBe("false");

    act(() => {
      activeObservers[0]!.trigger(false);
    });
    expect(status()).toBe("true");

    act(() => {
      activeObservers[0]!.trigger(true);
    });
    expect(status()).toBe("false");

    // Swapping the scroll root disconnects the prior observer and attaches to the new viewport.
    act(() => {
      root?.render(
        <StrictMode>
          <Harness scrollRootKey="second" />
        </StrictMode>,
      );
    });

    const secondViewport = host!.querySelector<HTMLDivElement>('[data-testid="viewport-second"]')!;
    const secondSentinel = host!.querySelector<HTMLDivElement>('[data-testid="sentinel"]')!;
    expect(activeObservers[0]!.disconnected).toBe(true);

    const nextActiveObservers = observers.filter((observer) => !observer.disconnected);
    expect(nextActiveObservers).toHaveLength(1);
    expect(nextActiveObservers[0]!.options?.root).toBe(secondViewport);
    expect(nextActiveObservers[0]!.observed).toEqual([secondSentinel]);

    act(() => {
      nextActiveObservers[0]!.trigger(false);
    });
    expect(status()).toBe("true");
  });

  it("resets pinned state immediately when disabled and disconnects the observer", () => {
    act(() => {
      root?.render(<Harness enabled />);
    });

    const status = () => host!.querySelector<HTMLDivElement>("[data-pinned]")!.dataset.pinned;
    const firstActive = observers.find((observer) => !observer.disconnected)!;
    expect(firstActive).toBeDefined();

    act(() => {
      firstActive.trigger(false);
    });
    expect(status()).toBe("true");

    act(() => {
      root?.render(<Harness enabled={false} />);
    });
    expect(status()).toBe("false");
    expect(firstActive.disconnected).toBe(true);

    // Re-enabling starts unpinned until the newly attached observer reports otherwise.
    act(() => {
      root?.render(<Harness enabled />);
    });
    expect(status()).toBe("false");
    const reattached = observers.filter((observer) => !observer.disconnected);
    expect(reattached).toHaveLength(1);

    act(() => {
      reattached[0]!.trigger(false);
    });
    expect(status()).toBe("true");
  });
});
