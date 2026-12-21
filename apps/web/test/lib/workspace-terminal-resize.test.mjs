/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "vitest";

import {
  attachWorkspaceTerminalCursorBlinkController,
  attachWorkspaceTerminalResizeObserver,
} from "../../src/lib/workspace-terminal-resize.ts";
import { createBatchedTerminalWriter } from "../../src/lib/workspace-xterm.ts";

let rafQueue = [];
let nextRafId = 1;
let canceledRafIds = [];
let resizeCallbacks = [];
let intersectionCallbacks = [];
let mediaQueryListeners = new Map();

const origRaf = globalThis.requestAnimationFrame;
const origCancelRaf = globalThis.cancelAnimationFrame;
const origRO = globalThis.ResizeObserver;
const origIO = globalThis.IntersectionObserver;
const origMatchMedia = window.matchMedia;
const origDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");

function flushRaf() {
  const batch = rafQueue.splice(0);
  for (const entry of batch) {
    entry.cb(performance.now());
  }
}

beforeEach(() => {
  rafQueue = [];
  nextRafId = 1;
  canceledRafIds = [];
  resizeCallbacks = [];
  intersectionCallbacks = [];
  mediaQueryListeners = new Map();

  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    canceledRafIds.push(id);
    rafQueue = rafQueue.filter((entry) => entry.id !== id);
  };
  globalThis.ResizeObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {
      resizeCallbacks.push(() => this.cb([], this));
    }
    unobserve() {}
    disconnect() {}
  };
  globalThis.IntersectionObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {
      intersectionCallbacks.push((isIntersecting) => this.cb([{ isIntersecting }], this));
    }
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (query) => {
    const listeners = new Set();
    mediaQueryListeners.set(query, listeners);
    return {
      matches: true,
      media: query,
      onchange: null,
      addEventListener(_event, fn) {
        listeners.add(fn);
      },
      removeEventListener(_event, fn) {
        listeners.delete(fn);
      },
      addListener() {},
      removeListener() {},
      dispatchEvent() {
        return false;
      },
    };
  };
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
});

afterEach(() => {
  document.body.innerHTML = "";
  globalThis.requestAnimationFrame = origRaf;
  globalThis.cancelAnimationFrame = origCancelRaf;
  globalThis.ResizeObserver = origRO;
  globalThis.IntersectionObserver = origIO;
  window.matchMedia = origMatchMedia;
  if (origDpr) {
    Object.defineProperty(window, "devicePixelRatio", origDpr);
  }
});

describe("attachWorkspaceTerminalResizeObserver (W2U-14)", () => {
  test("coalesces duplicate fit requests, skips unchanged dimensions, and preserves WebGL atlas on ordinary col/row resizes", async () => {
    const container = document.createElement("div");
    container.getBoundingClientRect = () => ({ width: 640, height: 320 });
    document.body.appendChild(container);

    let fitCalls = 0;
    let webglAtlasClears = 0;
    let termAtlasClears = 0;
    let proposedCols = 80;
    let proposedRows = 24;

    const terminal = {
      cols: 80,
      rows: 24,
      options: {
        fontFamily: "monospace",
        fontSize: 12,
        lineHeight: 1,
        letterSpacing: 0,
        theme: { background: "#000" },
      },
      clearTextureAtlas() {
        termAtlasClears += 1;
      },
    };
    const fitAddon = {
      proposeDimensions() {
        return { cols: proposedCols, rows: proposedRows };
      },
      fit() {
        fitCalls += 1;
        terminal.cols = proposedCols;
        terminal.rows = proposedRows;
      },
    };
    const webglAddon = {
      clearTextureAtlas() {
        webglAtlasClears += 1;
      },
    };

    const controller = attachWorkspaceTerminalResizeObserver({
      container,
      terminal,
      fitAddon,
      webglAddon,
    });

    // Unchanged proposed dimensions -> skip fit() and atlas clear.
    controller.scheduleFit();
    controller.scheduleFit();
    assert.equal(rafQueue.length, 1);
    flushRaf();
    assert.equal(fitCalls, 0);
    assert.equal(webglAtlasClears, 0);
    assert.equal(termAtlasClears, 0);

    // Ordinary col/row resize -> calls fit() once, does NOT clear texture atlas.
    proposedCols = 100;
    proposedRows = 30;
    await new Promise((r) => setTimeout(r, 110));
    controller.scheduleFit();
    flushRaf();
    assert.equal(fitCalls, 1);
    assert.equal(terminal.cols, 100);
    assert.equal(terminal.rows, 30);
    assert.equal(webglAtlasClears, 0);
    assert.equal(termAtlasClears, 0);

    // DPR change -> clears terminal texture atlas once (delegating to active renderer).
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    const dprListeners = mediaQueryListeners.get("(resolution: 1dppx)");
    for (const listener of dprListeners ?? []) {
      listener();
    }
    assert.equal(termAtlasClears, 1);
    assert.equal(webglAtlasClears, 0);

    // Theme change -> clears terminal texture atlas once via MutationObserver microtask.
    terminal.options.theme = { background: "#fff" };
    document.documentElement.classList.toggle("dark");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(termAtlasClears, 2);
    assert.equal(webglAtlasClears, 0);

    // Font size change on next fit -> clears terminal texture atlas once.
    terminal.options.fontSize = 14;
    await new Promise((r) => setTimeout(r, 110));
    controller.scheduleFit();
    flushRaf();
    assert.equal(termAtlasClears, 3);
    assert.equal(webglAtlasClears, 0);

    controller.dispose();
  });

  test("cancels pending RAF when disposed", () => {
    const container = document.createElement("div");
    container.getBoundingClientRect = () => ({ width: 640, height: 320 });
    document.body.appendChild(container);

    let fitCalls = 0;
    const controller = attachWorkspaceTerminalResizeObserver({
      container,
      terminal: { cols: 80, rows: 24, options: {}, clearTextureAtlas() {} },
      fitAddon: {
        proposeDimensions: () => ({ cols: 90, rows: 30 }),
        fit: () => {
          fitCalls += 1;
        },
      },
    });

    controller.scheduleFit();
    assert.equal(rafQueue.length, 1);
    const pendingId = rafQueue[0].id;
    controller.dispose();
    assert.ok(canceledRafIds.includes(pendingId));
    flushRaf();
    assert.equal(fitCalls, 0);
  });
});

describe("attachWorkspaceTerminalCursorBlinkController (W2U-14)", () => {
  test("pauses cursorBlink when blurred or hidden and enables only when focused and visible", () => {
    const container = document.createElement("div");
    const textarea = document.createElement("textarea");
    container.appendChild(textarea);
    document.body.appendChild(container);

    const terminal = { options: { cursorBlink: false } };
    const dispose = attachWorkspaceTerminalCursorBlinkController(container, terminal);

    assert.equal(terminal.options.cursorBlink, false);

    // Focus inside terminal while visible -> cursorBlink turns on.
    container.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    assert.equal(terminal.options.cursorBlink, true);

    // Tab hidden (not intersecting) -> cursorBlink pauses.
    intersectionCallbacks[0]?.(false);
    assert.equal(terminal.options.cursorBlink, false);

    // Tab visible again while still focused -> cursorBlink resumes.
    intersectionCallbacks[0]?.(true);
    assert.equal(terminal.options.cursorBlink, true);

    // Blur out of terminal -> cursorBlink pauses.
    container.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    assert.equal(terminal.options.cursorBlink, false);

    // Window blur pauses blinking even when focused.
    container.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    assert.equal(terminal.options.cursorBlink, true);
    window.dispatchEvent(new Event("blur"));
    assert.equal(terminal.options.cursorBlink, false);

    dispose();
  });
});

describe("createBatchedTerminalWriter (W2U-14)", () => {
  test("writes first chunk immediately and coalesces rapid burst chunks per animation frame", () => {
    const writes = [];
    const writer = createBatchedTerminalWriter({
      write(data) {
        writes.push(data);
      },
    });

    // Leading edge writes immediately for 0ms interactive echo latency.
    writer.write("first ");
    assert.deepEqual(writes, ["first "]);

    // Rapid chunks within the same frame coalesce into one terminal.write().
    writer.write("a");
    writer.write("b");
    writer.write("c");
    assert.deepEqual(writes, ["first "]);

    flushRaf();
    assert.deepEqual(writes, ["first ", "abc"]);

    // Subsequent frame burst also coalesces into one write.
    writer.write("d");
    writer.write("e");
    flushRaf();
    assert.deepEqual(writes, ["first ", "abc", "de"]);

    // Idle frame closes the batch window so the next single chunk is leading-edge again.
    flushRaf();
    writer.write("interactive");
    assert.deepEqual(writes, ["first ", "abc", "de", "interactive"]);

    // Dispose cancels queued chunks without writing.
    writer.write("dropped");
    writer.dispose();
    flushRaf();
    assert.deepEqual(writes, ["first ", "abc", "de", "interactive"]);
  });
});
