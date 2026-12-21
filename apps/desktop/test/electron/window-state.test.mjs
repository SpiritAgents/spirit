import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, test, vi } from "vitest";
import { createTempDir } from "./fixtures/temp-dir.mjs";

import {
  readWindowStateFromFile,
  registerWindowStatePersistence,
  resolveInitialWindowBounds,
  writeWindowStateToFile,
  writeWindowStateToFileAsync,
} from "../../electron/window-state.ts";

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
});

describe("resolveInitialWindowBounds", () => {
  test("clamps the initial window to a smaller work area", () => {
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

  test("writeWindowStateToFileAsync writes atomically and cleans up temp files on failure", async () => {
    const dir = createTempDir("spirit-window-state-async-");
    const filePath = path.join(dir, "nested", "window-state.json");
    const expected = { x: 210, y: 120, width: 1300, height: 860, maximized: false };

    await writeWindowStateToFileAsync(filePath, expected);
    assert.deepEqual(readWindowStateFromFile(filePath), expected);
    assert.deepEqual(readdirSync(path.dirname(filePath)), ["window-state.json"]);

    // Target path is an existing directory -> rename fails, temp file must be cleaned up.
    const badTarget = path.join(dir, "dir-as-file");
    mkdirSync(badTarget, { recursive: true });
    await assert.rejects(() => writeWindowStateToFileAsync(badTarget, expected));
    const remaining = readdirSync(dir).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(remaining, []);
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

  test("serializes and coalesces debounced async writes without overlapping", async () => {
    vi.useFakeTimers();
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    const started = [];
    const resolvers = [];

    registerWindowStatePersistence(win, {
      filePath: "/virtual/window-state.json",
      initialBounds,
      debounceMs: 50,
      writeState: () => {},
      writeStateAsync: (_path, state) => {
        activeWrites += 1;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
        started.push(state);
        return new Promise((resolve) => {
          resolvers.push(() => {
            activeWrites -= 1;
            resolve();
          });
        });
      },
    });

    // First debounced save starts and stays in-flight.
    win.bounds = { x: 110, y: 110, width: 1210, height: 810 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");
    vi.advanceTimersByTime(50);
    assert.equal(started.length, 1);
    assert.equal(started[0].width, 1210);

    // Two more debounced fires occur while first write is still pending; they coalesce to the latest.
    win.bounds = { x: 120, y: 120, width: 1220, height: 820 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");
    vi.advanceTimersByTime(50);

    win.bounds = { x: 130, y: 130, width: 1230, height: 830 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");
    vi.advanceTimersByTime(50);

    assert.equal(started.length, 1);
    assert.equal(maxConcurrentWrites, 1);

    // Finish first write -> only the latest coalesced state (1230) runs next.
    resolvers.shift()();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(started.length, 2);
    assert.equal(started[1].width, 1230);
    assert.equal(maxConcurrentWrites, 1);

    resolvers.shift()();
    await Promise.resolve();
    assert.equal(activeWrites, 0);
  });

  test("prevents an in-flight async save from overwriting a newer synchronous close save", async () => {
    const dir = createTempDir("spirit-window-state-race-");
    const filePath = path.join(dir, "window-state.json");
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    let releaseInFlight;
    const inFlightStarted = new Promise((resolve) => {
      registerWindowStatePersistence(win, {
        filePath,
        initialBounds,
        debounceMs: 10,
        writeStateAsync: async (targetPath, state) => {
          resolve();
          await new Promise((r) => {
            releaseInFlight = r;
          });
          // Simulate a stale in-flight rename landing AFTER the synchronous close write.
          writeWindowStateToFile(targetPath, state);
        },
      });
    });

    win.bounds = { x: 150, y: 150, width: 1250, height: 850 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");
    await inFlightStarted;

    // Close writes newer bounds synchronously while the stale async save is still pending.
    win.bounds = { x: 300, y: 220, width: 1440, height: 920 };
    win.normalBounds = { ...win.bounds };
    win.emit("close");
    win.emit("closed");

    assert.deepEqual(readWindowStateFromFile(filePath), {
      x: 300,
      y: 220,
      width: 1440,
      height: 920,
      maximized: false,
    });

    // Release the stale in-flight async save; reconciliation must preserve the close state.
    releaseInFlight();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(readWindowStateFromFile(filePath), {
      x: 300,
      y: 220,
      width: 1440,
      height: 920,
      maximized: false,
    });
  });

  test("recovers from async write errors and persists real disk debounced saves cleanly", async () => {
    const dir = createTempDir("spirit-window-state-real-");
    const filePath = path.join(dir, "window-state.json");
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let attempt = 0;
      const persisted = [];
      registerWindowStatePersistence(win, {
        filePath,
        initialBounds,
        debounceMs: 10,
        writeStateAsync: async (targetPath, state) => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error("transient disk error");
          }
          await writeWindowStateToFileAsync(targetPath, state);
          persisted.push(state);
        },
      });

      win.bounds = { x: 111, y: 111, width: 1211, height: 811 };
      win.normalBounds = { ...win.bounds };
      win.emit("resize");
      await new Promise((resolve) => setTimeout(resolve, 35));
      assert.equal(errorSpy.mock.calls.length, 1);

      win.bounds = { x: 222, y: 222, width: 1322, height: 822 };
      win.normalBounds = { ...win.bounds };
      win.emit("resize");
      await new Promise((resolve) => setTimeout(resolve, 35));

      assert.equal(persisted.length, 1);
      assert.deepEqual(readWindowStateFromFile(filePath), {
        x: 222,
        y: 222,
        width: 1322,
        height: 822,
        maximized: false,
      });
      assert.deepEqual(readdirSync(dir), ["window-state.json"]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("persists real disk debounced saves asynchronously and preserves close state under rapid events", async () => {
    const dir = createTempDir("spirit-window-state-e2e-");
    const filePath = path.join(dir, "window-state.json");
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    registerWindowStatePersistence(win, {
      filePath,
      initialBounds,
      debounceMs: 10,
    });

    for (let i = 1; i <= 5; i += 1) {
      win.bounds = { x: 100 + i * 10, y: 100 + i * 10, width: 1200 + i * 10, height: 800 + i * 10 };
      win.normalBounds = { ...win.bounds };
      win.emit("resize");
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    // Trigger another debounced save and immediately close to exercise live async-vs-close race.
    win.bounds = { x: 400, y: 300, width: 1350, height: 850 };
    win.normalBounds = { ...win.bounds };
    win.emit("resize");
    await new Promise((resolve) => setTimeout(resolve, 11));

    win.bounds = { x: 500, y: 350, width: 1500, height: 950 };
    win.normalBounds = { ...win.bounds };
    win.emit("close");
    win.emit("closed");

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(readWindowStateFromFile(filePath), {
      x: 500,
      y: 350,
      width: 1500,
      height: 950,
      maximized: false,
    });
    assert.deepEqual(readdirSync(dir), ["window-state.json"]);
  });

  test("retries a failed synchronous close save after a competing in-flight async save fails", async () => {
    const dir = createTempDir("spirit-window-state-retry-close-");
    const filePath = path.join(dir, "window-state.json");
    const initialBounds = { x: 100, y: 100, width: 1200, height: 800, maximized: false };
    const win = new FakeBrowserWindow(initialBounds, { visible: true });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let rejectInFlight;
      let syncAttempts = 0;
      const inFlightStarted = new Promise((resolve) => {
        registerWindowStatePersistence(win, {
          filePath,
          initialBounds,
          debounceMs: 10,
          writeState: (targetPath, state) => {
            syncAttempts += 1;
            if (syncAttempts === 1) {
              const err = new Error("EBUSY: resource busy or locked");
              err.code = "EBUSY";
              throw err;
            }
            writeWindowStateToFile(targetPath, state);
          },
          writeStateAsync: () => {
            resolve();
            return new Promise((_res, rej) => {
              rejectInFlight = rej;
            });
          },
        });
      });

      win.bounds = { x: 140, y: 140, width: 1240, height: 840 };
      win.normalBounds = { ...win.bounds };
      win.emit("resize");
      await inFlightStarted;

      // Sync close save fails once (simulating Windows EBUSY contention with async rename).
      win.bounds = { x: 420, y: 310, width: 1480, height: 940 };
      win.normalBounds = { ...win.bounds };
      win.emit("close");
      win.emit("closed");
      assert.equal(syncAttempts, 1);

      // Competing async write also fails -> drainAsyncWrites must still reconcile close state.
      rejectInFlight(new Error("EBUSY: competing rename failed"));
      await new Promise((resolve) => setTimeout(resolve, 20));

      assert.equal(syncAttempts, 2);
      assert.equal(errorSpy.mock.calls.length, 2);
      assert.deepEqual(readWindowStateFromFile(filePath), {
        x: 420,
        y: 310,
        width: 1480,
        height: 940,
        maximized: false,
      });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
