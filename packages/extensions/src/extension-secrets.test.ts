import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";

import {
  createExecutionGate,
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import type { HostExtensionSecretsAccessor } from "./extensions.js";
import { createHostExtensionManager, installPreparedExtensionDirectory } from "./index.js";
import type { ExtensionStateStore } from "./storage.js";

const SECRETS_GLOBAL = "__spiritExtensionPrivateSecretsTest";

type SecretFixture = {
  spiritDataDir: string;
  preparedRoot: string;
  extensionId: string;
  secrets: Map<string, string>;
};

async function writePackage(
  packageDir: string,
  { secretSlots, version = "1.0.0" }: { secretSlots: string[]; version?: string },
) {
  return writePreparedExtension(packageDir, {
    name: "secret-demo",
    version,
    manifest: { requestedCapabilities: ["secret-storage"], secretSlots },
    mainCode: `export function activate(context) {
      globalThis.${SECRETS_GLOBAL} = context.secrets;
    }`,
  });
}

async function fixture(
  secretSlots: string[] = ["oauthToken", "privateKey"],
): Promise<SecretFixture> {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const packageDir = join(preparedRoot, "secret-demo");
  onTestFinished(() => {
    delete (globalThis as Record<string, unknown>)[SECRETS_GLOBAL];
  });
  await writePackage(packageDir, { secretSlots });
  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: packageDir },
  );
  return { spiritDataDir, preparedRoot, extensionId: installed.id, secrets: new Map() };
}

function stateStore(fixture: SecretFixture): ExtensionStateStore {
  const account = (id: string, key: string) => `${id}::${key}`;
  return {
    async loadSettings() {
      return {};
    },
    async saveSettings() {},
    async loadSecret(extensionId, key) {
      return fixture.secrets.get(account(extensionId, key));
    },
    async saveSecret(extensionId, key, value) {
      fixture.secrets.set(account(extensionId, key), value);
    },
    async deleteSecret(extensionId, key) {
      fixture.secrets.delete(account(extensionId, key));
    },
    async hasSecret(extensionId, key) {
      return fixture.secrets.has(account(extensionId, key));
    },
  };
}

function accessor(): HostExtensionSecretsAccessor {
  return (globalThis as Record<string, unknown>)[SECRETS_GLOBAL] as HostExtensionSecretsAccessor;
}

test("secret accessors are extension-private and preserve exact non-empty values", async () => {
  const current = await fixture();
  const manager = createHostExtensionManager({
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(current),
  });
  await manager.run({ id: current.extensionId, host: {} });

  const secrets = accessor();
  const value = "  first line\nsecond line\n";
  await secrets.set("privateKey", value);
  assert.equal(await secrets.get("privateKey"), value);
  assert.equal(await secrets.has("privateKey"), true);
  assert.equal(current.secrets.get(`${current.extensionId}::privateKey`), value);

  const updated = await secrets.update("privateKey", (currentValue) =>
    Promise.resolve(`${currentValue}rotated`),
  );
  assert.equal(updated, `${value}rotated`);
  assert.equal(await secrets.get("privateKey"), `${value}rotated`);
  assert.equal(
    await secrets.update("privateKey", (currentValue) => currentValue),
    `${value}rotated`,
  );

  await assert.rejects(() => secrets.set("privateKey", ""), /must not be empty/);
  await assert.rejects(() => secrets.update("privateKey", () => ""), /must not be empty/);
  await assert.rejects(() => secrets.get("unknown"), /does not declare the secret slot/);
  await assert.rejects(() => secrets.set("unknown", "value"), /does not declare the secret slot/);

  await secrets.update("privateKey", () => undefined);
  assert.equal(await secrets.get("privateKey"), undefined);
  assert.equal(await secrets.has("privateKey"), false);
});

test("an updater result is committed even if the extension is disabled while it runs", async () => {
  const current = await fixture();
  const context = {
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(current),
  };
  const manager = createHostExtensionManager(context);
  await manager.run({ id: current.extensionId, host: {} });
  const secrets = accessor();
  const { wait, entered, release } = createExecutionGate();
  const update = secrets.update("privateKey", async () => {
    await wait();
    return "rotated-secret";
  });
  await entered;
  await manager.setEnabled(current.extensionId, false);
  release();
  await assert.rejects(update, /abort/i);
  assert.equal(current.secrets.get(`${current.extensionId}::privateKey`), "rotated-secret");
});

test("updates delete only secret slots removed by the new manifest", async () => {
  const current = await fixture(["oauthToken", "privateKey", "retiredToken"]);
  const context = {
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(current),
  };
  const manager = createHostExtensionManager(context);
  await manager.run({ id: current.extensionId, host: {} });
  for (const key of ["oauthToken", "privateKey", "retiredToken"]) {
    await accessor().set(key, `${key}\n`);
  }

  const packageDir = join(current.preparedRoot, "secret-demo-v2");
  await writePackage(packageDir, {
    secretSlots: ["oauthToken", "privateKey"],
    version: "1.1.0",
  });
  await installPreparedExtensionDirectory(context, {
    preparedDirectoryPath: packageDir,
    replaceExisting: true,
  });

  assert.equal(current.secrets.get(`${current.extensionId}::oauthToken`), "oauthToken\n");
  assert.equal(current.secrets.get(`${current.extensionId}::privateKey`), "privateKey\n");
  assert.equal(current.secrets.has(`${current.extensionId}::retiredToken`), false);
});

test("failed update secret cleanup restores the installed extension and can be retried", async () => {
  const current = await fixture(["oauthToken", "retiredToken"]);
  const context = {
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(current),
  };
  const manager = createHostExtensionManager(context);
  await manager.run({ id: current.extensionId, host: {} });
  await accessor().set("oauthToken", "oauth");
  await accessor().set("retiredToken", "retired");

  const packageDir = join(current.preparedRoot, "secret-demo-v2");
  await writePackage(packageDir, {
    secretSlots: ["oauthToken"],
    version: "1.1.0",
  });
  const manifestPath = join(
    current.spiritDataDir,
    "extensions",
    "personal",
    "secret-demo",
    ".spirit",
    "extension.json",
  );
  const versionsSeenDuringDelete: string[] = [];
  const failingStore = stateStore(current);
  failingStore.deleteSecret = async () => {
    const dump = JSON.parse(await readFile(manifestPath, "utf8")) as { version: string };
    versionsSeenDuringDelete.push(dump.version);
    throw new Error("keyring unavailable");
  };

  await assert.rejects(
    () =>
      installPreparedExtensionDirectory(
        { ...context, stateStore: failingStore },
        { preparedDirectoryPath: packageDir, replaceExisting: true },
      ),
    /keyring unavailable/,
  );

  assert.deepEqual(versionsSeenDuringDelete, ["1.1.0"]);
  assert.equal(
    (await manager.list()).find((item) => item.id === current.extensionId)?.manifest.version,
    "1.0.0",
  );
  assert.equal(JSON.parse(await readFile(manifestPath, "utf8")).version, "1.0.0");
  assert.equal(current.secrets.get(`${current.extensionId}::retiredToken`), "retired");

  await installPreparedExtensionDirectory(context, {
    preparedDirectoryPath: packageDir,
    replaceExisting: true,
  });
  assert.equal(current.secrets.get(`${current.extensionId}::oauthToken`), "oauth");
  assert.equal(current.secrets.has(`${current.extensionId}::retiredToken`), false);
  assert.equal(JSON.parse(await readFile(manifestPath, "utf8")).version, "1.1.0");
});

test("uninstall deletes secrets while disable preserves them", async () => {
  const current = await fixture();
  const manager = createHostExtensionManager({
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(current),
  });
  await manager.run({ id: current.extensionId, host: {} });
  await accessor().set("oauthToken", "token");
  await manager.setEnabled(current.extensionId, false);
  assert.equal(current.secrets.has(`${current.extensionId}::oauthToken`), true);

  await manager.remove(current.extensionId);
  assert.equal(current.secrets.size, 0);
  assert.equal(
    (await manager.list()).some((item) => item.id === current.extensionId),
    false,
  );
});

test("failed secret deletion aborts uninstall and can be retried", async () => {
  const current = await fixture();
  const context = {
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(current),
  };
  const manager = createHostExtensionManager(context);
  await manager.run({ id: current.extensionId, host: {} });
  await accessor().set("oauthToken", "token");

  const failingStore = stateStore(current);
  failingStore.deleteSecret = async () => {
    throw new Error("keyring unavailable");
  };
  const failingManager = createHostExtensionManager({
    ...context,
    stateStore: failingStore,
  });
  await assert.rejects(() => failingManager.remove(current.extensionId), /keyring unavailable/);
  assert.equal(
    (await manager.list()).some((item) => item.id === current.extensionId),
    true,
  );
  assert.equal(current.secrets.get(`${current.extensionId}::oauthToken`), "token");

  await manager.remove(current.extensionId);
  assert.equal(current.secrets.size, 0);
});
