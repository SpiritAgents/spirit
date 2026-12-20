import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

const fsHooks = vi.hoisted(() => ({
  onBeforeRm: undefined as ((targetPath: string) => Promise<void>) | undefined,
  onAfterReadFile: undefined as ((targetPath: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const result = await actual.readFile(...args);
      if (fsHooks.onAfterReadFile && typeof args[0] === "string") {
        await fsHooks.onAfterReadFile(args[0]);
      }
      return result;
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (fsHooks.onBeforeRm && typeof args[0] === "string") {
        await fsHooks.onBeforeRm(args[0]);
      }
      return actual.rm(...args);
    },
  };
});

import { configFilePath } from "./data-paths.js";
import { emptyModelRef, SPIRIT_CONFIG_SCHEMA_VERSION } from "./schema.js";
import { createConfigStore } from "./store.js";
import {
  spiritConfigLockPath,
  tryAcquireFileLease,
  withFileWriteLock,
  withSpiritConfigWriteLock,
} from "./write-lock.js";

test("a live process retains its lease across long jobs, and a dead owner can be replaced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "resource-lease-"));
  const path = join(dir, "worker.lock");
  try {
    await writeFile(path, JSON.stringify({ pid: process.ppid, token: "peer" }));
    const before = new Date(Date.now() - 120_000);
    await utimes(path, before, before);
    assert.equal(await tryAcquireFileLease(path), undefined);

    await writeFile(path, JSON.stringify({ pid: 999_999_991, token: "abandoned" }));
    const release = await tryAcquireFileLease(path);
    assert.ok(release);
    try {
      assert.equal(await tryAcquireFileLease(path), undefined);
    } finally {
      await release();
    }
    const next = await tryAcquireFileLease(path);
    assert.ok(next);
    await release();
    assert.equal(await tryAcquireFileLease(path), undefined);
    await next();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("serializes config writers across the shared lock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-config-lock-"));
  try {
    let active = 0;
    let maxActive = 0;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        withSpiritConfigWriteLock(dir, async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active -= 1;
        }),
      ),
    );
    assert.equal(maxActive, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("does not break a freshly created empty lock file before its owner writes metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-config-lock-fresh-"));
  const lockPath = spiritConfigLockPath(dir);
  try {
    // Simulate another writer between open("wx") and handle.writeFile(): 0-byte file with fresh mtime.
    await writeFile(lockPath, "");
    let enteredBeforeRelease = false;
    let released = false;

    const contender = withSpiritConfigWriteLock(dir, async () => {
      if (!released) {
        enteredBeforeRelease = true;
      }
    });

    await new Promise((resolve) => setTimeout(resolve, 60));
    released = true;
    await rm(lockPath, { force: true });
    await contender;

    assert.equal(enteredBeforeRelease, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reclaims an expired empty lock file after the stale threshold", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-config-lock-stale-"));
  const lockPath = spiritConfigLockPath(dir);
  try {
    await writeFile(lockPath, "");
    const expiredAt = new Date(Date.now() - 60_000);
    await utimes(lockPath, expiredAt, expiredAt);

    let ran = false;
    await withSpiritConfigWriteLock(dir, async () => {
      ran = true;
    });
    assert.equal(ran, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("withFileWriteLock reclaims a lock owned by a dead PID", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-file-lock-dead-pid-"));
  const lockPath = join(dir, "custom.lock");
  try {
    await writeFile(
      lockPath,
      JSON.stringify({ pid: 999_999_991, createdAt: Date.now(), token: "dead-token" }),
      "utf8",
    );
    let ran = false;
    await withFileWriteLock(lockPath, async () => {
      ran = true;
    });
    assert.equal(ran, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ConfigStore.write preserves requested sections from the latest document", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-config-web-host-"));
  const path = configFilePath(dir);
  const webHost = { enabled: true, host: "127.0.0.1", port: 7788, devices: [] };
  try {
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        activeModel: emptyModelRef(),
        webHost,
      }),
    );
    await createConfigStore({ dataDir: dir }).write(
      {
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        activeModel: emptyModelRef(),
        uiLocale: "en-US",
      },
      { preserveSections: ["webHost"] },
    );
    const saved = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(saved.webHost, webHost);
    assert.equal(saved.uiLocale, "en-US");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("keeps active lock token registered until lock file removal completes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-file-lock-release-race-"));
  const peerDirAlias = `${dir}-peer`;
  const lockPath = join(dir, "release-race.lock");
  const peerLockPath = join(peerDirAlias, "release-race.lock");
  let writerBEntered = false;
  let writerBPromise: Promise<void> | undefined;
  let capturedLockToken: string | undefined;

  try {
    // Symlink alias bypasses the in-process FIFO queue while targeting the exact same lock file
    // on disk so Writer B exercises open("wx"), inspectLockState, and activeLockTokens before rm.
    await symlink(dir, peerDirAlias, process.platform === "win32" ? "junction" : "dir");

    fsHooks.onBeforeRm = async (targetPath: string) => {
      if (targetPath !== lockPath) {
        return;
      }
      // One-shot hook: fires after Writer A closed the handle and confirmed ownership,
      // immediately before rm(lockPath).
      fsHooks.onBeforeRm = undefined;
      const raw = JSON.parse(await readFile(lockPath, "utf8")) as { token?: string };
      capturedLockToken = raw.token;

      writerBPromise = withFileWriteLock(
        peerLockPath,
        async () => {
          writerBEntered = true;
        },
        { pollIntervalMs: 5 },
      );

      // Give Writer B multiple poll cycles; it must NOT treat Writer A's lock as stale.
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(writerBEntered, false);
    };

    await withFileWriteLock(lockPath, async () => {});
    assert.ok(writerBPromise, "expected Writer B to be spawned before lock unlink");
    await writerBPromise;
    assert.equal(writerBEntered, true);

    // After release completes, Writer A's token must be removed from activeLockTokens so an
    // orphaned same-PID lock carrying that token is reclaimed as stale.
    assert.ok(capturedLockToken);
    await writeFile(
      lockPath,
      JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: capturedLockToken }),
      "utf8",
    );
    let reclaimed = false;
    await withFileWriteLock(lockPath, async () => {
      reclaimed = true;
    });
    assert.equal(reclaimed, true);
  } finally {
    fsHooks.onBeforeRm = undefined;
    await rm(peerDirAlias, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test("stale recovery lock cleanup does not unlink a live recovery lock acquired by another recoverer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-file-lock-recovery-race-"));
  const peerDirAlias = `${dir}-peer`;
  const lockPath = join(dir, "shared.lock");
  const recoveryPath = `${lockPath}.recovery`;
  const peerLockPath = join(peerDirAlias, "shared.lock");
  const deadOwner = JSON.stringify({ pid: 999_999_991, createdAt: Date.now(), token: "dead" });

  let active = 0;
  let maxActive = 0;
  let callerAHoldsRecovery!: () => void;
  const callerAHoldsRecoveryPromise = new Promise<void>((resolve) => {
    callerAHoldsRecovery = resolve;
  });
  let releaseCallerARecovery!: () => void;
  const callerACanFinishRecovery = new Promise<void>((resolve) => {
    releaseCallerARecovery = resolve;
  });
  let callerAPromise: Promise<void> | undefined;

  try {
    // Symlink alias gives Caller A an independent in-process queue path while pointing at the
    // exact same underlying lock and recovery files on disk, modeling a second OS process.
    await symlink(dir, peerDirAlias, process.platform === "win32" ? "junction" : "dir");

    // Both main lock and recovery lock start stale (owned by a dead PID).
    await writeFile(lockPath, deadOwner, "utf8");
    await writeFile(recoveryPath, deadOwner, "utf8");

    let callerAMainReads = 0;
    let recoveryTokenHeldByA: string | undefined;

    fsHooks.onAfterReadFile = async (targetPath: string) => {
      if (targetPath === recoveryPath && !callerAPromise) {
        // Pause Caller B right after inspecting stale recoveryPath (before unlinking it).
        // Start Caller A, which reclaims stale recoveryPath and acquires a live recovery lock.
        callerAPromise = withFileWriteLock(
          peerLockPath,
          async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 25));
            active -= 1;
          },
          { pollIntervalMs: 5 },
        );
        await callerAHoldsRecoveryPromise;
        return;
      }

      if (targetPath === peerLockPath && callerAPromise) {
        callerAMainReads += 1;
        // 1st read: Caller A checks lockPath before acquiring recoveryPath.
        // 2nd read: Caller A re-checks lockPath WHILE holding the live recoveryPath lock.
        if (callerAMainReads === 2) {
          const liveRecovery = JSON.parse(await readFile(recoveryPath, "utf8")) as {
            token?: string;
          };
          recoveryTokenHeldByA = liveRecovery.token;
          fsHooks.onAfterReadFile = undefined;
          callerAHoldsRecovery();
          await callerACanFinishRecovery;
        }
      }
    };

    const callerBPromise = withFileWriteLock(
      lockPath,
      async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        active -= 1;
      },
      { pollIntervalMs: 5 },
    );

    await callerAHoldsRecoveryPromise;
    // Give Caller B multiple poll cycles to run removeStaleLockIfUnchanged against Caller A's live recovery lock.
    await new Promise((resolve) => setTimeout(resolve, 40));
    const currentRecovery = JSON.parse(await readFile(recoveryPath, "utf8")) as { token?: string };
    assert.ok(recoveryTokenHeldByA);
    assert.equal(currentRecovery.token, recoveryTokenHeldByA);

    releaseCallerARecovery();
    await Promise.all([callerAPromise, callerBPromise]);
    assert.equal(maxActive, 1);
  } finally {
    fsHooks.onAfterReadFile = undefined;
    callerAHoldsRecovery();
    releaseCallerARecovery();
    await rm(peerDirAlias, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent in-process withFileWriteLock calls execute in strict FIFO order and honor timeoutMs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-file-lock-fifo-"));
  const lockPath = join(dir, "nested", "fifo.lock");
  try {
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        withFileWriteLock(lockPath, async () => {
          order.push(index);
          await new Promise((resolve) => setTimeout(resolve, 2));
        }),
      ),
    );
    assert.deepEqual(order, [0, 1, 2, 3, 4, 5]);

    // Verify timeoutMs is honored while waiting in the in-process queue.
    let releaseHolder!: () => void;
    const holderStarted = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let allowHolderExit!: () => void;
    const holderExit = new Promise<void>((resolve) => {
      allowHolderExit = resolve;
    });
    const holder = withFileWriteLock(lockPath, async () => {
      releaseHolder();
      await holderExit;
    });
    await holderStarted;
    await assert.rejects(
      () =>
        withFileWriteLock(lockPath, async () => {}, {
          timeoutMs: 25,
          timeoutMessage: "in-process queue timed out",
        }),
      /in-process queue timed out/,
    );
    allowHolderExit();
    await holder;

    // Verify deleted cached parent directory is transparently recreated.
    await rm(join(dir, "nested"), { recursive: true, force: true });
    let ranAfterDelete = false;
    await withFileWriteLock(lockPath, async () => {
      ranAfterDelete = true;
    });
    assert.equal(ranAfterDelete, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
