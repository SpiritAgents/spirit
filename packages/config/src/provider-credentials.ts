import { Buffer } from "node:buffer";
import path from "node:path";

import {
  defaultKeyringStore,
  keyringStore,
  type KeyringStore,
} from "./credentials/keyring-store.js";
import {
  getCachedKeyringPassword,
  getKeyringPassword,
  invalidateKeyringPasswordCache,
} from "./keyring-secret.js";
import type { ProviderCredentialChannel } from "./provider-config.js";
import { withFileWriteLock } from "./write-lock.js";

export const PROVIDER_KEYRING_SERVICE = "Spirit";

const PROVIDER_CREDENTIAL_LOCK_TIMEOUT_MS = 65_000;
const PROVIDER_CREDENTIAL_STALE_LOCK_MS = 120_000;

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

export function providerUnifiedSlotAccount(instanceId: string, slot: string): string {
  return `provider::${instanceId}::${slot}`;
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readCachedCredentialPassword(
  store: KeyringStore,
  service: string,
  account: string,
  source: "managed" | "external",
): string | undefined {
  return store === defaultKeyringStore
    ? getCachedKeyringPassword(service, account, source)
    : store.getPassword(service, account);
}

/**
 * Resolves explicit credential channel sources (`value` -> `env` -> external `keyring`)
 * without probing any internal per-instance keyring slot.
 */
export function resolveProviderCredentialChannel(
  channel?: ProviderCredentialChannel,
  options: ResolveProviderCredentialSlotOptions = {},
): string | undefined {
  if (!channel) {
    return undefined;
  }
  const env = options.env ?? process.env;
  const store = options.store ?? keyringStore();

  if (channel.value !== undefined) {
    const direct = nonBlank(channel.value);
    if (direct !== undefined) {
      return direct;
    }
  }

  if (channel.env !== undefined) {
    const fromEnv = nonBlank(env[channel.env]);
    if (fromEnv !== undefined) {
      return fromEnv;
    }
  }

  if (channel.keyring !== undefined) {
    const fromExternal = nonBlank(
      readCachedCredentialPassword(
        store,
        channel.keyring.service,
        channel.keyring.account,
        "external",
      ),
    );
    if (fromExternal !== undefined) {
      return fromExternal;
    }
  }

  return undefined;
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
  const fromChannel = resolveProviderCredentialChannel(channel, options);
  if (fromChannel !== undefined) {
    return fromChannel;
  }

  const store = options.store ?? keyringStore();
  return nonBlank(
    readCachedCredentialPassword(
      store,
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount(instanceId, slot),
      "managed",
    ),
  );
}

export function providerCredentialLockPath(
  spiritDataDir: string,
  instanceId: string,
  slot: string,
): string {
  const encodedInstance = Buffer.from(instanceId, "utf8").toString("base64url");
  const encodedSlot = Buffer.from(slot, "utf8").toString("base64url");
  return path.join(spiritDataDir, ".locks", `provider-cred-${encodedInstance}-${encodedSlot}.lock`);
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
  return withFileWriteLock(lockPath, fn, {
    timeoutMs: options.timeoutMs ?? PROVIDER_CREDENTIAL_LOCK_TIMEOUT_MS,
    staleMs: options.staleMs ?? PROVIDER_CREDENTIAL_STALE_LOCK_MS,
    ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
    timeoutMessage: `Timed out waiting for provider credential lock (${path.basename(lockPath)}).`,
  });
}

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
      if (store === defaultKeyringStore) {
        // Invalidate prior cached shard state under the cross-process lock so writes clean up
        // any shards created by another process.
        invalidateKeyringPasswordCache(PROVIDER_KEYRING_SERVICE, account);
      }
      store.setPassword(PROVIDER_KEYRING_SERVICE, account, value);
    },
    options,
  );
}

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
      if (store === defaultKeyringStore) {
        invalidateKeyringPasswordCache(PROVIDER_KEYRING_SERVICE, account);
      }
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
  options: ProviderCredentialWriteOptions & { localOnly?: boolean } = {},
): Promise<string | undefined> {
  const store = options.store ?? keyringStore();
  const account = providerUnifiedSlotAccount(instanceId, slot);
  return withProviderCredentialLock(
    spiritDataDir,
    instanceId,
    slot,
    async () => {
      if (store === defaultKeyringStore) {
        // Always read authoritative OS keyring state under the cross-process lock.
        invalidateKeyringPasswordCache(PROVIDER_KEYRING_SERVICE, account);
      }
      const current =
        store === defaultKeyringStore && options.localOnly
          ? getKeyringPassword(PROVIDER_KEYRING_SERVICE, account, "local")
          : store.getPassword(PROVIDER_KEYRING_SERVICE, account);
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

export async function deleteAllProviderInstanceCredentialsLocked(
  spiritDataDir: string,
  instanceId: string,
  slots: readonly string[],
  options: ProviderCredentialWriteOptions = {},
): Promise<void> {
  const uniqueSlots = [...new Set(slots.filter((slot) => slot.trim().length > 0))];
  await Promise.all(
    uniqueSlots.map((slot) =>
      deleteProviderCredentialSlotLocked(spiritDataDir, instanceId, slot, options),
    ),
  );
}
