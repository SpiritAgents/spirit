import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const backend = vi.hoisted(() => ({
  entries: new Map<string, string>(),
  gets: 0,
  sets: 0,
  deletes: 0,
  failGetKey: undefined as string | undefined,
  failSetAccount: undefined as string | undefined,
}));

vi.mock("./macos-keychain.js", () => ({
  sharedMacKeychainAccessGroup: () => undefined,
  getSharedMacKeychainPassword: () => undefined,
  addSharedMacKeychainPassword: () => {},
  setSharedMacKeychainPassword: () => {},
  deleteSharedMacKeychainPassword: () => {},
}));

vi.mock("@napi-rs/keyring", () => ({
  Entry: class {
    readonly key: string;

    constructor(service: string, account: string) {
      this.key = `${service}\0${account}`;
    }

    getPassword() {
      backend.gets += 1;
      if (this.key === backend.failGetKey) throw new Error("simulated access failure");
      return backend.entries.get(this.key) ?? null;
    }

    setPassword(password: string) {
      backend.sets += 1;
      if (backend.failSetAccount && this.key.endsWith(`\0${backend.failSetAccount}`)) {
        throw new Error("simulated shard write failure");
      }
      backend.entries.set(this.key, password);
    }

    deletePassword() {
      backend.deletes += 1;
      backend.entries.delete(this.key);
    }
  },
}));

import {
  KEYRING_CACHE_TTL_MS,
  KEYRING_MAX_CHUNK_UTF16_BYTES,
  KEYRING_SHARD_MARKER,
  buildShardedKeyringPrimary,
  deleteKeyringPassword,
  getCachedKeyringPassword,
  getKeyringPassword,
  invalidateKeyringPasswordCache,
  isInheritedKeyringSlot,
  parseShardedKeyringPrimary,
  setKeyringPassword,
  splitKeyringPassword,
} from "./keyring-secret.js";

function utf16LeByteLength(value: string): number {
  return Buffer.byteLength(value, "utf16le");
}

beforeEach(() => {
  backend.entries.clear();
  backend.gets = 0;
  backend.sets = 0;
  backend.deletes = 0;
  backend.failGetKey = undefined;
  backend.failSetAccount = undefined;
  invalidateKeyringPasswordCache();
  vi.useRealTimers();
});

test("splitKeyringPassword shards large bearer tokens by UTF-16 bytes", () => {
  const token = `large-api-key-${"A".repeat(2182)}`;
  const chunks = splitKeyringPassword(token);
  assert.equal(chunks.length, 2);
  assert.equal(chunks.join(""), token);
  assert.ok(chunks.every((chunk) => utf16LeByteLength(chunk) <= KEYRING_MAX_CHUNK_UTF16_BYTES));
});

test("splitKeyringPassword never splits surrogate pairs across shards", () => {
  // Each 🎉 takes 2 code units (4 bytes); a 10-byte limit = 5 units,
  // so byte-wise splitting would cut the surrogate pair in half at the 5th unit.
  const password = `a${"🎉".repeat(6)}`;
  const chunks = splitKeyringPassword(password, 10);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), password);
  for (const chunk of chunks) {
    assert.equal((chunk as string & { isWellFormed(): boolean }).isWellFormed(), true);
    assert.ok(utf16LeByteLength(chunk) <= 10);
  }

  // Also test odd byte budget and multi-shard payload with surrogate pairs at every boundary.
  const oddBudgetPassword = `${"🎉".repeat(20)}x${"🚀".repeat(20)}`;
  const oddChunks = splitKeyringPassword(oddBudgetPassword, 11);
  assert.equal(oddChunks.join(""), oddBudgetPassword);
  for (const chunk of oddChunks) {
    assert.equal((chunk as string & { isWellFormed(): boolean }).isWellFormed(), true);
    assert.ok(utf16LeByteLength(chunk) <= 11);
  }

  assert.deepEqual(splitKeyringPassword(""), [""]);
});

test("sharded keyring marker round-trips shard count", () => {
  const primary = buildShardedKeyringPrimary(3);
  assert.equal(primary, `${KEYRING_SHARD_MARKER}3`);
  assert.equal(parseShardedKeyringPrimary(primary), 3);
  assert.equal(parseShardedKeyringPrimary("plain-secret"), undefined);
});

test("getCachedKeyringPassword absorbs repeated reads, caches negative hits, expires by TTL, and supports explicit invalidation while getKeyringPassword stays authoritative", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

  // Negative hit is cached across repeated getCachedKeyringPassword reads.
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), undefined);
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), undefined);
  assert.equal(backend.gets, 1);

  // External write becomes visible to cached reads after TTL expiration.
  backend.entries.set("Spirit\0missing-acct", "external-secret");
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), undefined);
  vi.advanceTimersByTime(KEYRING_CACHE_TTL_MS + 1);
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), "external-secret");
  assert.equal(backend.gets, 2);

  // Subsequent cached reads hit the positive cache.
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), "external-secret");
  assert.equal(backend.gets, 2);

  // Direct getKeyringPassword always bypasses stale cache for transactional callers and refreshes cache.
  backend.entries.set("Spirit\0missing-acct", "peer-updated-secret");
  assert.equal(getKeyringPassword("Spirit", "missing-acct"), "peer-updated-secret");
  assert.equal(backend.gets, 3);
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), "peer-updated-secret");
  assert.equal(backend.gets, 3);

  // Explicit invalidation forces a fresh backend read immediately on cached reads.
  backend.entries.set("Spirit\0missing-acct", "rotated-secret");
  invalidateKeyringPasswordCache("Spirit", "missing-acct");
  assert.equal(getCachedKeyringPassword("Spirit", "missing-acct"), "rotated-secret");
  assert.equal(backend.gets, 4);
});

test("setKeyringPassword reads authoritative primary state on writes and cleans up excess shards", () => {
  // Prime cache with single-shard value.
  setKeyringPassword("Spirit", "acct", "v1");
  backend.gets = 0;
  backend.sets = 0;
  backend.deletes = 0;

  // Single-shard overwrite still reads the authoritative primary entry and skips unneeded deletes.
  setKeyringPassword("Spirit", "acct", "v2");
  assert.equal(backend.gets, 1);
  assert.equal(backend.deletes, 0);
  assert.equal(backend.sets, 1);
  assert.equal(getCachedKeyringPassword("Spirit", "acct"), "v2");
  assert.equal(backend.gets, 1);

  // If another process upgrades the entry to sharded while our cache still holds single-shard "v2",
  // writing a new single-shard value must observe the authoritative sharded primary and clean up its shards.
  backend.entries.set("Spirit\0acct", buildShardedKeyringPrimary(2));
  backend.entries.set("Spirit\0acct::shard::0", "ext-0");
  backend.entries.set("Spirit\0acct::shard::1", "ext-1");
  setKeyringPassword("Spirit", "acct", "v3");
  assert.equal(backend.entries.has("Spirit\0acct::shard::0"), false);
  assert.equal(backend.entries.has("Spirit\0acct::shard::1"), false);
  assert.equal(getCachedKeyringPassword("Spirit", "acct"), "v3");

  // Upgrade to 3-shard secret, then shrink to 2-shard secret: excess shard 2 is deleted.
  const threeShard = "A".repeat(3_200);
  setKeyringPassword("Spirit", "acct", threeShard);
  assert.equal(backend.entries.has("Spirit\0acct::shard::2"), true);
  assert.equal(getCachedKeyringPassword("Spirit", "acct"), threeShard);

  const twoShard = "B".repeat(2_000);
  setKeyringPassword("Spirit", "acct", twoShard);
  assert.equal(backend.entries.has("Spirit\0acct::shard::2"), false);
  assert.equal(getCachedKeyringPassword("Spirit", "acct"), twoShard);

  // Downgrade to single-shard secret: all old shards are removed.
  setKeyringPassword("Spirit", "acct", "short");
  assert.equal(backend.entries.has("Spirit\0acct::shard::0"), false);
  assert.equal(backend.entries.has("Spirit\0acct::shard::1"), false);
  assert.equal(getCachedKeyringPassword("Spirit", "acct"), "short");

  // Deleting caches a negative hit for cached reads.
  deleteKeyringPassword("Spirit", "acct");
  backend.gets = 0;
  assert.equal(getCachedKeyringPassword("Spirit", "acct"), undefined);
  assert.equal(backend.gets, 0);
});

test("sharded-to-sharded update fails closed if a shard write throws mid-update", () => {
  const original = "A".repeat(3_200);
  const replacement = "B".repeat(3_200);
  setKeyringPassword("Spirit", "oauth", original);
  assert.equal(getKeyringPassword("Spirit", "oauth"), original);

  backend.failSetAccount = "oauth::shard::1";
  assert.throws(
    () => setKeyringPassword("Spirit", "oauth", replacement),
    /simulated shard write failure/,
  );

  // Must fail closed (undefined) instead of returning a stitched hybrid of new shard 0 + old shards 1..2.
  assert.equal(getKeyringPassword("Spirit", "oauth"), undefined);
});

test("a preview can shadow inherited provider credentials without mutating shared or sibling secrets", () => {
  const service = "Spirit";
  const slot = "provider::primary::token";
  const original = "a".repeat(KEYRING_MAX_CHUNK_UTF16_BYTES);
  setKeyringPassword(service, slot, original);
  setKeyringPassword(service, "provider::other::token", "other");
  setKeyringPassword(service, "extension::sample::token", "extension");
  try {
    vi.stubEnv("SPIRIT_PREVIEW_ID", "first");
    vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", JSON.stringify(["primary"]));
    assert.equal(isInheritedKeyringSlot(service, slot), true);
    assert.equal(getCachedKeyringPassword(service, slot), original);
    assert.equal(getCachedKeyringPassword(service, "provider::other::token"), undefined);
    assert.equal(getCachedKeyringPassword(service, "extension::sample::token"), undefined);
    setKeyringPassword(service, "extension::sample::token", "private");
    setKeyringPassword(service, slot, "replacement");
    assert.equal(isInheritedKeyringSlot(service, slot), false);
    assert.equal(getKeyringPassword(service, slot), "replacement");
    vi.stubEnv("SPIRIT_PREVIEW_ID", "second");
    assert.equal(getCachedKeyringPassword(service, slot), original);
    deleteKeyringPassword(service, slot);
    assert.equal(isInheritedKeyringSlot(service, slot), false);
    invalidateKeyringPasswordCache();
    assert.equal(getKeyringPassword(service, slot), undefined);
    vi.stubEnv("SPIRIT_PREVIEW_ID", "first");
    assert.equal(getKeyringPassword(service, slot), "replacement");
  } finally {
    vi.unstubAllEnvs();
  }
  assert.equal(getKeyringPassword(service, slot), original);
  assert.equal(getKeyringPassword(service, "extension::sample::token"), "extension");
});

test("preview inheritance matches complete provider IDs and rejects malformed lists", () => {
  const ids = ["a,b", "a", "b", "main", "main::other", "x::y"];
  for (const id of ids) setKeyringPassword("Spirit", `provider::${id}::key`, id);
  try {
    vi.stubEnv("SPIRIT_PREVIEW_ID", "test");
    const allowed = ["a,b", "main", "x::y"];
    vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", JSON.stringify(allowed));
    for (const id of ids) {
      const value = getKeyringPassword("Spirit", `provider::${id}::key`);
      assert.equal(value, allowed.includes(id) ? id : undefined);
    }
    for (const invalid of ["main", JSON.stringify("main")]) {
      vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", invalid);
      assert.equal(getKeyringPassword("Spirit", "provider::main::key"), undefined);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("private keyring read failures never reveal a shadowed or deleted credential", () => {
  const account = "provider::demo::key";
  setKeyringPassword("Spirit", account, "shared");
  try {
    vi.stubEnv("SPIRIT_PREVIEW_ID", "test");
    vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", JSON.stringify(["demo"]));
    setKeyringPassword("Spirit", account, "private");
    backend.failGetKey = `Spirit Preview test\0${account}`;
    assert.equal(isInheritedKeyringSlot("Spirit", account), false);
    assert.equal(getKeyringPassword("Spirit", account), undefined);
    backend.failGetKey = undefined;
    deleteKeyringPassword("Spirit", account);
    backend.failGetKey = `Spirit Preview test\0${account}`;
    assert.equal(getCachedKeyringPassword("Spirit", account), undefined);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("partial preview shard replacement keeps the shared credential masked", () => {
  const account = "provider::demo::key";
  setKeyringPassword("Spirit", account, "shared");
  try {
    vi.stubEnv("SPIRIT_PREVIEW_ID", "test");
    vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", JSON.stringify(["demo"]));
    setKeyringPassword("Spirit", account, "a".repeat(3_200));
    backend.failSetAccount = `${account}::shard::1`;
    assert.throws(() => setKeyringPassword("Spirit", account, "b".repeat(3_200)), /shard write/);
    assert.equal(getCachedKeyringPassword("Spirit", account), undefined);
    invalidateKeyringPasswordCache();
    assert.equal(getKeyringPassword("Spirit", account), undefined);
  } finally {
    vi.unstubAllEnvs();
  }
  assert.equal(getKeyringPassword("Spirit", account), "shared");
});
