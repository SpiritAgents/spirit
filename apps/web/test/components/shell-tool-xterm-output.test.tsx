/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { MessageQuoteActionsProvider } from "@/components/message-quote-actions-context";
import type { MessageQuoteAttachment } from "@spiritagent/ui/composer";

type MockTerminalInstance = {
  options: Record<string, unknown>;
  cols: number;
  rows: number;
  element: HTMLElement | null;
  buffer: { active: { length: number; viewportY: number; baseY: number } };
  writes: string[];
  resetCount: number;
  scrollToBottomCount: number;
  selectionText: string;
  clearSelectionCount: number;
  disposed: boolean;
  emitScroll: () => void;
};

type MockFitAddonInstance = {
  fitCount: number;
};

const terminalInstances: MockTerminalInstance[] = [];
const fitInstances: MockFitAddonInstance[] = [];
let resizeCallbacks: Array<() => void> = [];

vi.mock("@xterm/xterm", () => {
  class MockTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    element: HTMLElement | null = null;
    buffer = { active: { length: 10, viewportY: 0, baseY: 0 } };
    writes: string[] = [];
    resetCount = 0;
    scrollToBottomCount = 0;
    selectionText = "";
    clearSelectionCount = 0;
    disposed = false;
    private readonly scrollListeners = new Set<() => void>();
    private readonly selectionListeners = new Set<() => void>();

    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      terminalInstances.push(this);
    }

    loadAddon(): void {}

    open(host: HTMLElement): void {
      const el = document.createElement("div");
      const rowsEl = document.createElement("div");
      rowsEl.className = "xterm-rows";
      el.appendChild(rowsEl);
      host.appendChild(el);
      this.element = el;
    }

    write(data: string, callback?: () => void): void {
      this.writes.push(data);
      callback?.();
    }

    reset(): void {
      this.resetCount += 1;
    }

    scrollToBottom(): void {
      this.scrollToBottomCount += 1;
    }

    onScroll(listener: () => void): { dispose: () => void } {
      this.scrollListeners.add(listener);
      return {
        dispose: () => {
          this.scrollListeners.delete(listener);
        },
      };
    }

    emitScroll(): void {
      for (const listener of this.scrollListeners) {
        listener();
      }
    }

    onSelectionChange(listener: () => void): { dispose: () => void } {
      this.selectionListeners.add(listener);
      return {
        dispose: () => {
          this.selectionListeners.delete(listener);
        },
      };
    }

    hasSelection(): boolean {
      return this.selectionText.length > 0;
    }

    getSelection(): string {
      return this.selectionText;
    }

    getSelectionPosition(): null {
      return null;
    }

    selectAll(): void {}

    clearSelection(): void {
      this.selectionText = "";
      this.clearSelectionCount += 1;
    }

    dispose(): void {
      this.disposed = true;
    }
  }

  return { Terminal: MockTerminal };
});

vi.mock("@xterm/addon-fit", () => {
  class MockFitAddon {
    fitCount = 0;

    constructor() {
      fitInstances.push(this);
    }

    fit(): void {
      this.fitCount += 1;
    }
  }

  return { FitAddon: MockFitAddon };
});

const { ShellToolXtermOutput, computeShellOutputIncrementalUpdate } =
  await import("@/components/shell-tool-xterm-output");

const originalResizeObserver = globalThis.ResizeObserver;
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;

let scheduledRafs: Map<number, FrameRequestCallback> = new Map();
let nextRafId = 1;
let canceledRafIds: number[] = [];

function flushRafFrames(): void {
  const pending = [...scheduledRafs.entries()];
  scheduledRafs.clear();
  for (const [, callback] of pending) {
    callback(performance.now());
  }
}

beforeEach(() => {
  terminalInstances.length = 0;
  fitInstances.length = 0;
  resizeCallbacks = [];
  scheduledRafs = new Map();
  nextRafId = 1;
  canceledRafIds = [];

  globalThis.ResizeObserver = class {
    private readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }

    observe(): void {
      resizeCallbacks.push(() => this.callback([], this as unknown as ResizeObserver));
    }

    unobserve(): void {}

    disconnect(): void {}
  };

  globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    const id = nextRafId;
    nextRafId += 1;
    scheduledRafs.set(id, callback);
    return id;
  };

  globalThis.cancelAnimationFrame = (id: number): void => {
    canceledRafIds.push(id);
    scheduledRafs.delete(id);
  };
});

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCancelRaf;
});

test("streams >512KB incremental appends with zero term.reset() calls and writes only newly appended bytes", () => {
  const chunkA = `${"a".repeat(300 * 1024)}\n`;
  const chunkB = `${"b".repeat(260 * 1024)}\n`; // total > 512KB (560KB)
  const chunkC = "stream-line-after-512kb-1\n";
  const chunkD = "stream-line-after-512kb-2\n";

  const { rerender } = render(<ShellToolXtermOutput text={chunkA} followTail />);
  expect(terminalInstances).toHaveLength(1);
  const term = terminalInstances[0]!;
  expect(term.options.scrollback).toBe(5_000);
  expect(term.resetCount).toBe(0);
  expect(term.writes).toEqual([chunkA]);

  rerender(<ShellToolXtermOutput text={chunkA + chunkB} followTail />);
  expect(term.resetCount).toBe(0);
  expect(term.writes).toEqual([chunkA, chunkB]);

  rerender(<ShellToolXtermOutput text={chunkA + chunkB + chunkC} followTail />);
  expect(term.resetCount).toBe(0);
  expect(term.writes).toEqual([chunkA, chunkB, chunkC]);

  rerender(<ShellToolXtermOutput text={chunkA + chunkB + chunkC + chunkD} followTail />);
  expect(term.resetCount).toBe(0);
  expect(term.writes).toEqual([chunkA, chunkB, chunkC, chunkD]);
});

test("resets terminal on genuine content replacement after >512KB output", () => {
  const initial = `${"x".repeat(540 * 1024)}\n`;
  const appended = "tail-line\n";
  const replaced = "brand new command output\n";

  const { rerender } = render(<ShellToolXtermOutput text={initial} />);
  const term = terminalInstances[0]!;
  expect(term.resetCount).toBe(0);
  expect(term.writes).toHaveLength(1);
  // Initial mount caps pre-existing >512KB content to the 512KB display tail.
  expect(term.writes[0]!.length).toBe(512 * 1024);

  rerender(<ShellToolXtermOutput text={initial + appended} />);
  expect(term.resetCount).toBe(0);
  expect(term.writes).toHaveLength(2);
  expect(term.writes[1]).toBe(appended);

  rerender(<ShellToolXtermOutput text={replaced} />);
  expect(term.resetCount).toBe(1);
  expect(term.writes).toHaveLength(3);
  expect(term.writes[2]).toBe(replaced);
});

test("coalesces ResizeObserver and write fit() calls into a single RAF and cancels pending RAF on unmount", () => {
  const { rerender, unmount } = render(<ShellToolXtermOutput text="line 1\n" followTail />);
  const fitAddon = fitInstances[0]!;
  expect(fitAddon.fitCount).toBe(1);

  act(() => {
    for (const cb of resizeCallbacks) {
      cb();
      cb();
      cb();
    }
  });
  rerender(<ShellToolXtermOutput text={"line 1\nline 2\n"} followTail />);
  rerender(<ShellToolXtermOutput text={"line 1\nline 2\nline 3\n"} followTail />);
  expect(fitAddon.fitCount).toBe(1);
  expect(scheduledRafs.size).toBe(1);

  act(() => {
    flushRafFrames();
  });
  expect(fitAddon.fitCount).toBe(2);

  act(() => {
    for (const cb of resizeCallbacks) {
      cb();
    }
  });
  expect(scheduledRafs.size).toBe(1);
  const pendingId = [...scheduledRafs.keys()][0]!;

  unmount();
  expect(canceledRafIds).toContain(pendingId);
  expect(scheduledRafs.size).toBe(0);
});

test("includes ancestor conversation messageId when quoting a shell output selection", () => {
  const added: MessageQuoteAttachment[] = [];

  const rendered = render(
    <MessageQuoteActionsProvider
      value={{
        quoteSessionId: "session-42",
        onMessageQuoteAddToThread: (attachment) => {
          added.push(attachment);
        },
      }}
    >
      <div data-conversation-message-id="42">
        <ShellToolXtermOutput text={"error: build failed\n"} />
      </div>
    </MessageQuoteActionsProvider>,
  );

  const term = terminalInstances[0]!;
  const host = rendered.getByLabelText("Shell output");
  term.selectionText = "error: build failed";

  act(() => {
    fireEvent.mouseUp(host, { clientX: 120, clientY: 80 });
    flushRafFrames();
  });

  const addMenuItem = rendered.getByRole("menuitem", { name: "Add to Thread" });
  fireEvent.click(addMenuItem);

  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({
    selectedText: "error: build failed",
    sessionId: "session-42",
    messageId: 42,
  });
  expect(term.clearSelectionCount).toBe(1);
});

test("pauses followTail when dragging the scrollbar upward and resumes after returning to bottom", () => {
  const rendered = render(<ShellToolXtermOutput text={"line 1\n"} followTail />);
  const term = terminalInstances[0]!;
  const host = rendered.getByLabelText("Shell output");

  act(() => {
    flushRafFrames();
  });
  expect(term.scrollToBottomCount).toBe(1);

  term.buffer.active.baseY = 50;
  term.buffer.active.viewportY = 50;

  act(() => {
    fireEvent.pointerDown(host, { button: 0, pointerType: "mouse" });
    term.buffer.active.viewportY = 30;
    term.emitScroll();
  });

  rendered.rerender(<ShellToolXtermOutput text={"line 1\nline 2\n"} followTail />);
  act(() => {
    flushRafFrames();
  });
  expect(term.scrollToBottomCount).toBe(1);

  act(() => {
    term.buffer.active.viewportY = 50;
    term.emitScroll();
    fireEvent.pointerUp(window);
  });

  rendered.rerender(<ShellToolXtermOutput text={"line 1\nline 2\nline 3\n"} followTail />);
  act(() => {
    flushRafFrames();
  });
  expect(term.scrollToBottomCount).toBe(2);
});

test("pauses followTail on PageUp keyboard scroll without releasing on programmatic content growth", () => {
  const rendered = render(<ShellToolXtermOutput text={"line 1\n"} followTail />);
  const term = terminalInstances[0]!;
  const host = rendered.getByLabelText("Shell output");

  act(() => {
    flushRafFrames();
  });
  expect(term.scrollToBottomCount).toBe(1);

  // Programmatic content growth increases baseY without user input; followTail stays sticky.
  term.buffer.active.baseY = 55;
  term.buffer.active.viewportY = 50;
  act(() => {
    term.emitScroll();
  });

  rendered.rerender(<ShellToolXtermOutput text={"line 1\nline 2\n"} followTail />);
  act(() => {
    flushRafFrames();
  });
  expect(term.scrollToBottomCount).toBe(2);

  term.buffer.active.baseY = 55;
  term.buffer.active.viewportY = 55;
  act(() => {
    fireEvent.keyDown(host, { key: "PageUp" });
    term.buffer.active.viewportY = 35;
    term.emitScroll();
  });

  rendered.rerender(<ShellToolXtermOutput text={"line 1\nline 2\nline 3\n"} followTail />);
  act(() => {
    flushRafFrames();
  });
  expect(term.scrollToBottomCount).toBe(2);
});

test("skips fitAddon.fit() once clamped at max height while still scrolling to bottom", () => {
  const initial = `${"line\n".repeat(40)}`;
  const { rerender } = render(<ShellToolXtermOutput text={initial} followTail />);
  const term = terminalInstances[0]!;
  const fitAddon = fitInstances[0]!;
  // Advance mock buffer length to exceed max height and settle the clamp fit.
  term.buffer.active.length = 40;
  let acc = `${initial}clamp-line\n`;
  rerender(<ShellToolXtermOutput text={acc} followTail />);

  act(() => {
    flushRafFrames();
  });
  const fitCountOnceClamped = fitAddon.fitCount;
  const scrollCountOnceClamped = term.scrollToBottomCount;

  // Further streaming appends at max height must not trigger fit() reflows.
  for (let i = 0; i < 10; i += 1) {
    acc += `streamed-line-${i}\n`;
    term.buffer.active.length += 1;
    rerender(<ShellToolXtermOutput text={acc} followTail />);
    act(() => {
      flushRafFrames();
    });
  }

  expect(fitAddon.fitCount).toBe(fitCountOnceClamped);
  expect(term.scrollToBottomCount).toBe(scrollCountOnceClamped + 10);
});

test("triggers full replace rather than append when an interior byte changes in a >2KB buffer", () => {
  const prev = "a".repeat(4096);
  const next = `${prev.slice(0, 300)}b${prev.slice(301)}!`;

  expect(computeShellOutputIncrementalUpdate(prev, next)).toEqual({ kind: "replace" });

  const { rerender } = render(<ShellToolXtermOutput text={prev} followTail />);
  const term = terminalInstances[0]!;
  expect(term.resetCount).toBe(0);
  expect(term.writes).toEqual([prev]);

  rerender(<ShellToolXtermOutput text={next} followTail />);
  expect(term.resetCount).toBe(1);
  expect(term.writes).toEqual([prev, next]);
});

test("does not prematurely clamp height on carriage-return progress updates", () => {
  const rendered = render(<ShellToolXtermOutput text="progress 0%" followTail />);
  const term = terminalInstances[0]!;
  const host = rendered.getByLabelText("Shell output");
  // Simulate a single-line carriage-return progress bar where xterm's buffer stays at 1 row.
  term.buffer.active.length = 1;

  let acc = "progress 0%";
  for (let i = 1; i <= 25; i += 1) {
    acc += `\rprogress ${i * 4}%`;
    rendered.rerender(<ShellToolXtermOutput text={acc} followTail />);
  }
  act(() => {
    flushRafFrames();
  });
  // Post-write measurement must still run and keep the box at min height (96px), not locked at 384px.
  expect(host.style.height).toBe("96px");
});
