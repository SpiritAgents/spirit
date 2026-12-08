import assert from "node:assert/strict";
import { test } from "vitest";

import {
  KEYRING_MAX_CHUNK_UTF16_BYTES,
  KEYRING_MAX_UTF16_BYTES,
  KEYRING_SHARD_MARKER,
  buildShardedKeyringPrimary,
  parseShardedKeyringPrimary,
  splitKeyringPassword,
} from "../../../../packages/sessions/dist/host/keyring-secret.js";

function utf16LeByteLength(value) {
  return Buffer.byteLength(value, "utf16le");
}

test("splitKeyringPassword shards Bedrock-scale bearer tokens by UTF-16 bytes", () => {
  const token = `bedrock-api-key-${"A".repeat(2180)}`;
  assert.equal(token.length, 2196);
  assert.ok(utf16LeByteLength(token) > KEYRING_MAX_UTF16_BYTES);
  const chunks = splitKeyringPassword(token);
  assert.equal(chunks.length, 2);
  assert.equal(chunks.join(""), token);
  assert.ok(chunks.every((chunk) => utf16LeByteLength(chunk) <= KEYRING_MAX_CHUNK_UTF16_BYTES));
  assert.ok(chunks.every((chunk) => utf16LeByteLength(chunk) <= KEYRING_MAX_UTF16_BYTES));
});

test("splitKeyringPassword never splits surrogate pairs across shards", () => {
  // Each 🎉 takes 2 code units (4 bytes); a 10-byte limit = 5 units,
  // so byte-wise splitting would cut the surrogate pair in half at the 5th unit
  const password = `a${"🎉".repeat(6)}`;
  const chunks = splitKeyringPassword(password, 10);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), password);
  for (const chunk of chunks) {
    assert.equal(chunk.isWellFormed(), true);
    assert.ok(utf16LeByteLength(chunk) <= 10);
  }
});

test("sharded keyring marker round-trips shard count", () => {
  const primary = buildShardedKeyringPrimary(3);
  assert.equal(primary, `${KEYRING_SHARD_MARKER}3`);
  assert.equal(parseShardedKeyringPrimary(primary), 3);
  assert.equal(parseShardedKeyringPrimary("plain-secret"), undefined);
});
