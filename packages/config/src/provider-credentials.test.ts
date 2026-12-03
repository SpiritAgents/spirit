import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "vitest";

import type { KeyringStore } from "./credentials/keyring-store.js";
import {
  buildShardedKeyringPrimary,
  parseShardedKeyringPrimary,
  shardKeyringAccount,
  splitKeyringPassword,
} from "./keyring-secret.js";
import {
  deleteAllProviderInstanceCredentialsLocked,
  migrateProviderKeyringAccount,
  PROVIDER_KEYRING_SERVICE,
  providerCredentialLockPath,
  providerUnifiedSlotAccount,
  resolveProviderCredentialSlot,
  setProviderCredentialSlotLocked,
  updateProviderCredentialSlotLocked,
  withProviderCredentialLock,
} from "./provider-credentials.js";

/** In-memory KeyringStore that replicates `keyring-secret.ts` sharding semantics for tests. */
function createShardedMemoryKeyringStore(options?: { failSetOnAccount?: string }): {
  store: KeyringStore;
  raw: Map<string, string>;
} {
  const raw = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;

  const deleteEntry = (service: string, account: string) => {
    const primary = raw.get(key(service, account));
    const shardCount = primary ? parseShardedKeyringPrimary(primary) : undefined;
    if (shardCount !== undefined) {
      for (let i = 0; i < shardCount; i += 1) {
        raw.delete(key(service, shardKeyringAccount(account, i)));
      }
    }
    raw.delete(key(service, account));
  };

  const store: KeyringStore = {
    getPassword(service, account) {
      const primary = raw.get(key(service, account));
      if (primary === undefined) return undefined;
      const shardCount = parseShardedKeyringPrimary(primary);
      if (shardCount === undefined) return primary;
      let joined = "";
      for (let i = 0; i < shardCount; i += 1) {
        const chunk = raw.get(key(service, shardKeyringAccount(account, i)));
        if (chunk === undefined) return undefined;
        joined += chunk;
      }
      return joined;
    },
    setPassword(service, account, password) {
      if (options?.failSetOnAccount === account) {
        throw new Error(`Simulated keyring failure on ${account}`);
      }
      deleteEntry(service, account);
      const chunks = splitKeyringPassword(password);
      if (chunks.length === 1) {
        raw.set(key(service, account), chunks[0]!);
        return;
      }
      for (let i = 0; i < chunks.length; i += 1) {
        raw.set(key(service, shardKeyringAccount(account, i)), chunks[i]!);
      }
      raw.set(key(service, account), buildShardedKeyringPrimary(chunks.length));
    },
    deletePassword(service, account) {
      deleteEntry(service, account);
    },
  };

  return { store, raw };
}

test("providerUnifiedSlotAccount uses uniform provider::{instanceId}::{slot} format including apiKey", () => {
  assert.equal(providerUnifiedSlotAccount("demo-1", "apiKey"), "provider::demo-1::apiKey");
  assert.equal(providerUnifiedSlotAccount("demo-1", "oauth"), "provider::demo-1::oauth");
});

test("resolveProviderCredentialSlot follows value -> env -> external keyring -> internal keyring order", () => {
  const { store } = createShardedMemoryKeyringStore();
  store.setPassword("ExternalSvc", "ext-account", "from-external");
  store.setPassword(PROVIDER_KEYRING_SERVICE, "provider::demo::apiKey", "from-internal");

  const env = { DEMO_TOKEN: "from-env" };

  // 1. value wins
  assert.equal(
    resolveProviderCredentialSlot(
      "demo",
      "apiKey",
      {
        value: "from-value",
        env: "DEMO_TOKEN",
        keyring: { service: "ExternalSvc", account: "ext-account" },
      },
      { env, store },
    ),
    "from-value",
  );

  // 2. blank value falls through to env
  assert.equal(
    resolveProviderCredentialSlot(
      "demo",
      "apiKey",
      {
        value: "   ",
        env: "DEMO_TOKEN",
        keyring: { service: "ExternalSvc", account: "ext-account" },
      },
      { env, store },
    ),
    "from-env",
  );

  // 3. missing env falls through to external keyring
  assert.equal(
    resolveProviderCredentialSlot(
      "demo",
      "apiKey",
      {
        env: "MISSING_ENV",
        keyring: { service: "ExternalSvc", account: "ext-account" },
      },
      { env, store },
    ),
    "from-external",
  );

  // 4. missing external keyring falls through to internal keyring
  assert.equal(
    resolveProviderCredentialSlot(
      "demo",
      "apiKey",
      {
        env: "MISSING_ENV",
        keyring: { service: "ExternalSvc", account: "missing" },
      },
      { env, store },
    ),
    "from-internal",
  );

  // 5. no channel checks internal keyring directly
  assert.equal(
    resolveProviderCredentialSlot("demo", "apiKey", undefined, { env, store }),
    "from-internal",
  );
});

test("deleteAllProviderInstanceCredentialsLocked removes all slots including sharded payloads", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-del-"));
  try {
    const { store, raw } = createShardedMemoryKeyringStore();
    const largeSecret = "x".repeat(4_000); // > 2500 UTF-16 bytes => sharded
    await setProviderCredentialSlotLocked(dir, "demo", "apiKey", "short-key", { store });
    await setProviderCredentialSlotLocked(dir, "demo", "oauth", largeSecret, { store });

    assert.equal(resolveProviderCredentialSlot("demo", "oauth", undefined, { store }), largeSecret);
    assert.ok(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::demo::oauth::shard::0`));

    await deleteAllProviderInstanceCredentialsLocked(dir, "demo", ["apiKey", "oauth"], { store });
    assert.equal(raw.size, 0);

    // updateProviderCredentialSlotLocked sets and deletes atomically
    await updateProviderCredentialSlotLocked(dir, "demo", "apiKey", () => "v1", { store });
    assert.equal(resolveProviderCredentialSlot("demo", "apiKey", undefined, { store }), "v1");
    await updateProviderCredentialSlotLocked(dir, "demo", "apiKey", () => undefined, { store });
    assert.equal(resolveProviderCredentialSlot("demo", "apiKey", undefined, { store }), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("migrateProviderKeyringAccount copies sharded payloads and deletes old account only after new write succeeds", () => {
  const largePayload = "token-segment-".repeat(400);

  // Success path: copies all shards to new account and deletes old shards + primary
  const { store, raw } = createShardedMemoryKeyringStore();
  store.setPassword(PROVIDER_KEYRING_SERVICE, "provider::demo", largePayload);
  assert.ok(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::demo::shard::0`));

  const migrated = migrateProviderKeyringAccount("provider::demo", "provider::demo::apiKey", {
    store,
  });
  assert.equal(migrated, true);
  assert.equal(store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::demo::apiKey"), largePayload);
  assert.equal(store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::demo"), undefined);
  assert.equal(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::demo::shard::0`), false);

  // Failure path: if writing newAccount fails, oldAccount remains untouched
  const failing = createShardedMemoryKeyringStore({ failSetOnAccount: "provider::demo::apiKey" });
  failing.store.setPassword(PROVIDER_KEYRING_SERVICE, "provider::demo", largePayload);
  assert.throws(() =>
    migrateProviderKeyringAccount("provider::demo", "provider::demo::apiKey", {
      store: failing.store,
    }),
  );
  assert.equal(failing.store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::demo"), largePayload);
});

test("withProviderCredentialLock recovers stale lock left by a dead PID", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-stale-"));
  try {
    const lockPath = providerCredentialLockPath(dir, "demo", "oauth");
    await withProviderCredentialLock(dir, "demo", "oauth", async () => {});
    // Write a lock owned by a non-existent PID
    await writeFile(
      lockPath,
      JSON.stringify({ pid: 999_999_991, createdAt: Date.now(), token: "dead-token" }),
      "utf8",
    );

    let entered = false;
    await withProviderCredentialLock(dir, "demo", "oauth", async () => {
      entered = true;
    });
    assert.equal(entered, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("updateProviderCredentialSlotLocked serializes 2 real child processes racing read-modify-write", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-race-"));
  try {
    const storeFile = path.join(dir, "shared-keyring.json");
    await writeFile(storeFile, JSON.stringify({}), "utf8");

    const distModuleUrl = pathToFileURL(
      path.resolve(import.meta.dirname, "..", "dist", "provider-credentials.js"),
    ).href;
    const workerScript = path.join(dir, "worker.mjs");
    await writeFile(
      workerScript,
      `
import { readFileSync, writeFileSync } from "node:fs";
import { updateProviderCredentialSlotLocked } from ${JSON.stringify(distModuleUrl)};

const [dataDir, storePath, workerId, iterationsStr] = process.argv.slice(2);
const iterations = Number(iterationsStr);

const fileStore = {
  getPassword(service, account) {
    const db = JSON.parse(readFileSync(storePath, "utf8"));
    return db[service + "\\0" + account];
  },
  setPassword(service, account, password) {
    const db = JSON.parse(readFileSync(storePath, "utf8"));
    db[service + "\\0" + account] = password;
    writeFileSync(storePath, JSON.stringify(db), "utf8");
  },
  deletePassword(service, account) {
    const db = JSON.parse(readFileSync(storePath, "utf8"));
    delete db[service + "\\0" + account];
    writeFileSync(storePath, JSON.stringify(db), "utf8");
  },
};

for (let i = 0; i < iterations; i += 1) {
  await updateProviderCredentialSlotLocked(
    dataDir,
    "shared-instance",
    "oauth",
    async (current) => {
      const parsed = current ? JSON.parse(current) : { count: 0, log: [] };
      await new Promise((resolve) => setTimeout(resolve, 4));
      parsed.count += 1;
      parsed.log.push(workerId + ":" + i);
      return JSON.stringify(parsed);
    },
    { store: fileStore, pollIntervalMs: 5 },
  );
}
`,
      "utf8",
    );

    const runWorker = (workerId: string, iterations: number) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [workerScript, dir, storeFile, workerId, String(iterations)],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        let stderr = "";
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`Worker ${workerId} exited with ${code}: ${stderr}`));
        });
      });

    await Promise.all([runWorker("proc-a", 12), runWorker("proc-b", 12)]);

    const db = JSON.parse(await readFile(storeFile, "utf8")) as Record<string, string>;
    const rawValue = db[`${PROVIDER_KEYRING_SERVICE}\0provider::shared-instance::oauth`];
    assert.ok(rawValue);
    const finalState = JSON.parse(rawValue) as { count: number; log: string[] };
    assert.equal(finalState.count, 24);
    assert.equal(finalState.log.length, 24);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
