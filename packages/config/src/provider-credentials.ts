import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";

import { keyringStore, type KeyringStore } from "./credentials/keyring-store.js";
import type { ProviderCredentialChannel } from "./provider-config-v2.js";

export const PROVIDER_KEYRING_SERVICE = "Spirit";

const PROVIDER_CREDENTIAL_LOCK_TIMEOUT_MS = 65_000;
const PROVIDER_CREDENTIAL_STALE_LOCK_MS = 120_000;
const activeCredentialLockTokens = new Set<string>();

export interface ResolveProviderCredentialSlotOptions {
  /** Env map to read `env` channels from; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Optional keyring store override (primarily for tests). */
  store?: KeyringStore;
}

export interface ProviderCredentialLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  pollIntervalMs?: number;
}

export interface ProviderCredentialWriteOptions extends ProviderCredentialLockOptions {
  store?: KeyringStore;
}

/**
 * Uniform internal keyring account for every provider credential slot (including `apiKey`):
 * `provider::{instanceId}::{slot}` under service `"Spirit"`.
 */
export function providerUnifiedSlotAccount(instanceId: string, slot: string): string {
  return `provider::${instanceId}::${slot}`;
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Resolves one provider credential slot in the canonical order:
 * `value` -> `env` -> `keyring` (external) -> internal keyring `provider::{instanceId}::{slot}`.
 * Blank/whitespace-only values fall through to the next channel.
 */
export function resolveProviderCredentialSlot(
  instanceId: string,
  slot: string,
  channel?: ProviderCredentialChannel,
  options: ResolveProviderCredentialSlotOptions = {},
): string | undefined {
  const env = options.env ?? process.env;
  const store = options.store ?? keyringStore();

  if (channel?.value !== undefined) {
    const direct = nonBlank(channel.value);
    if (direct !== undefined) {
      return direct;
    }
  }

  if (channel?.env !== undefined) {
    const fromEnv = nonBlank(env[channel.env]);
    if (fromEnv !== undefined) {
      return fromEnv;
    }
  }

  if (channel?.keyring !== undefined) {
    const fromExternal = nonBlank(
      store.getPassword(channel.keyring.service, channel.keyring.account),
    );
    if (fromExternal !== undefined) {
      return fromExternal;
    }
  }

  return nonBlank(
    store.getPassword(PROVIDER_KEYRING_SERVICE, providerUnifiedSlotAccount(instanceId, slot)),
  );
}

/** Computes the lock file path `<spiritDataDir>/.locks/provider-cred-<b64url(id)>-<b64url(slot)>.lock`. */
export function providerCredentialLockPath(
  spiritDataDir: string,
  instanceId: string,
  slot: string,
): string {
  const encodedInstance = Buffer.from(instanceId, "utf8").toString("base64url");
  const encodedSlot = Buffer.from(slot, "utf8").toString("base64url");
  return path.join(spiritDataDir, ".locks", `provider-cred-${encodedInstance}-${encodedSlot}.lock`);
}

interface CredentialLockOwner {
  path: string;
  token: string;
  handle: Awaited<ReturnType<typeof open>>;
}

/**
 * Cross-process `O_EXCL` file lock serializing writers to a provider credential slot across
 * Daemon, ACP, and CLI processes sharing a Spirit data directory.
 */
export async function withProviderCredentialLock<T>(
  spiritDataDir: string,
  instanceId: string,
  slot: string,
  fn: () => Promise<T>,
  options: ProviderCredentialLockOptions = {},
): Promise<T> {
  const lockPath = providerCredentialLockPath(spiritDataDir, instanceId, slot);
  await mkdir(path.dirname(lockPath), { recursive: true });
  const owner = await acquireCredentialLock(lockPath, true, options);
  try {
    return await fn();
  } finally {
    await releaseCredentialLock(owner);
  }
}

async function acquireCredentialLock(
  lockPath: string,
  allowRecovery: boolean,
  options: ProviderCredentialLockOptions,
): Promise<CredentialLockOwner> {
  const timeoutMs = options.timeoutMs ?? PROVIDER_CREDENTIAL_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? PROVIDER_CREDENTIAL_STALE_LOCK_MS;
  const pollIntervalMs = options.pollIntervalMs ?? 25;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    let handle: Awaited<ReturnType<typeof open>>;
    const token = randomUUID();
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const state = await inspectCredentialLockState(lockPath, staleMs);
      if (state === "missing") {
        continue;
      }
      if (state === "stale") {
        if (!allowRecovery) {
          await rm(lockPath, { force: true });
          continue;
        }
        const recovery = await acquireCredentialLock(`${lockPath}.recovery`, false, options);
        try {
          if (
            (await isCredentialLockOwner(recovery)) &&
            (await inspectCredentialLockState(lockPath, staleMs)) === "stale"
          ) {
            await rm(lockPath, { force: true });
          }
        } finally {
          await releaseCredentialLock(recovery);
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for provider credential lock (${path.basename(lockPath)}).`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      continue;
    }

    const owner: CredentialLockOwner = { path: lockPath, token, handle };
    try {
      activeCredentialLockTokens.add(token);
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }));
      if (await isCredentialLockOwner(owner)) {
        return owner;
      }
      await releaseCredentialLock(owner);
    } catch (error) {
      await releaseCredentialLock(owner);
      throw error;
    }
  }
}

type LockState = "active" | "missing" | "stale";

async function inspectCredentialLockState(lockPath: string, staleMs: number): Promise<LockState> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(lockPath);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "active";
  }

  let raw: string;
  try {
    raw = await readFile(lockPath, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "active";
  }

  let owner: { pid?: number; token?: string };
  try {
    owner = JSON.parse(raw) as { pid?: number; token?: string };
  } catch {
    // A freshly created lock file can briefly be empty between open("wx") and writeFile().
    return Date.now() - info.mtimeMs > staleMs ? "stale" : "active";
  }

  if (owner.pid) {
    if (owner.pid === process.pid) {
      return !owner.token || !activeCredentialLockTokens.has(owner.token) ? "stale" : "active";
    }
    try {
      process.kill(owner.pid, 0);
      return Date.now() - info.mtimeMs > staleMs ? "stale" : "active";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH" ? "stale" : "active";
    }
  }

  return Date.now() - info.mtimeMs > staleMs ? "stale" : "active";
}

async function isCredentialLockOwner(owner: CredentialLockOwner): Promise<boolean> {
  try {
    const current = JSON.parse(await readFile(owner.path, "utf8")) as { token?: string };
    return current.token === owner.token;
  } catch {
    return false;
  }
}

async function releaseCredentialLock(owner: CredentialLockOwner): Promise<void> {
  await owner.handle.close().finally(() => {
    activeCredentialLockTokens.delete(owner.token);
  });
  if (await isCredentialLockOwner(owner)) {
    await rm(owner.path, { force: true });
  }
}

/** Writes one provider credential slot to the internal keyring under the cross-process lock. */
export async function setProviderCredentialSlotLocked(
  spiritDataDir: string,
  instanceId: string,
  slot: string,
  value: string,
  options: ProviderCredentialWriteOptions = {},
): Promise<void> {
  const store = options.store ?? keyringStore();
  const account = providerUnifiedSlotAccount(instanceId, slot);
  await withProviderCredentialLock(
    spiritDataDir,
    instanceId,
    slot,
    async () => {
      store.setPassword(PROVIDER_KEYRING_SERVICE, account, value);
    },
    options,
  );
}

/** Deletes one provider credential slot (and any shards) from the internal keyring under lock. */
export async function deleteProviderCredentialSlotLocked(
  spiritDataDir: string,
  instanceId: string,
  slot: string,
  options: ProviderCredentialWriteOptions = {},
): Promise<void> {
  const store = options.store ?? keyringStore();
  const account = providerUnifiedSlotAccount(instanceId, slot);
  await withProviderCredentialLock(
    spiritDataDir,
    instanceId,
    slot,
    async () => {
      store.deletePassword(PROVIDER_KEYRING_SERVICE, account);
    },
    options,
  );
}

/**
 * Atomic read-modify-write for a provider credential slot under the cross-process lock.
 * Returning `undefined` deletes the slot; returning the same value skips writing.
 */
export async function updateProviderCredentialSlotLocked(
  spiritDataDir: string,
  instanceId: string,
  slot: string,
  updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  options: ProviderCredentialWriteOptions = {},
): Promise<string | undefined> {
  const store = options.store ?? keyringStore();
  const account = providerUnifiedSlotAccount(instanceId, slot);
  return withProviderCredentialLock(
    spiritDataDir,
    instanceId,
    slot,
    async () => {
      const current = store.getPassword(PROVIDER_KEYRING_SERVICE, account);
      const next = await updater(current);
      if (next === current) {
        return current;
      }
      if (next === undefined) {
        if (current !== undefined) {
          store.deletePassword(PROVIDER_KEYRING_SERVICE, account);
        }
        return undefined;
      }
      store.setPassword(PROVIDER_KEYRING_SERVICE, account, next);
      return next;
    },
    options,
  );
}

/** Deletes every listed credential slot (including shards) for a provider instance under lock. */
export async function deleteAllProviderInstanceCredentialsLocked(
  spiritDataDir: string,
  instanceId: string,
  slots: readonly string[],
  options: ProviderCredentialWriteOptions = {},
): Promise<void> {
  const uniqueSlots = [...new Set(slots.filter((slot) => slot.trim().length > 0))];
  for (const slot of uniqueSlots) {
    await deleteProviderCredentialSlotLocked(spiritDataDir, instanceId, slot, options);
  }
}

/**
 * Migrates a keyring entry (including sharded values transparently via `getKeyringPassword` /
 * `setKeyringPassword`) from `oldAccount` to `newAccount`, deleting `oldAccount` and its shards
 * only after `newAccount` is persisted.
 */
export function migrateProviderKeyringAccount(
  oldAccount: string,
  newAccount: string,
  options: { service?: string; store?: KeyringStore } = {},
): boolean {
  if (oldAccount === newAccount) {
    return false;
  }
  const service = options.service ?? PROVIDER_KEYRING_SERVICE;
  const store = options.store ?? keyringStore();
  const value = store.getPassword(service, oldAccount);
  if (value === undefined) {
    return false;
  }
  store.setPassword(service, newAccount, value);
  store.deletePassword(service, oldAccount);
  return true;
}
