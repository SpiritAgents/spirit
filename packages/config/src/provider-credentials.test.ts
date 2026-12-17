import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { beforeEach, test, vi } from "vitest";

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
      return entries.get(this.key);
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
