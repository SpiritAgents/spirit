import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { normalizeRemoteControlConfig } from "./config.js";
import { RemoteControlManager } from "./manager.js";

async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), "remote-control-manager-"));
  const confirmations: unknown[] = [];
  const manager = new RemoteControlManager({
    dataDir,
    onConfirmationRequested: (pairing) => confirmations.push(pairing),
  });
  await manager.registerHost("test-instance", process.pid, "127.0.0.1", 7788);
  await manager.enable();
  return { dataDir, manager, confirmations };
}

test("requires approval before a pending token becomes an active device", async () => {
  const { dataDir, manager, confirmations } = await fixture();
  try {
    const enrollment = await manager.pair({
      ownerClientId: "desktop-owner",
      origin: "http://127.0.0.1:7788",
      output: "svg",
    });
    assert.equal(enrollment.url, `http://127.0.0.1:7788/?token=${enrollment.token}`);
    assert.ok(enrollment.qrCodeSvg?.includes("<svg"));
    const pending = await manager.requestAccess(enrollment.token, {
      userAgent: "Example Browser",
      ip: "127.0.0.1",
    });
    assert.equal(pending.code, "DEVICE_APPROVAL_REQUIRED");
    await manager.requestAccess(enrollment.token, { userAgent: "Example Browser" });
    assert.equal(confirmations.length, 1);

    const pendingState = await manager.getState();
    const pendingProjection = pendingState.pendingPairing;
    assert.ok(pendingProjection);
    assert.equal("tokenHash" in pendingProjection, false);
    assert.equal("token" in pendingProjection, false);
    await assert.rejects(manager.approvePairing(enrollment.pairingId, "other-owner"));

    const approved = await manager.approvePairing(enrollment.pairingId, "desktop-owner");
    assert.equal(approved.devices.length, 1);
    assert.equal(approved.hasCompletedPairing, true);
    const access = await manager.requestAccess(enrollment.token, { recordConnection: true });
    assert.equal(access.code, "OK");
    const renamed = await manager.renameDevice(approved.devices[0]!.id, "My Device");
    assert.equal(renamed.devices[0]!.name, "My Device");
    assert.equal(renamed.devices[0]!.customName, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("rejection rotates enrollment and startup removes stale pending state", async () => {
  const { dataDir, manager } = await fixture();
  try {
    const first = await manager.pair({
      ownerClientId: "cli-owner",
      origin: "http://127.0.0.1:7788",
      output: "terminal",
    });
    assert.ok(first.qrCodeTerminal);
    await manager.requestAccess(first.token, {});
    const replacement = await manager.rejectPairing(first.pairingId, "cli-owner", "terminal");
    assert.ok(first.token !== replacement.token);
    assert.equal((await manager.requestAccess(first.token, {})).code, "TOKEN_REQUIRED");

    const restarted = new RemoteControlManager({ dataDir });
    await restarted.initialize();
    assert.equal((await restarted.getState()).pendingPairing, undefined);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("incomplete device and pairing records cannot grant access", () => {
  const config = normalizeRemoteControlConfig({
    enabled: true,
    hasCompletedPairing: true,
    devices: [{ id: "invalid" }],
    pendingPairing: { tokenHash: "invalid" },
  });
  assert.deepEqual(config.devices, []);
  assert.equal(config.pendingPairing, undefined);
});

test("enable persists desired state before a Workbench Host attaches", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "remote-control-no-host-"));
  const manager = new RemoteControlManager({ dataDir });
  try {
    await manager.enable();
    assert.equal((await manager.getState()).enabled, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("same-instance host heartbeats refresh the lease without broadcasting updates", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "remote-control-heartbeat-"));
  let notifications = 0;
  const manager = new RemoteControlManager({
    dataDir,
    onStateChanged: () => {
      notifications += 1;
    },
  });
  try {
    await manager.registerHost("workbench-test", process.pid, "127.0.0.1", 7788);
    assert.equal(notifications, 1);
    const firstLease = JSON.parse(
      await readFile(join(dataDir, "server", "remote-control-host.json"), "utf8"),
    ) as { startedAt: number; heartbeatAt: number };

    await manager.registerHost("workbench-test", process.pid, "127.0.0.1", 7788);

    assert.equal(notifications, 1);
    const secondLease = JSON.parse(
      await readFile(join(dataDir, "server", "remote-control-host.json"), "utf8"),
    ) as { startedAt: number; heartbeatAt: number };
    assert.equal(secondLease.startedAt, firstLease.startedAt);
    assert.ok(secondLease.heartbeatAt >= firstLease.heartbeatAt);
    assert.equal((await manager.getState()).hostAvailable, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("a stale lease becoming available again emits one recovery update", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "remote-control-stale-heartbeat-"));
  let notifications = 0;
  const manager = new RemoteControlManager({
    dataDir,
    onStateChanged: () => {
      notifications += 1;
    },
  });
  try {
    await manager.registerHost("workbench-test", process.pid, "127.0.0.1", 7788);
    assert.equal(notifications, 1);
    const path = join(dataDir, "server", "remote-control-host.json");
    const stale = JSON.parse(await readFile(path, "utf8")) as { heartbeatAt: number };
    stale.heartbeatAt = Date.now() - 31_000;
    await writeFile(path, JSON.stringify(stale));

    await manager.registerHost("workbench-test", process.pid, "127.0.0.1", 7788);

    assert.equal(notifications, 2);
    assert.equal((await manager.getState()).hostAvailable, true);
    await manager.registerHost("workbench-test", process.pid, "127.0.0.1", 7788);
    assert.equal(notifications, 2);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("RemoteControlManager caches webHost config across requestAccess calls and invalidates on revoke", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-remote-control-cache-"));
  try {
    const manager = new RemoteControlManager({ dataDir });
    await manager.initialize();
    await manager.enable();
    await manager.registerHost("workbench-cache-test", process.pid, "127.0.0.1", 7788);
    const enrollment = await manager.pair({
      ownerClientId: "owner-1",
      origin: "http://127.0.0.1:7788",
    });
    await manager.requestAccess(enrollment.token, { userAgent: "Test", ip: "127.0.0.1" });
    const approved = await manager.approvePairing(enrollment.pairingId, "owner-1");
    const deviceId = approved.devices[0]?.id;
    assert.ok(deviceId);

    // Count underlying ConfigStore disk reads during repeated requestAccess checks.
    const internalStore = (
      manager as unknown as { store: { readSection: (...args: unknown[]) => Promise<unknown> } }
    ).store;
    const origReadSection = internalStore.readSection.bind(internalStore);
    let diskReads = 0;
    internalStore.readSection = async (...args: unknown[]) => {
      diskReads += 1;
      return origReadSection(...args);
    };

    for (let i = 0; i < 25; i += 1) {
      const result = await manager.requestAccess(enrollment.token, { ip: "127.0.0.1" });
      assert.equal(result.code, "OK");
    }
    // First call after write populates the verified cache; the remaining 24 hit memory.
    assert.equal(diskReads, 1);

    // Revoking must immediately invalidate the cached token.
    await manager.revokeDevice(deviceId);
    const afterRevoke = await manager.requestAccess(enrollment.token, { ip: "127.0.0.1" });
    assert.equal(afterRevoke.code, "TOKEN_REQUIRED");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("RemoteControlManager does not repopulate stale cache when read races with revokeDevice", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-remote-control-race-"));
  try {
    const manager = new RemoteControlManager({ dataDir });
    await manager.initialize();
    await manager.enable();
    await manager.registerHost("workbench-race-test", process.pid, "127.0.0.1", 7788);
    const enrollment = await manager.pair({
      ownerClientId: "owner-1",
      origin: "http://127.0.0.1:7788",
    });
    await manager.requestAccess(enrollment.token, { userAgent: "Test", ip: "127.0.0.1" });
    const approved = await manager.approvePairing(enrollment.pairingId, "owner-1");
    const deviceId = approved.devices[0]?.id;
    assert.ok(deviceId);

    const internalStore = (
      manager as unknown as { store: { readSection: (...args: unknown[]) => Promise<unknown> } }
    ).store;
    const origReadSection = internalStore.readSection.bind(internalStore);
    let releaseFirstRead!: () => void;
    let firstReadStarted!: () => void;
    const firstReadStartedPromise = new Promise<void>((resolve) => {
      firstReadStarted = resolve;
    });
    const firstReadGate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    let intercepted = false;
    internalStore.readSection = async (...args: unknown[]) => {
      const value = await origReadSection(...args);
      if (!intercepted) {
        intercepted = true;
        firstReadStarted();
        await firstReadGate;
      }
      return value;
    };

    // Start a cold requestAccess that reads pre-revoke config, pause before it caches.
    const inFlightAccess = manager.requestAccess(enrollment.token, { ip: "127.0.0.1" });
    await firstReadStartedPromise;

    // Revoke the device while the earlier read is in flight.
    await manager.revokeDevice(deviceId);
    releaseFirstRead();
    await inFlightAccess;

    // Subsequent access must NOT observe the stale pre-revoke cache.
    const afterRace = await manager.requestAccess(enrollment.token, { ip: "127.0.0.1" });
    assert.equal(afterRace.code, "TOKEN_REQUIRED");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("cancelOwnerPairing and cancelPairing short-circuit with zero disk writes when no pending pairing matches", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-rc-zero-write-"));
  let broadcasts = 0;
  try {
    const manager = new RemoteControlManager({
      dataDir,
      onStateChanged: () => {
        broadcasts += 1;
      },
    });
    await manager.registerHost("workbench-zero-write", process.pid, "127.0.0.1", 7788);
    await manager.enable();

    const internalStore = (
      manager as unknown as { store: { updateSection: (...args: unknown[]) => Promise<unknown> } }
    ).store;
    const origUpdateSection = internalStore.updateSection.bind(internalStore);
    let diskWrites = 0;
    internalStore.updateSection = async (...args: unknown[]) => {
      diskWrites += 1;
      return origUpdateSection(...args);
    };

    // Warm cache, then reset counters.
    await manager.getState();
    diskWrites = 0;
    broadcasts = 0;

    for (let i = 0; i < 20; i += 1) {
      await manager.cancelOwnerPairing(`ws-client-${i}`);
      await manager.cancelPairing(`pair-${i}`, `ws-client-${i}`);
    }
    assert.equal(diskWrites, 0);
    assert.equal(broadcasts, 0);

    // No-op enable() when already enabled also skips disk writes and broadcasts.
    await manager.enable();
    assert.equal(diskWrites, 0);
    assert.equal(broadcasts, 0);

    // Real pending pairing is still canceled properly for its owner, but ignored for other owners.
    const enrollment = await manager.pair({
      ownerClientId: "owner-real",
      origin: "http://127.0.0.1:7788",
    });
    diskWrites = 0;
    broadcasts = 0;

    await manager.cancelOwnerPairing("other-client");
    await manager.cancelPairing("wrong-id", "owner-real");
    assert.equal(diskWrites, 0);
    assert.equal(broadcasts, 0);
    assert.equal((await manager.getState()).pendingPairing?.id, enrollment.pairingId);

    await manager.cancelOwnerPairing("owner-real");
    assert.equal(diskWrites, 1);
    assert.equal(broadcasts, 1);
    assert.equal((await manager.getState()).pendingPairing, undefined);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("requestAccess throttles lastConnectedAt disk writes within 60s and updates on metadata change or staleness", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-rc-throttle-"));
  let broadcasts = 0;
  try {
    const manager = new RemoteControlManager({
      dataDir,
      onStateChanged: () => {
        broadcasts += 1;
      },
    });
    await manager.registerHost("workbench-throttle", process.pid, "127.0.0.1", 7788);
    await manager.enable();
    const enrollment = await manager.pair({
      ownerClientId: "owner-1",
      origin: "http://127.0.0.1:7788",
    });
    await manager.requestAccess(enrollment.token, { userAgent: "Browser/1", ip: "127.0.0.1" });
    await manager.approvePairing(enrollment.pairingId, "owner-1");

    const internalStore = (
      manager as unknown as { store: { updateSection: (...args: unknown[]) => Promise<unknown> } }
    ).store;
    const origUpdateSection = internalStore.updateSection.bind(internalStore);
    let diskWrites = 0;
    internalStore.updateSection = async (...args: unknown[]) => {
      diskWrites += 1;
      return origUpdateSection(...args);
    };

    // Repeated reconnects with same metadata within 60s must not rewrite config.json.
    await manager.getState();
    diskWrites = 0;
    broadcasts = 0;
    for (let i = 0; i < 10; i += 1) {
      const res = await manager.requestAccess(enrollment.token, {
        userAgent: "Browser/1",
        ip: "127.0.0.1",
        recordConnection: true,
      });
      assert.equal(res.code, "OK");
    }
    assert.equal(diskWrites, 0);
    assert.equal(broadcasts, 0);

    // Changing userAgent or IP persists immediately.
    const changedRes = await manager.requestAccess(enrollment.token, {
      userAgent: "Browser/2",
      ip: "127.0.0.1",
      recordConnection: true,
    });
    assert.equal(changedRes.code, "OK");
    assert.equal(changedRes.device.lastUserAgent, "Browser/2");
    assert.equal(diskWrites, 1);
    assert.equal(broadcasts, 1);

    // Backdate lastConnectedAt by >60s on disk to verify staleness triggers a refresh write.
    const configPath = join(dataDir, "config.json");
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as {
      webHost: { devices: Array<{ lastConnectedAt?: string }> };
    };
    parsed.webHost.devices[0]!.lastConnectedAt = new Date(Date.now() - 120_000).toISOString();
    await writeFile(configPath, JSON.stringify(parsed, null, 2), "utf8");

    const staleRes = await manager.requestAccess(enrollment.token, {
      userAgent: "Browser/2",
      ip: "127.0.0.1",
      recordConnection: true,
    });
    assert.equal(staleRes.code, "OK");
    assert.equal(diskWrites, 2);
    assert.equal(broadcasts, 2);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("concurrent disable or cancelOwnerPairing serializes behind an in-flight enable or pair write", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-rc-concurrent-update-"));
  try {
    const manager = new RemoteControlManager({ dataDir });
    await manager.registerHost("workbench-race-update", process.pid, "127.0.0.1", 7788);

    const internalStore = (
      manager as unknown as { store: { updateSection: (...args: unknown[]) => Promise<unknown> } }
    ).store;
    const origUpdateSection = internalStore.updateSection.bind(internalStore);
    let releaseFirstWrite!: () => void;
    let firstWriteEntered!: () => void;
    const firstWriteEnteredPromise = new Promise<void>((resolve) => {
      firstWriteEntered = resolve;
    });
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let pausedOnce = false;
    internalStore.updateSection = async (...args: unknown[]) => {
      if (!pausedOnce) {
        pausedOnce = true;
        firstWriteEntered();
        await firstWriteGate;
      }
      return origUpdateSection(...args);
    };

    // Start enable() (paused inside updateSection) while disk still has enabled: false.
    const enablePromise = manager.enable();
    await firstWriteEnteredPromise;

    // Concurrent disable() must NOT short-circuit as a no-op against stale disk state.
    const disablePromise = manager.disable();
    releaseFirstWrite();
    await Promise.all([enablePromise, disablePromise]);

    assert.equal((await manager.getState()).enabled, false);

    // Same serialization check for pair() racing with cancelOwnerPairing().
    await manager.enable();
    pausedOnce = false;
    let releasePairWrite!: () => void;
    let pairWriteEntered!: () => void;
    const pairEnteredPromise = new Promise<void>((resolve) => {
      pairWriteEntered = resolve;
    });
    const pairGate = new Promise<void>((resolve) => {
      releasePairWrite = resolve;
    });
    internalStore.updateSection = async (...args: unknown[]) => {
      if (!pausedOnce) {
        pausedOnce = true;
        pairWriteEntered();
        await pairGate;
      }
      return origUpdateSection(...args);
    };

    const pairPromise = manager.pair({
      ownerClientId: "owner-race",
      origin: "http://127.0.0.1:7788",
    });
    await pairEnteredPromise;
    const cancelPromise = manager.cancelOwnerPairing("owner-race");
    releasePairWrite();
    await Promise.all([pairPromise, cancelPromise]);

    assert.equal((await manager.getState()).pendingPairing, undefined);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("steady-state host heartbeats stay in memory without rewriting disk, while endpoint changes and unregister persist", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "remote-control-memory-heartbeat-"));
  try {
    const manager = new RemoteControlManager({ dataDir });
    await manager.initialize();
    const leasePath = join(dataDir, "server", "remote-control-host.json");

    await manager.registerHost("workbench-mem", process.pid, "127.0.0.1", 7788);
    const initialStat = await stat(leasePath, { bigint: true });

    // Steady-state heartbeats do not rewrite remote-control-host.json.
    for (let i = 0; i < 5; i += 1) {
      await manager.registerHost("workbench-mem", process.pid, "127.0.0.1", 7788);
    }
    const afterHeartbeatStat = await stat(leasePath, { bigint: true });
    assert.equal(afterHeartbeatStat.mtimeNs, initialStat.mtimeNs);
    assert.equal(afterHeartbeatStat.ino, initialStat.ino);
    assert.equal((await manager.getState()).hostAvailable, true);

    // Another active instance cannot hijack an available host lease.
    await assert.rejects(
      manager.registerHost("workbench-other", process.pid, "127.0.0.1", 7799),
      /already running/,
    );

    // Changing host/port writes the updated lease to disk.
    await manager.registerHost("workbench-mem", process.pid, "127.0.0.1", 7799);
    const updatedLease = JSON.parse(await readFile(leasePath, "utf8")) as { port: number };
    assert.equal(updatedLease.port, 7799);

    // Unregister removes the lease file and clears availability.
    await manager.unregisterHost("workbench-mem");
    assert.equal((await manager.getState()).hostAvailable, false);
    await assert.rejects(stat(leasePath));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("concurrent getState during an in-memory heartbeat never observes a stale disk lease", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "remote-control-concurrent-hb-"));
  try {
    const manager = new RemoteControlManager({ dataDir });
    await manager.initialize();
    await manager.registerHost("workbench-conc", process.pid, "127.0.0.1", 7788);

    // Backdate the cached persisted timestamp while leaving the on-disk file older than 30s,
    // keeping the in-memory lease fresh — simulating >30s uptime right before a disk refresh.
    const internal = manager as unknown as {
      cachedHostLease?: { heartbeatAt: number };
      lastPersistedHeartbeatAt: number;
      readHostLeaseStatKey: () => Promise<string>;
    };
    const origStatKey = internal.readHostLeaseStatKey.bind(manager);
    const leasePath = join(dataDir, "server", "remote-control-host.json");
    const onDisk = JSON.parse(await readFile(leasePath, "utf8")) as { heartbeatAt: number };
    onDisk.heartbeatAt = Date.now() - 35_000;
    await writeFile(leasePath, JSON.stringify(onDisk), "utf8");
    // Synchronize statKey to the older disk file while keeping the in-memory lease fresh.
    const statKey = await origStatKey();
    (manager as unknown as { cachedHostLeaseStatKey: string }).cachedHostLeaseStatKey = statKey;
    internal.cachedHostLease!.heartbeatAt = Date.now();
    internal.lastPersistedHeartbeatAt = Date.now();

    // Pause getState's statKey read while an in-memory heartbeat runs concurrently.
    let releaseStat!: () => void;
    let statEntered!: () => void;
    const statEnteredPromise = new Promise<void>((resolve) => {
      statEntered = resolve;
    });
    const statGate = new Promise<void>((resolve) => {
      releaseStat = resolve;
    });
    let pausedOnce = false;
    internal.readHostLeaseStatKey = async () => {
      if (!pausedOnce) {
        pausedOnce = true;
        statEntered();
        await statGate;
      }
      return origStatKey();
    };

    const inFlightState = manager.getState();
    await statEnteredPromise;
    await manager.registerHost("workbench-conc", process.pid, "127.0.0.1", 7788);
    releaseStat();

    const state = await inFlightState;
    assert.equal(state.hostAvailable, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
