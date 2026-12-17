/** @vitest-environment jsdom */

import { act, StrictMode, useCallback, useRef, useState } from "react";
import { expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { scrollAreaViewport, useStickyHeaderPinned } from "./use-sticky-header-pinned.js";

function Harness({ enabled, id }: { enabled: boolean; id: string }) {
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const getScrollViewport = useCallback(() => scrollAreaViewport(scrollRoot), [scrollRoot]);
  const pinned = useStickyHeaderPinned(sentinelRef, getScrollViewport, enabled);

  return (
    <div data-pinned={pinned}>
      <div key={id} ref={setScrollRoot}>
        <div data-radix-scroll-area-viewport="" id={id}>
          <div ref={sentinelRef} />
        </div>
      </div>
    </div>
  );
}

it("observes the current scroll viewport across swaps and resets pinning while disabled", () => {
  class Observer {
    target?: Element;
    constructor(
      private readonly notify: (entries: { isIntersecting: boolean }[]) => void,
      private readonly options: IntersectionObserverInit,
    ) {}

    observe(target: Element) {
      expect(this.options.root).toBe(target.parentElement);
      this.target = target;
      active.add(this);
    }

    disconnect() {
      active.delete(this);
    }

    trigger(isIntersecting: boolean) {
      act(() => this.notify([{ isIntersecting }]));
    }
  }
  const active = new Set<Observer>();
  vi.stubGlobal("IntersectionObserver", Observer);

  const show = (id: string, enabled = true) =>
    render(
      <StrictMode>
        <Harness id={id} enabled={enabled} />
      </StrictMode>,
    );
  const host = show("first");
  const status = () => host.firstElementChild?.getAttribute("data-pinned");
  const observer = (id: string) => {
    const sentinel = host.querySelector(`#${id} > div`)!;
    expect(active.size).toBe(1);
    const [current] = active;
    expect(current.target).toBe(sentinel);
    return current;
  };
  const first = observer("first");
  expect(status()).toBe("false");
  first.trigger(false);
  expect(status()).toBe("true");
  first.trigger(true);
  expect(status()).toBe("false");

  show("second");
  observer("second").trigger(false);
  expect(status()).toBe("true");
  show("second", false);
  expect(status()).toBe("false");
  expect(active.size).toBe(0);

  show("second");
  expect(status()).toBe("false");
  observer("second").trigger(false);
  expect(status()).toBe("true");
});
