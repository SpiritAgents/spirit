import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, test } from "vitest";

import { createDesktopWebHostSyncController } from "../../electron/desktop-web-host-sync.ts";
import { createMainRuntimeState } from "../../electron/main-runtime-state.ts";

describe("createDesktopWebHostSyncController", () => {
  test("serializes enable -> disable race so stale startup polling never overwrites disabled status", async () => {
    const statuses = [];
    let stopCalls = 0;
    let disableRemoteCalls = 0;
    let releaseFirstPoll;
    let supersededSeen = false;

    const controller = createDesktopWebHostSyncController({
      setRuntimeStatus: (status) => statuses.push(status),
      ensureWorkbenchProcess: async (_config, isSuperseded) => {
        await new Promise((resolve) => {
          releaseFirstPoll = resolve;
        });
        supersededSeen = isSuperseded();
      },
      stopWorkbenchProcess: async () => {
        stopCalls += 1;
      },
      disableRemoteControl: async () => {
        disableRemoteCalls += 1;
      },
    });

    const first = controller.sync({ enabled: true, host: "127.0.0.1", port: 18800 });
    // Yield so the first sync enters ensureWorkbenchProcess.
    await Promise.resolve();
    const second = controller.sync({ enabled: false, host: "127.0.0.1", port: 18800 });

    releaseFirstPoll();
    await Promise.all([first, second]);

    assert.equal(supersededSeen, true);
    assert.equal(disableRemoteCalls, 0);
    assert.equal(stopCalls, 1);
    assert.deepEqual(statuses, [
      { state: "starting", host: "127.0.0.1", port: 18800 },
      { state: "disabled", host: "127.0.0.1", port: 18800 },
    ]);
  });

  test("serializes concurrent enable calls without overlapping process startup", async () => {
    const statuses = [];
    let activeSpawns = 0;
    let maxConcurrentSpawns = 0;
    let totalSpawns = 0;

    const controller = createDesktopWebHostSyncController({
      setRuntimeStatus: (status) => statuses.push(status),
      ensureWorkbenchProcess: async () => {
        totalSpawns += 1;
        activeSpawns += 1;
        maxConcurrentSpawns = Math.max(maxConcurrentSpawns, activeSpawns);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeSpawns -= 1;
      },
      stopWorkbenchProcess: async () => {},
      disableRemoteControl: async () => {},
    });

    const p1 = controller.sync({ enabled: true, host: "127.0.0.1", port: 18800 });
    // Yield so p1 actually starts ensureWorkbenchProcess before p2/p3 arrive.
    await Promise.resolve();
    const p2 = controller.sync({ enabled: true, host: "127.0.0.1", port: 18801 });
    const p3 = controller.sync({ enabled: true, host: "127.0.0.1", port: 18802 });

    await Promise.all([p1, p2, p3]);

    assert.equal(maxConcurrentSpawns, 1);
    // p1 started first (then superseded), p2 was skipped before running, p3 ran to completion.
    assert.equal(totalSpawns, 2);
    assert.deepEqual(statuses[statuses.length - 1], {
      state: "running",
      host: "127.0.0.1",
      port: 18802,
      url: "http://127.0.0.1:18802",
    });
  });

  test("shutdown supersedes in-flight polling, stops owned workbench child, and ignores later syncs", async () => {
    const statuses = [];
    let stopCalls = 0;
    let releasePoll;
    let supersededOnShutdown = false;

    const controller = createDesktopWebHostSyncController({
      setRuntimeStatus: (status) => statuses.push(status),
      ensureWorkbenchProcess: async (_config, isSuperseded) => {
        await new Promise((resolve) => {
          releasePoll = resolve;
        });
        supersededOnShutdown = isSuperseded();
      },
      stopWorkbenchProcess: async () => {
        stopCalls += 1;
      },
      disableRemoteControl: async () => {},
    });

    const syncPromise = controller.sync({ enabled: true, host: "127.0.0.1", port: 18800 });
    await Promise.resolve();

    const shutdownPromise = controller.shutdown();
    releasePoll();
    await Promise.all([syncPromise, shutdownPromise]);

    assert.equal(supersededOnShutdown, true);
    assert.equal(stopCalls, 1);
    assert.deepEqual(statuses, [{ state: "starting", host: "127.0.0.1", port: 18800 }]);

    // Subsequent sync after shutdown is ignored.
    await controller.sync({ enabled: true, host: "127.0.0.1", port: 18800 });
    assert.equal(statuses.length, 1);
  });
});

describe("MainRuntimeState beginShutdown workbench child cleanup", () => {
  test("stops an owned env-started workbench child before completing quit", async () => {
    const state = createMainRuntimeState();
    const events = [];
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.kill = (signal) => {
      events.push(`child.kill:${signal}`);
      setImmediate(() => {
        child.exitCode = 0;
        child.emit("exit", 0);
      });
    };
    state.desktopWorkbenchProcess.child = child;

    let completedResolve;
    const completed = new Promise((resolve) => {
      completedResolve = resolve;
    });

    const prevented = state.beginShutdown(
      () => {
        events.push("quit");
        completedResolve();
      },
      {
        beforeHostShutdown: async () => {
          events.push("web-host-sync.shutdown");
        },
      },
    );

    assert.equal(prevented, true);
    await completed;

    assert.equal(state.desktopWorkbenchProcess.child, undefined);
    assert.deepEqual(events, ["web-host-sync.shutdown", "child.kill:SIGTERM", "quit"]);

    // Second before-quit after shutdown completes does not prevent quit again.
    assert.equal(
      state.beginShutdown(() => {
        events.push("unexpected");
      }),
      false,
    );
  });
});
