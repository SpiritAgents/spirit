import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { beforeEach, test, vi } from "vitest";

import { invalidateKeyringPasswordCache } from "./keyring-secret.js";
import type { ProviderCredentialChannel } from "./provider-config.js";
import {
  deleteAllProviderInstanceCredentialsLocked,
  PROVIDER_KEYRING_SERVICE,
  resolveProviderCredentialSlot,
  setProviderCredentialSlotLocked,
  updateProviderCredentialSlotLocked,
} from "./provider-credentials.js";

const entries = vi.hoisted(() => new Map<string, string>());
vi.mock("./macos-keychain.js", () => ({ sharedMacKeychainAccessGroup: () => undefined }));
vi.mock("@napi-rs/keyring", () => ({
  Entry: class {
    readonly key: string;

    constructor(service: string, account: string) {
      this.key = service + "\0" + account;
    }

    getPassword() {
      return entries.get(this.key) ?? null;
    }

    setPassword(password: string) {
      entries.set(this.key, password);
    }

    deletePassword() {
      entries.delete(this.key);
    }
  },
}));

beforeEach(() => {
  entries.clear();
  invalidateKeyringPasswordCache();
});

test("blank or missing credential sources fall through in priority order", () => {
  entries.set("ExternalSvc\0ext-account", "from-external");
  entries.set(PROVIDER_KEYRING_SERVICE + "\0provider::demo::apiKey", "from-internal");
  const keyring = { service: "ExternalSvc", account: "ext-account" };
  const resolve = (channel?: ProviderCredentialChannel) =>
    resolveProviderCredentialSlot("demo", "apiKey", channel, { env: { DEMO_TOKEN: "from-env" } });

  assert.equal(resolve({ value: "from-value", env: "DEMO_TOKEN", keyring }), "from-value");
  assert.equal(resolve({ value: "   ", env: "DEMO_TOKEN", keyring }), "from-env");
  assert.equal(resolve({ env: "MISSING_ENV", keyring }), "from-external");
  assert.equal(resolve({ keyring: { ...keyring, account: "missing" } }), "from-internal");
  assert.equal(resolve(), "from-internal");
});

test("explicit keyring references keep their configured service even when a preview shadows it", () => {
  const service = PROVIDER_KEYRING_SERVICE;
  const account = "provider::demo::apiKey";
  entries.set(service + "\0external", "shared");
  entries.set(service + "\0" + account, "original");
  entries.set(service + " Preview test\0" + account, "private");
  try {
    vi.stubEnv("SPIRIT_PREVIEW_ID", "test");
    vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", JSON.stringify(["demo"]));
    const resolve = (source?: string) =>
      resolveProviderCredentialSlot(
        "demo",
        "apiKey",
        source ? { keyring: { service, account: source } } : undefined,
      );
    assert.equal(resolve(), "private");
    assert.equal(resolve("external"), "shared");
    assert.equal(resolve(account), "original");
    assert.equal(resolve(), "private");
  } finally {
    vi.unstubAllEnvs();
  }
});

test("deleting provider credentials removes all shards and leaves other instances intact", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-del-"));
  try {
    const largeSecret = "x".repeat(4_000);
    await setProviderCredentialSlotLocked(dir, "demo", "apiKey", "short-key");
    await setProviderCredentialSlotLocked(dir, "demo", "oauth", largeSecret);
    await updateProviderCredentialSlotLocked(dir, "other", "apiKey", () => "other-key");
    assert.equal(resolveProviderCredentialSlot("demo", "oauth"), largeSecret);

    await deleteAllProviderInstanceCredentialsLocked(dir, "demo", ["apiKey", "oauth"]);
    assert.equal(resolveProviderCredentialSlot("other", "apiKey"), "other-key");
    assert.equal(entries.size, 1);

    await updateProviderCredentialSlotLocked(dir, "other", "apiKey", () => undefined);
    assert.equal(entries.size, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("credential updates serialize read-modify-write across processes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-race-"));
  try {
    const storeFile = path.join(dir, "shared-keyring");
    await writeFile(storeFile, "0");
    const moduleUrl = pathToFileURL(
      path.resolve(import.meta.dirname, "..", "dist", "provider-credentials.js"),
    ).href;
    const worker = `
      import { readFileSync, writeFileSync } from "node:fs";
      import { updateProviderCredentialSlotLocked } from ${JSON.stringify(moduleUrl)};

      const [dir, file] = process.argv.slice(1);
      const store = {
        getPassword: () => readFileSync(file, "utf8"),
        setPassword: (_service, _account, value) => writeFileSync(file, value),
      };

      for (let i = 0; i < 12; i++) {
        await updateProviderCredentialSlotLocked(dir, "demo", "oauth", async (current) => {
          await new Promise((resolve) => setTimeout(resolve, 4));
          return String(Number(current) + 1);
        }, { store, pollIntervalMs: 5 });
      }
    `;
    const runWorker = () =>
      promisify(execFile)(process.execPath, [
        "--input-type=module",
        "--eval",
        worker,
        dir,
        storeFile,
      ]);
    await Promise.all([runWorker(), runWorker()]);
    assert.equal(await readFile(storeFile, "utf8"), "24");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("custom keyring store overrides remain isolated from the default keyring cache", () => {
  entries.set(`${PROVIDER_KEYRING_SERVICE}\0provider::iso::apiKey`, "default-secret");
  assert.equal(resolveProviderCredentialSlot("iso", "apiKey"), "default-secret");

  const customMapA = new Map<string, string>([
    [`${PROVIDER_KEYRING_SERVICE}\0provider::iso::apiKey`, "custom-a"],
  ]);
  const customMapB = new Map<string, string>([
    [`${PROVIDER_KEYRING_SERVICE}\0provider::iso::apiKey`, "custom-b"],
  ]);
  const makeStore = (map: Map<string, string>) => ({
    getPassword: (service: string, account: string) => map.get(`${service}\0${account}`),
    setPassword: (service: string, account: string, value: string) => {
      map.set(`${service}\0${account}`, value);
    },
    deletePassword: (service: string, account: string) => {
      map.delete(`${service}\0${account}`);
    },
  });

  assert.equal(
    resolveProviderCredentialSlot("iso", "apiKey", undefined, { store: makeStore(customMapA) }),
    "custom-a",
  );
  assert.equal(
    resolveProviderCredentialSlot("iso", "apiKey", undefined, { store: makeStore(customMapB) }),
    "custom-b",
  );
  // Default store cache was not polluted by custom stores.
  assert.equal(resolveProviderCredentialSlot("iso", "apiKey"), "default-secret");
});

test("updateProviderCredentialSlotLocked bypasses stale cached reads under the lock", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-cache-"));
  try {
    const key = `${PROVIDER_KEYRING_SERVICE}\0provider::demo::oauth`;
    entries.set(key, "v1");
    assert.equal(resolveProviderCredentialSlot("demo", "oauth"), "v1");

    // Simulate another process updating the OS keyring while v1 is still cached in this process.
    entries.set(key, "v2-from-peer");

    const updated = await updateProviderCredentialSlotLocked(dir, "demo", "oauth", (current) => {
      assert.equal(current, "v2-from-peer");
      return `${current}+local`;
    });
    assert.equal(updated, "v2-from-peer+local");
    assert.equal(resolveProviderCredentialSlot("demo", "oauth"), "v2-from-peer+local");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("preview rotation uses only private credentials while ordinary reads and clears see inherited slots", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-prov-cred-preview-"));
  const shared = `${PROVIDER_KEYRING_SERVICE}\0provider::demo::oauth`;
  entries.set(shared, "shared");
  const resolve = () => resolveProviderCredentialSlot("demo", "oauth");
  const rotate = (update: (current: string | undefined) => string | undefined) =>
    updateProviderCredentialSlotLocked(dir, "demo", "oauth", update, { localOnly: true });
  try {
    vi.stubEnv("SPIRIT_PREVIEW_ID", "test");
    vi.stubEnv("SPIRIT_PREVIEW_PROVIDERS", JSON.stringify(["demo"]));
    assert.equal(resolve(), "shared");
    assert.equal(await rotate((current) => current), undefined);
    assert.equal(resolve(), "shared");
    await updateProviderCredentialSlotLocked(dir, "demo", "oauth", (current) => {
      assert.equal(current, "shared");
      return undefined;
    });
    assert.equal(resolve(), undefined);
    await rotate(() => "private");
    await rotate((current) => `${current}-rotated`);
    assert.equal(resolve(), "private-rotated");
    assert.equal(entries.get(shared), "shared");
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
