import { Entry } from "@napi-rs/keyring";

import {
  deleteSharedMacKeychainPassword,
  getSharedMacKeychainPassword,
  setSharedMacKeychainPassword,
  sharedMacKeychainAccessGroup,
} from "./macos-keychain.js";

const KEYRING_SERVICE = "Spirit";

// Preview profiles inherit existing provider slots read-only. All overrides
// (including extension secrets) live in a separate OS keyring service.
function privateService(service: string): string {
  const id = process.env.SPIRIT_PREVIEW_ID;
  return id && service === KEYRING_SERVICE ? `${service} Preview ${id}` : service;
}

function inheritsProviderSlot(service: string, account: string): boolean {
  const prefix = "provider::";
  const providers = process.env.SPIRIT_PREVIEW_PROVIDERS;
  if (!providers || privateService(service) === service || !account.startsWith(prefix)) {
    return false;
  }
  // Only the slot key is delimiter-free. Instance IDs can contain commas and "::".
  const separator = account.lastIndexOf("::");
  if (separator <= prefix.length || separator + 2 === account.length) return false;
  try {
    const ids: unknown = JSON.parse(providers);
    return Array.isArray(ids) && ids.includes(account.slice(prefix.length, separator));
  } catch {
    return false;
  }
}

/** Windows Credential Manager UTF-16 blob limit (bytes). */
export const KEYRING_MAX_UTF16_BYTES = 2560;

/** Chunk size with margin below {@link KEYRING_MAX_UTF16_BYTES}. */
export const KEYRING_MAX_CHUNK_UTF16_BYTES = 2500;

export const KEYRING_SHARD_MARKER = "__spirit_keyring_sharded_v1__:";

/** Short read-cache TTL to absorb hot bursts while limiting cross-process staleness. */
export const KEYRING_CACHE_TTL_MS = 2_000;

const KEYRING_CACHE_MAX_ENTRIES = 256;

interface KeyringCacheEntry {
  value: string | undefined;
  expiresAt: number;
}

const keyringReadCache = new Map<string, KeyringCacheEntry>();

function keyringCacheKey(service: string, account: string): string {
  return `${usesSharedAccessGroup(service) ? "1" : "0"}\0${service}\0${account}`;
}

function getCachedKeyringEntry(key: string, now: number): KeyringCacheEntry | undefined {
  const entry = keyringReadCache.get(key);
  if (!entry) {
    return undefined;
  }
  if (entry.expiresAt <= now) {
    keyringReadCache.delete(key);
    return undefined;
  }
  // Refresh LRU order.
  keyringReadCache.delete(key);
  keyringReadCache.set(key, entry);
  return entry;
}

function setCachedKeyringEntry(key: string, value: string | undefined, now: number): void {
  keyringReadCache.delete(key);
  if (keyringReadCache.size >= KEYRING_CACHE_MAX_ENTRIES) {
    const oldest = keyringReadCache.keys().next().value;
    if (oldest !== undefined) {
      keyringReadCache.delete(oldest);
    }
  }
  keyringReadCache.set(key, {
    value,
    expiresAt: now + KEYRING_CACHE_TTL_MS,
  });
}

/**
 * Invalidates cached keyring reads in this process.
 * - With no arguments: clears the entire cache.
 * - With `service` only: clears all entries for that service.
 * - With `service` and `account`: clears that specific entry across access-group modes.
 */
export function invalidateKeyringPasswordCache(service?: string, account?: string): void {
  if (service === undefined) {
    keyringReadCache.clear();
    return;
  }
  service = privateService(service);
  if (account !== undefined) {
    keyringReadCache.delete(`0\0${service}\0${account}`);
    keyringReadCache.delete(`1\0${service}\0${account}`);
    return;
  }
  const prefix0 = `0\0${service}\0`;
  const prefix1 = `1\0${service}\0`;
  for (const key of keyringReadCache.keys()) {
    if (key.startsWith(prefix0) || key.startsWith(prefix1)) {
      keyringReadCache.delete(key);
    }
  }
}

export function shardKeyringAccount(baseAccount: string, index: number): string {
  return `${baseAccount}::shard::${index}`;
}

export function splitKeyringPassword(
  password: string,
  maxUtf16Bytes = KEYRING_MAX_CHUNK_UTF16_BYTES,
): string[] {
  // JS strings are UTF-16 code unit sequences, so UTF-16LE byte length is identically length * 2.
  if (password.length * 2 <= maxUtf16Bytes) {
    return [password];
  }

  const maxCodeUnits = Math.max(1, Math.floor(maxUtf16Bytes / 2));
  const chunks: string[] = [];
  let offset = 0;
  while (offset < password.length) {
    let end = Math.min(password.length, offset + maxCodeUnits);
    // Never split inside a surrogate pair: a lone surrogate is replaced with U+FFFD when
    // written to the keyring, so reassembly would not match the original. Leave the whole pair for the next shard.
    if (
      end < password.length &&
      end - offset > 1 &&
      isHighSurrogate(password.charCodeAt(end - 1)) &&
      isLowSurrogate(password.charCodeAt(end))
    ) {
      end -= 1;
    }
    chunks.push(password.slice(offset, end));
    offset = end;
  }
  return chunks;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

export function parseShardedKeyringPrimary(value: string): number | undefined {
  if (!value.startsWith(KEYRING_SHARD_MARKER)) {
    return undefined;
  }
  const count = Number.parseInt(value.slice(KEYRING_SHARD_MARKER.length), 10);
  if (!Number.isFinite(count) || count < 2) {
    return undefined;
  }
  return count;
}

export function buildShardedKeyringPrimary(shardCount: number): string {
  return `${KEYRING_SHARD_MARKER}${shardCount}`;
}

function usesSharedAccessGroup(service: string): boolean {
  return service === KEYRING_SERVICE && sharedMacKeychainAccessGroup() !== undefined;
}

// Keep a confirmed miss (null) distinct from an inaccessible entry (undefined).
function readKeyringEntry(service: string, account: string): string | null | undefined {
  if (usesSharedAccessGroup(service)) {
    return getSharedMacKeychainPassword(service, account) ?? null;
  }
  try {
    return new Entry(service, account).getPassword() ?? null;
  } catch {
    return undefined;
  }
}

/** Only a confirmed miss can delegate. A local sign-out marker or denial must stay local. */
export function isInheritedKeyringSlot(service: string, account: string): boolean {
  return (
    inheritsProviderSlot(service, account) &&
    readKeyringEntry(privateService(service), account) === null
  );
}

function writeKeyringEntry(service: string, account: string, password: string): void {
  if (usesSharedAccessGroup(service)) {
    setSharedMacKeychainPassword(service, account, password);
    return;
  }
  new Entry(service, account).setPassword(password);
}

function deleteKeyringEntry(service: string, account: string): void {
  if (usesSharedAccessGroup(service)) {
    deleteSharedMacKeychainPassword(service, account);
    return;
  }
  new Entry(service, account).deletePassword();
}

function deleteShardRange(service: string, account: string, start: number, end: number): void {
  for (let index = start; index < end; index += 1) {
    try {
      deleteKeyringEntry(service, shardKeyringAccount(account, index));
    } catch {
      /* ignore when there are no entries */
    }
  }
}

/**
 * Reads a secret directly from the OS keyring without returning a stale cached entry, while
 * refreshing the in-process read cache with the authoritative result. Safe for transactional
 * read-modify-write callers holding an external lock (e.g. `withExtensionSecretLock`).
 */
export function getKeyringPassword(
  service: string,
  account: string,
  source: "managed" | "local" | "external" = "managed",
): string | undefined {
  const now = Date.now();
  const inherited = source !== "external" && inheritsProviderSlot(service, account);
  const originalService = service;
  if (source !== "external") service = privateService(service);
  const key = keyringCacheKey(service, account);
  let primary = readKeyringEntry(service, account);
  if (inherited && primary === null) {
    if (source === "local") {
      // A missing private value says nothing about the normal inherited read.
      invalidateKeyringPasswordCache(service, account);
      return undefined;
    }
    // Read the primary and every shard from the same service.
    service = originalService;
    primary = readKeyringEntry(service, account);
  } else if (inherited && primary === "") {
    primary = undefined;
  }
  if (primary === undefined || primary === null) {
    setCachedKeyringEntry(key, undefined, now);
    return undefined;
  }

  const shardCount = parseShardedKeyringPrimary(primary);
  if (shardCount === undefined) {
    setCachedKeyringEntry(key, primary, now);
    return primary;
  }

  let joined = "";
  for (let index = 0; index < shardCount; index += 1) {
    const shard = readKeyringEntry(service, shardKeyringAccount(account, index));
    if (shard === undefined || shard === null) {
      // Do not cache an incomplete/corrupt sharded read.
      keyringReadCache.delete(key);
      return undefined;
    }
    joined += shard;
  }
  setCachedKeyringEntry(key, joined, now);
  return joined;
}

/**
 * Reads a secret through the bounded short-TTL in-process cache (including negative hits) for
 * hot non-transactional read paths. Transactional read-modify-write callers should use
 * {@link getKeyringPassword} directly under their lock.
 */
export function getCachedKeyringPassword(
  service: string,
  account: string,
  source: "managed" | "external" = "managed",
): string | undefined {
  const key = keyringCacheKey(source === "external" ? service : privateService(service), account);
  const cached = getCachedKeyringEntry(key, Date.now());
  if (cached !== undefined) {
    return cached.value;
  }
  return getKeyringPassword(service, account, source);
}

export function setKeyringPassword(service: string, account: string, password: string): void {
  const inherited = inheritsProviderSlot(service, account);
  service = privateService(service);
  const key = keyringCacheKey(service, account);
  // Always read the authoritative primary entry directly from the OS keyring on writes so a
  // stale in-process read cache can never skip shard cleanup or corrupt cross-process updates.
  const primary = readKeyringEntry(service, account);
  const prevShardCount = primary ? parseShardedKeyringPrimary(primary) : undefined;

  const chunks = splitKeyringPassword(password);
  try {
    if (chunks.length === 1) {
      writeKeyringEntry(service, account, chunks[0]!);
      if (prevShardCount !== undefined) {
        deleteShardRange(service, account, 0, prevShardCount);
      }
      setCachedKeyringEntry(key, password, Date.now());
      return;
    }

    // Hide the old marker before replacing shards. A missing preview primary would
    // reveal the shared credential during the write and after a partial failure.
    if (inherited && prevShardCount !== undefined) {
      writeKeyringEntry(service, account, "");
    } else if (prevShardCount !== undefined) {
      try {
        deleteKeyringEntry(service, account);
      } catch {
        /* ignore when there is no primary entry */
      }
    }

    // Write shards before the primary marker so a crash cannot leave primary pointing at a missing shard.
    for (let index = 0; index < chunks.length; index += 1) {
      writeKeyringEntry(service, shardKeyringAccount(account, index), chunks[index]!);
    }
    writeKeyringEntry(service, account, buildShardedKeyringPrimary(chunks.length));
    if (prevShardCount !== undefined && prevShardCount > chunks.length) {
      deleteShardRange(service, account, chunks.length, prevShardCount);
    }
    setCachedKeyringEntry(key, password, Date.now());
  } catch (error) {
    invalidateKeyringPasswordCache(service, account);
    throw error;
  }
}

export function deleteKeyringPassword(service: string, account: string): void {
  if (inheritsProviderSlot(service, account)) {
    // An empty local slot masks the inherited value across restarts.
    setKeyringPassword(service, account, "");
    invalidateKeyringPasswordCache(service, account);
    return;
  }
  service = privateService(service);
  const key = keyringCacheKey(service, account);
  try {
    const primary = readKeyringEntry(service, account);
    const shardCount = primary ? parseShardedKeyringPrimary(primary) : undefined;

    if (shardCount !== undefined) {
      deleteShardRange(service, account, 0, shardCount);
    }

    try {
      deleteKeyringEntry(service, account);
    } catch {
      /* ignore when there are no entries */
    }
    setCachedKeyringEntry(key, undefined, Date.now());
  } catch (error) {
    invalidateKeyringPasswordCache(service, account);
    throw error;
  }
}
