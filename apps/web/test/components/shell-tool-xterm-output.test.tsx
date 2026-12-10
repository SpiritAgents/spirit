/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

type MockTerminalInstance = {
  options: Record<string, unknown>;
  cols: number;
  rows: number;
  element: HTMLElement | null;
  buffer: { active: { length: number; viewportY: number; baseY: number } };
  writes: string[];
  resetCount: number;
  scrollToBottomCount: number;
  disposed: boolean;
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
    disposed = false;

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

    onScroll(): { dispose: () => void } {
      return { dispose: () => {} };
    }

    onSelectionChange(): { dispose: () => void } {
      return { dispose: () => {} };
    }

    hasSelection(): boolean {
      return false;
    }

    getSelection(): string {
      return "";
    }

    selectAll(): void {}

    clearSelection(): void {}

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

const { ShellToolXtermOutput } = await import("@/components/shell-tool-xterm-output");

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

  // Crossing well past 512KB must continue appending only the delta with zero resets.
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
  // Initial mount runs fit() once synchronously.
  expect(fitAddon.fitCount).toBe(1);

  // Multiple rapid resizes and writes within the same frame coalesce to 1 scheduled RAF.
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

  // Trigger another resize and unmount before the next frame fires.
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
