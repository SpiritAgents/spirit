/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import { useRef, type ComponentRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ScrollArea } from "@spiritagent/ui/scroll-area";
import {
  useConversationStreamScrollTail,
  type UseConversationStreamScrollTailResult,
} from "@/hooks/useConversationStreamScrollTail";

type ResizeCallback = () => void;

let resizeCallbacks: ResizeCallback[] = [];
let originalResizeObserver: typeof globalThis.ResizeObserver | undefined;

beforeEach(() => {
  resizeCallbacks = [];
  originalResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class MockResizeObserver {
    private readonly cb: ResizeCallback;
    constructor(cb: ResizeCallback) {
      this.cb = cb;
      resizeCallbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      resizeCallbacks = resizeCallbacks.filter((item) => item !== this.cb);
    }
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  if (originalResizeObserver) {
    globalThis.ResizeObserver = originalResizeObserver;
  }
});

function triggerResizeObservers() {
  for (const cb of resizeCallbacks.slice()) {
    cb();
  }
}

function Harness({
  isBusy,
  onReady,
}: {
  isBusy: boolean;
  onReady: (api: UseConversationStreamScrollTailResult, viewport: HTMLDivElement) => void;
}) {
  const scrollAreaRef = useRef<ComponentRef<typeof ScrollArea> | null>(null);
  const api = useConversationStreamScrollTail({
    scrollAreaRef,
    messages: [],
    pendingAuxState: undefined,
    isBusy,
    scrollBedPaddingPx: 120,
    enabled: true,
  });

  return (
    <div
      ref={(node) => {
        scrollAreaRef.current = node as ComponentRef<typeof ScrollArea> | null;
        const viewport = node?.querySelector<HTMLDivElement>("[data-slot=scroll-area-viewport]");
        if (viewport) {
          onReady(api, viewport);
        }
      }}
    >
      <div data-slot="scroll-area-viewport">
        <div data-testid="content" />
      </div>
    </div>
  );
}

function setViewportMetrics(
  viewport: HTMLDivElement,
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number; clientWidth?: number },
) {
  let currentTop = metrics.scrollTop;
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    get: () => currentTop,
    set: (v: number) => {
      currentTop = v;
    },
  });
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: metrics.scrollHeight,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: metrics.clientHeight,
  });
  Object.defineProperty(viewport, "clientWidth", {
    configurable: true,
    value: metrics.clientWidth ?? 800,
  });
}

test("idle content height growth does not slam scrollTop to bottom and releases followingTail when pushed past threshold", () => {
  let latestApi!: UseConversationStreamScrollTailResult;
  let viewport!: HTMLDivElement;

  render(
    <Harness
      isBusy={false}
      onReady={(api, vp) => {
        latestApi = api;
        viewport = vp;
      }}
    />,
  );

  // Initially sitting at bottom of a finished idle session (stickToBottom=true); establish initial viewport size.
  setViewportMetrics(viewport, { scrollTop: 500, scrollHeight: 1200, clientHeight: 700 });
  act(() => {
    triggerResizeObservers();
  });
  expect(viewport.scrollTop).toBe(500);
  expect(latestApi.followingTail).toBe(true);

  // User manually expands a Thinking / MCP App card: content grows +400px while viewport size is unchanged.
  setViewportMetrics(viewport, { scrollTop: 500, scrollHeight: 1600, clientHeight: 700 });
  act(() => {
    latestApi.pinScrollToTail();
    triggerResizeObservers();
  });

  expect(viewport.scrollTop).toBe(500);
  expect(latestApi.followingTail).toBe(false);

  act(() => {
    latestApi.pinScrollToTail(true, "auto");
  });
  expect(viewport.scrollTop).toBe(900);
  expect(latestApi.followingTail).toBe(true);
});

test("streaming content growth smoothly chases the bottom while idle viewport resizes re-pin immediately", () => {
  let latestApi!: UseConversationStreamScrollTailResult;
  let viewport!: HTMLDivElement;
  let nowMs = 1000;
  const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    const index = rafQueue.findIndex((item) => item.id === id);
    if (index >= 0) {
      rafQueue.splice(index, 1);
    }
  });
  const stepRaf = (deltaMs: number) => {
    nowMs += deltaMs;
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const item of batch) {
      item.cb(nowMs);
    }
  };

  try {
    const { rerender } = render(
      <Harness
        isBusy={false}
        onReady={(api, vp) => {
          latestApi = api;
          viewport = vp;
        }}
      />,
    );

    setViewportMetrics(viewport, {
      scrollTop: 500,
      scrollHeight: 1200,
      clientHeight: 700,
      clientWidth: 800,
    });
    act(() => {
      stepRaf(16);
      triggerResizeObservers();
    });

    // Viewport height shrinks while sticking in an idle session -> must re-pin immediately (1200 - 550 = 650).
    setViewportMetrics(viewport, {
      scrollTop: 500,
      scrollHeight: 1200,
      clientHeight: 550,
      clientWidth: 800,
    });
    act(() => {
      triggerResizeObservers();
    });
    expect(viewport.scrollTop).toBe(650);

    // During active streaming (isBusy=true), virtual list totalSize changes smoothly chase toward 950.
    rerender(
      <Harness
        isBusy={true}
        onReady={(api, vp) => {
          latestApi = api;
          viewport = vp;
        }}
      />,
    );
    setViewportMetrics(viewport, {
      scrollTop: 650,
      scrollHeight: 1500,
      clientHeight: 550,
      clientWidth: 800,
    });
    act(() => {
      latestApi.pinScrollToTail();
    });
    act(() => {
      stepRaf(16);
    });
    expect(viewport.scrollTop).toBeGreaterThan(650);
    expect(viewport.scrollTop).toBeLessThan(950);

    for (let i = 0; i < 40; i += 1) {
      act(() => {
        stepRaf(20);
      });
    }
    expect(viewport.scrollTop).toBe(950);
  } finally {
    vi.restoreAllMocks();
  }
});

function dispatchTouch(target: EventTarget, type: "touchstart" | "touchmove", clientY: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "touches", {
    value: [{ clientY }],
  });
  target.dispatchEvent(event);
}

test("downward touch drag scrolling up releases tail-follow during streaming while upward drag does not", () => {
  let latestApi!: UseConversationStreamScrollTailResult;
  let viewport!: HTMLDivElement;

  render(
    <Harness
      isBusy={true}
      onReady={(api, vp) => {
        latestApi = api;
        viewport = vp;
      }}
    />,
  );

  // Establish initial scroll position at bottom (scrollTop = 500) so lastScrollTop tracks 500.
  setViewportMetrics(viewport, { scrollTop: 500, scrollHeight: 1200, clientHeight: 700 });
  act(() => {
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(latestApi.followingTail).toBe(true);

  // Upward finger drag (decreasing clientY, which scrolls DOWN) must not arm touchActive.
  act(() => {
    dispatchTouch(viewport, "touchstart", 200);
    dispatchTouch(viewport, "touchmove", 170);
    viewport.scrollTop = 480;
    viewport.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("touchend"));
  });
  expect(latestApi.followingTail).toBe(true);

  // Restore scrollTop to bottom before testing a downward finger drag (scrolling UP toward older messages).
  act(() => {
    viewport.scrollTop = 500;
    viewport.dispatchEvent(new Event("scroll"));
  });

  // Downward finger drag (increasing clientY >= threshold) followed by upward scrollTop movement must unstick.
  act(() => {
    dispatchTouch(viewport, "touchstart", 200);
    dispatchTouch(viewport, "touchmove", 224);
    viewport.scrollTop = 420;
    viewport.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("touchend"));
  });
  expect(latestApi.followingTail).toBe(false);
});

test("releaseTailFollow keeps a stable callback reference across rerenders", () => {
  const seenRefs: Array<() => void> = [];
  const { rerender } = render(
    <Harness
      isBusy={false}
      onReady={(api) => {
        seenRefs.push(api.releaseTailFollow);
      }}
    />,
  );

  rerender(
    <Harness
      isBusy={true}
      onReady={(api) => {
        seenRefs.push(api.releaseTailFollow);
      }}
    />,
  );

  expect(seenRefs.length).toBeGreaterThanOrEqual(2);
  expect(seenRefs[seenRefs.length - 1]).toBe(seenRefs[0]);
});

test("a pause lets a block grow past the fold during streaming and then ends following", () => {
  let latestApi!: UseConversationStreamScrollTailResult;
  let viewport!: HTMLDivElement;
  render(
    <Harness
      isBusy
      onReady={(api, vp) => {
        latestApi = api;
        viewport = vp;
      }}
    />,
  );
  const grow = (scrollHeight: number) => {
    setViewportMetrics(viewport, { scrollTop: 0, scrollHeight, clientHeight: 700 });
    act(triggerResizeObservers);
  };
  grow(700);
  act(() => latestApi.pauseTailFollow(500));

  // The block still fits, so nothing changes for the reader.
  grow(700);
  expect(latestApi.followingTail).toBe(true);
  grow(1100);
  expect(viewport.scrollTop).toBe(0);
  expect(latestApi.followingTail).toBe(false);
});
