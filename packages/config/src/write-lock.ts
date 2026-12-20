import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, statSync } from "node:fs";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";

import { configFilePath } from "./data-paths.js";

const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_POLL_INTERVAL_MS = 25;
const MAX_ENSURED_LOCK_DIRS = 256;
const MAX_POST_CREATE_SKIP_MS = 500;

const activeLockTokens = new Set<string>();
const ensuredLockDirs = new Set<string>();

interface InProcessLockQueue {
  held: boolean;
  waiters: Array<() => void>;
}

const inProcessLockQueues = new Map<string, InProcessLockQueue>();

export interface FileWriteLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  pollIntervalMs?: number;
  timeoutMessage?: string;
}

class FileLockBusyError extends Error {}

interface LockOwner {
  path: string;
  token: string;
  handle: Awaited<ReturnType<typeof open>>;
}

interface LockSnapshot {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  raw: string;
}

type LockInspection =
  | { state: "active" }
  | { state: "missing" }
  | { state: "stale"; snapshot: LockSnapshot };

/** Lock file path shared by Node and Rust writers of config.json. */
export function spiritConfigLockPath(spiritDataDir: string): string {
  return `${configFilePath(spiritDataDir)}.lock`;
}

async function ensureLockDirectory(lockPath: string): Promise<void> {
  const dir = path.resolve(path.dirname(lockPath));
  if (ensuredLockDirs.has(dir)) {
    return;
  }
  await mkdir(dir, { recursive: true });
  if (ensuredLockDirs.size >= MAX_ENSURED_LOCK_DIRS) {
    ensuredLockDirs.clear();
  }
  ensuredLockDirs.add(dir);
}

async function acquireInProcessLockSlot(
  lockKey: string,
  deadline: number,
  timeoutMessage: string,
): Promise<void> {
  let queue = inProcessLockQueues.get(lockKey);
  if (!queue) {
    inProcessLockQueues.set(lockKey, { held: true, waiters: [] });
    return;
  }
  if (!queue.held) {
    queue.held = true;
    return;
  }

  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    throw new FileLockBusyError(timeoutMessage);
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onGrant = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const current = inProcessLockQueues.get(lockKey);
      if (current) {
        const index = current.waiters.indexOf(onGrant);
        if (index !== -1) {
          current.waiters.splice(index, 1);
        }
        if (!current.held && current.waiters.length === 0) {
          inProcessLockQueues.delete(lockKey);
        }
      }
      reject(new FileLockBusyError(timeoutMessage));
    }, remainingMs);
    queue.waiters.push(onGrant);
  });
}

function releaseInProcessLockSlot(lockKey: string): void {
  const queue = inProcessLockQueues.get(lockKey);
  if (!queue) {
    return;
  }
  const next = queue.waiters.shift();
  if (next) {
    next();
    return;
  }
  queue.held = false;
  inProcessLockQueues.delete(lockKey);
}

/**
 * Cross-process `O_EXCL` file lock with in-process FIFO queueing, token ownership verification,
 * dead-PID detection, stale-lock age expiration, and serialized recovery lock cleanup.
 */
export async function withFileWriteLock<T>(
  lockPath: string,
  work: () => Promise<T>,
  options: FileWriteLockOptions = {},
): Promise<T> {
  const lockKey = path.resolve(lockPath);
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const timeoutMessage =
    options.timeoutMessage ?? `Timed out waiting for file write lock (${path.basename(lockPath)}).`;
  const deadline = Date.now() + timeoutMs;

  await acquireInProcessLockSlot(lockKey, deadline, timeoutMessage);
  try {
    await ensureLockDirectory(lockPath);
    const remainingOptions: FileWriteLockOptions = {
      ...options,
      timeoutMs: Math.max(0, deadline - Date.now()),
      timeoutMessage,
    };
    const owner = await acquireFileWriteLock(lockPath, true, remainingOptions);
    try {
      return await work();
    } finally {
      await releaseFileWriteLock(owner);
    }
  } finally {
    releaseInProcessLockSlot(lockKey);
  }
}

/**
 * Claim a long-lived resource without blocking another client. A live owner
 * retains its lease regardless of age. Only an abandoned partial write may
 * expire before the owner metadata can be checked.
 */
export async function tryAcquireFileLease(
  lockPath: string,
): Promise<(() => Promise<void>) | undefined> {
  await ensureLockDirectory(lockPath);
  let owner: LockOwner;
  try {
    owner = await acquireFileWriteLock(lockPath, true, { timeoutMs: 0 }, true);
  } catch (error) {
    if (error instanceof FileLockBusyError) return undefined;
    throw error;
  }
  let release: Promise<void> | undefined;
  return () => (release ??= releaseFileWriteLock(owner));
}

/** Cross-process lock shared by Node and Rust writers of config.json. */
export async function withSpiritConfigWriteLock<T>(
  spiritDataDir: string,
  work: () => Promise<T>,
  options: FileWriteLockOptions = {},
): Promise<T> {
  return withFileWriteLock(spiritConfigLockPath(spiritDataDir), work, {
    timeoutMessage: "Timed out waiting for the Spirit config write lock.",
    ...options,
  });
}

async function acquireFileWriteLock(
  lockPath: string,
  allowRecovery: boolean,
  options: FileWriteLockOptions,
  lease = false,
): Promise<LockOwner> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_LOCK_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMessage =
    options.timeoutMessage ?? `Timed out waiting for file write lock (${path.basename(lockPath)}).`;
  const deadline = Date.now() + timeoutMs;
  let retriedMissingDir = false;

  for (;;) {
    let handle: Awaited<ReturnType<typeof open>>;
    const token = randomUUID();
    const openStartedAt = Date.now();
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" && !retriedMissingDir) {
        // Parent directory may have been deleted since it was cached.
        retriedMissingDir = true;
        const dir = path.resolve(path.dirname(lockPath));
        ensuredLockDirs.delete(dir);
        await ensureLockDirectory(lockPath);
        continue;
      }
      if (code !== "EEXIST") {
        throw error;
      }
      const inspection = await inspectLockState(lockPath, staleMs, lease);
      if (inspection.state === "missing") {
        // Lock was released between open() and stat()/readFile(); retry without unlinking a
        // lock file that another writer may have already acquired in the meantime.
        continue;
      }
      if (inspection.state === "stale") {
        if (!allowRecovery) {
          removeStaleLockIfUnchanged(lockPath, inspection.snapshot);
          continue;
        }
        const recovery = await acquireFileWriteLock(`${lockPath}.recovery`, false, options);
        try {
          const latest = await inspectLockState(lockPath, staleMs, lease);
          if (latest.state === "stale" && (await isLockOwner(recovery))) {
            removeStaleLockIfUnchanged(lockPath, latest.snapshot);
          }
        } finally {
          await releaseFileWriteLock(recovery);
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new FileLockBusyError(timeoutMessage);
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      continue;
    }

    const owner: LockOwner = { path: lockPath, token, handle };
    try {
      activeLockTokens.add(token);
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }));
      // O_EXCL guarantees exclusive creation and activeLockTokens protects our fresh file from
      // same-PID reclamation. Only re-read to confirm ownership if the write could have aged
      // close to staleMs (or for recovery locks).
      const fastAcquireSafe =
        allowRecovery &&
        staleMs > 0 &&
        Date.now() - openStartedAt < Math.min(staleMs / 2, MAX_POST_CREATE_SKIP_MS);
      if (fastAcquireSafe || (await isLockOwner(owner))) {
        return owner;
      }
      await releaseFileWriteLock(owner);
    } catch (error) {
      await releaseFileWriteLock(owner);
      throw error;
    }
  }
}

async function inspectLockState(
  lockPath: string,
  staleMs: number,
  lease: boolean,
): Promise<LockInspection> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(lockPath);
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "active" };
  }

  let raw: string;
  try {
    raw = await readFile(lockPath, "utf8");
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "active" };
  }

  const snapshot: LockSnapshot = {
    dev: info.dev,
    ino: info.ino,
    size: info.size,
    mtimeMs: info.mtimeMs,
    raw,
  };
  const staleResult: LockInspection = { state: "stale", snapshot };
  const activeResult: LockInspection = { state: "active" };

  let owner: { pid?: number; token?: string };
  try {
    owner = JSON.parse(raw) as { pid?: number; token?: string };
  } catch {
    // A freshly created lock file can briefly be empty or partially written between
    // open("wx") and handle.writeFile(); treat it as active until staleMs expires.
    return Date.now() - info.mtimeMs > staleMs ? staleResult : activeResult;
  }

  if (owner.pid) {
    if (owner.pid === process.pid) {
      if (lease) return activeResult;
      return !owner.token || !activeLockTokens.has(owner.token) ? staleResult : activeResult;
    }
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      // EPERM means the process exists under another user; only ESRCH confirms it is gone.
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return staleResult;
      }
    }
    return !lease && Date.now() - info.mtimeMs > staleMs ? staleResult : activeResult;
  }

  return Date.now() - info.mtimeMs > staleMs ? staleResult : activeResult;
}

function removeStaleLockIfUnchanged(lockPath: string, expected: LockSnapshot): boolean {
  let info: ReturnType<typeof statSync>;
  let raw: string;
  try {
    info = statSync(lockPath);
    raw = readFileSync(lockPath, "utf8");
  } catch {
    return false;
  }
  if (
    info.dev !== expected.dev ||
    info.ino !== expected.ino ||
    info.size !== expected.size ||
    info.mtimeMs !== expected.mtimeMs ||
    raw !== expected.raw
  ) {
    return false;
  }
  try {
    rmSync(lockPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

async function isLockOwner(owner: LockOwner): Promise<boolean> {
  try {
    const current = JSON.parse(await readFile(owner.path, "utf8")) as { token?: string };
    return current.token === owner.token;
  } catch {
    return false;
  }
}

async function isLockOwnerByInode(owner: LockOwner): Promise<boolean | undefined> {
  if (process.platform === "win32") {
    return undefined;
  }
  try {
    // While owner.handle remains open, POSIX kernels cannot recycle its inode, so matching
    // (dev, ino) proves owner.path is still the exact file created by our O_EXCL open().
    const [handleStat, pathStat] = await Promise.all([owner.handle.stat(), stat(owner.path)]);
    if (!handleStat.ino) {
      return undefined;
    }
    return handleStat.dev === pathStat.dev && handleStat.ino === pathStat.ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    return undefined;
  }
}

async function releaseFileWriteLock(owner: LockOwner): Promise<void> {
  try {
    if (process.platform !== "win32") {
      try {
        // Keep the FD open while verifying and unlinking on POSIX so the kernel pins the inode
        // and no peer can reclaim or recycle it between the ownership check and unlink.
        const ownedByInode = await isLockOwnerByInode(owner);
        if (ownedByInode === true || (ownedByInode === undefined && (await isLockOwner(owner)))) {
          await rm(owner.path, { force: true });
        }
      } finally {
        await owner.handle.close();
      }
      return;
    }

    await owner.handle.close();
    if (await isLockOwner(owner)) {
      await rm(owner.path, { force: true });
    }
  } finally {
    activeLockTokens.delete(owner.token);
  }
}
