import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, test, vi } from "vitest";

import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  readWindowStateFromFile,
  registerWindowStatePersistence,
  resolveInitialWindowBounds,
  writeWindowStateToFile,
} from "../../electron/window-state.ts";

const tempDirs = [];

function createTempDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class FakeBrowserWindow extends EventEmitter {
  constructor(initialRect, options = {}) {
    super();
    this.destroyed = false;
    this.visible = options.visible ?? false;
    this.minimized = false;
    this.maximized = options.maximized ?? false;
    this.fullScreen = false;
    this.bounds = { ...initialRect };
    this.normalBounds = { ...initialRect };
    this.maximizeCalls = 0;
  }

  isDestroyed() {
    return this.destroyed;
  }

  isVisible() {
    return this.visible;
  }

  isMinimized() {
    return this.minimized;
  }

  isMaximized() {
    return this.maximized;
  }

  isFullScreen() {
    return this.fullScreen;
  }

  getBounds() {
    return { ...this.bounds };
  }

  getNormalBounds() {
    return { ...this.normalBounds };
  }

  maximize() {
    this.maximizeCalls += 1;
    this.maximized = true;
    this.bounds = { x: 0, y: 0, width: 1920, height: 1040 };
    this.emit("maximize");
  }

  show() {
    this.visible = true;
    this.emit("show");
  }
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveInitialWindowBounds", () => {
  test("uses default 1440x920 when primary work area is large enough", () => {
    const primary = { x: 0, y: 25, width: 1920, height: 1055 };
    const resolved = resolveInitialWindowBounds(undefined, [primary], primary);
    assert.deepEqual(resolved, {
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      maximized: false,
    });
  });

  test("clamps default size to smaller 1366x768 and 1280x800 work areas", () => {
    const workArea1366 = { x: 0, y: 0, width: 1366, height: 728 };
    assert.deepEqual(resolveInitialWindowBounds(undefined, [workArea1366], workArea1366), {
      width: 1366,
      height: 728,
      maximized: false,
    });

    const workArea1280 = { x: 0, y: 25, width: 1280, height: 775 };
    assert.deepEqual(resolveInitialWindowBounds(undefined, [workArea1280], workArea1280), {
      width: 1280,
      height: 775,
      maximized: false,
    });
  });

  test("restores valid saved bounds on a secondary monitor including negative coordinates", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 };
    const saved = { x: -1700, y: 80, width: 1200, height: 820, maximized: true };

    const resolved = resolveInitialWindowBounds(saved, [primary, leftMonitor], primary);
    assert.deepEqual(resolved, saved);
  });

  test("clamps partially off-screen saved bounds into the largest intersecting display", () => {
    const primary = { x: 0, y: 25, width: 1440, height: 875 };
    const saved = { x: 1100, y: -40, width: 1600, height: 1000, maximized: false };

    const resolved = resolveInitialWindowBounds(saved, [primary], primary);
    assert.deepEqual(resolved, {
      x: 0,
      y: 25,
      width: 1440,
      height: 875,
      maximized: false,
    });
  });

  test("recenters completely off-screen bounds from a disconnected monitor onto the primary display", () => {
    const primary = { x: 0, y: 25, width: 1440, height: 875 };
    const saved = { x: 2600, y: 120, width: 1200, height: 800, maximized: false };

    const resolved = resolveInitialWindowBounds(saved, [primary], primary);
    assert.deepEqual(resolved, {
      x: 120,
      y: 63,
      width: 1200,
      height: 800,
      maximized: false,
    });
  });
});

describe("window-state file persistence", () => {
  test("round-trips persisted window state and ignores missing or invalid files", () => {
    const dir = createTempDir("spirit-window-state-");
    const filePath = path.join(dir, "window-state.json");

    assert.equal(readWindowStateFromFile(filePath), undefined);

    writeFileSync(filePath, "{not-valid-json", "utf8");
    assert.equal(readWindowStateFromFile(filePath), undefined);

    writeFileSync(
      filePath,
      JSON.stringify({ x: 10, y: 20, width: 0, height: 800, maximized: false }),
      "utf8",
    );
    assert.equal(readWindowStateFromFile(filePath), undefined);

    const expected = { x: 140, y: 90, width: 1280, height: 820, maximized: true };
    writeWindowStateToFile(filePath, expected);
    assert.deepEqual(readWindowStateFromFile(filePath), expected);
  });
});

describe("registerWindowStatePersistence", () => {
  test("debounces resize/move writes and ignores minimized or fullscreen bounds", () => {
    vi.useFakeTimers();
    const writes = [];
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    registerWindowStatePersistence(win, {
      filePath: "/virtual/window-state.json",
      initialBounds,
      debounceMs: 250,
      writeState: (_path, state) => writes.push(state),
    });

    win.bounds = { x: 120, y: 130, width: 1300, height: 840 };
    win.normalBounds = { ...win.bounds };
    win.emit("move");
    win.bounds = { x: 150, y: 160, width: 1320, height: 860 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");

    assert.equal(writes.length, 0);
    vi.advanceTimersByTime(250);
    assert.deepEqual(writes, [{ x: 150, y: 160, width: 1320, height: 860, maximized: false }]);

    // Minimized window (e.g. Windows -32000, -32000) must not clobber normal bounds.
    win.minimized = true;
    win.bounds = { x: -32000, y: -32000, width: 160, height: 28 };
    win.emit("move");
    win.emit("resize");
    vi.advanceTimersByTime(300);
    assert.equal(writes.length, 1);

    // Fullscreen resize must not clobber normal bounds or mark maximized.
    win.minimized = false;
    win.fullScreen = true;
    win.bounds = { x: 0, y: 0, width: 2560, height: 1440 };
    win.emit("resize");
    vi.advanceTimersByTime(300);
    assert.equal(writes.length, 1);
  });

  test("defers restoring maximized state until first show and preserves normal bounds", () => {
    vi.useFakeTimers();
    const writes = [];
    const initialBounds = { x: 80, y: 60, width: 1180, height: 780, maximized: true };
    const win = new FakeBrowserWindow(initialBounds, { visible: false });

    registerWindowStatePersistence(win, {
      filePath: "/virtual/window-state.json",
      initialBounds,
      debounceMs: 250,
      writeState: (_path, state) => writes.push(state),
    });

    assert.equal(win.maximizeCalls, 0);
    assert.equal(win.isVisible(), false);

    win.show();
    assert.equal(win.maximizeCalls, 1);
    assert.equal(win.isMaximized(), true);

    vi.advanceTimersByTime(250);
    assert.deepEqual(writes, [{ x: 80, y: 60, width: 1180, height: 780, maximized: true }]);

    // Unmaximize updates bounds and clears maximized.
    win.maximized = false;
    win.bounds = { x: 200, y: 140, width: 1100, height: 740 };
    win.normalBounds = { ...win.bounds };
    win.emit("unmaximize");
    win.emit("close");

    assert.deepEqual(writes[writes.length - 1], {
      x: 200,
      y: 140,
      width: 1100,
      height: 740,
      maximized: false,
    });
  });

  test("flushes final state synchronously on close without waiting for debounce", () => {
    vi.useFakeTimers();
    const writes = [];
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    registerWindowStatePersistence(win, {
      filePath: "/virtual/window-state.json",
      initialBounds,
      debounceMs: 250,
      writeState: (_path, state) => writes.push(state),
    });

    win.bounds = { x: 240, y: 180, width: 1360, height: 880 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");
    assert.equal(writes.length, 0);

    win.emit("close");
    assert.deepEqual(writes, [{ x: 240, y: 180, width: 1360, height: 880, maximized: false }]);

    // Advancing past the original debounce window does not emit a duplicate write.
    vi.advanceTimersByTime(500);
    assert.equal(writes.length, 1);
  });
});
