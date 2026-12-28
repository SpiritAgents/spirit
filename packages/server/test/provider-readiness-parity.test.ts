import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it, onTestFinished } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { KeyringStore } from "@spiritagent/config/credentials";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
} from "@spiritagent/config/provider-credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";
import {
  ProviderHostRegistry,
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";

import { DaemonProviderRuntime } from "../src/provider-runtime.js";
import { resolveProviderSessionBinding } from "../src/runtime-factory/provider-binding.js";

function createMemoryKeyringStore(): KeyringStore {
  const map = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;
  return {
    getPassword: (service, account) => map.get(key(service, account)),
    setPassword(service, account, password) {
      map.set(key(service, account), password);
    },
    deletePassword(service, account) {
      map.delete(key(service, account));
    },
  };
}

async function installReadinessProviderExtension(srcDir: string): Promise<string> {
  const extDir = path.join(srcDir, "readiness-ext");
  await mkdir(path.join(extDir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(extDir, "package.json"),
    JSON.stringify({ name: "readiness-ext", version: "1.0.0", main: "index.mjs" }),
  );
  await writeFile(
    path.join(extDir, "icon.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`,
  );
  await writeFile(
    path.join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: "readiness-ext",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: "Readiness Test Extension",
            description: "Synthetic provider for readiness parity tests.",
            keyword: "provider",
          },
          provider: {
            requiredName: "Required Auth Provider",
            optionalName: "Optional Auth Provider",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [true, false].map((required) => ({
            id: required ? "required-auth" : "optional-auth",
            displayName: { message: required ? "provider.requiredName" : "provider.optionalName" },
            icon: { type: "file", path: "icon.svg" },
            capabilities: ["chat"],
            models: { catalog: false, manual: true },
            credentialSlots: [{ key: "apiKey", required }],
            connectForm: { fields: [] },
          })),
        },
      },
    }),
  );
  await writeFile(
    path.join(extDir, "index.mjs"),
    `export function activate() { throw new Error("readiness inspection must not activate"); }\n`,
  );
  return extDir;
}

async function setupReadinessProvider() {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-srv-readiness-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const spiritDataDir = path.join(root, "d");
  const extDir = await installReadinessProviderExtension(root);
  const extensionManager = createHostExtensionManager({ spiritDataDir });
  await extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });

  const store = createMemoryKeyringStore();
  const registry = new ProviderHostRegistry({
    spiritDataDir,
    extensionManager,
    keyringStore: store,
    env: {},
  });

  const required = {
    extensionId: "built-in/readiness-ext",
    provider: "required-auth",
    config: {},
    manualModels: [{ name: "m1" }],
  };
  const config: ExtensionSpiritConfigFile = {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: [
      { ...required, id: "opt-local", provider: "optional-auth" },
      {
        ...required,
        id: "req-disabled",
        enabled: false,
        credentials: { apiKey: { value: "valid-key" } },
      },
      { ...required, id: "req-keyring" },
    ],
  };

  const providerRuntime = {
    registry,
    readConfig: async () => ({ kind: "extension" as const, config }),
    assets: { allowRequestAsset: () => ({ id: "a", release: () => {} }) },
  } as unknown as DaemonProviderRuntime;

  const bind = (providerId: string, name = "m1") =>
    resolveProviderSessionBinding({
      sessionId: "sess-readiness",
      providerRuntime,
      modelRef: { providerId, name },
      requireConfiguredModel: true,
      getLatestInputTokens: () => undefined,
    });

  return { bind, config, store };
}

it("rebinds when only the selected model's protocol changes", async () => {
  const { bind, config } = await setupReadinessProvider();
  const withProtocols = (selected: string, other: string) => [
    { name: "m1", protocol: selected },
    { name: "m2", protocol: other },
  ];
  config.providers[0]!.manualModels = withProtocols("first", "first");
  const session = await bind("opt-local");
  const updated = structuredClone(config);
  updated.providers[0]!.manualModels = withProtocols("first", "second");
  assert.equal(await session.needsRebind(updated), false);
  const changed = structuredClone(updated);
  changed.providers[0]!.manualModels = withProtocols("second", "second");
  assert.equal(await session.needsRebind(changed), true);
});

it("binds only enabled models with all required credentials and rechecks keyring changes", async () => {
  const { bind, store } = await setupReadinessProvider();
  assert.equal((await bind("opt-local")).extensionBinding?.instanceId, "opt-local");
  await assert.rejects(bind("opt-local", "missing-model"), ProviderModelNotFoundError);
  await assert.rejects(bind("req-disabled"), ProviderInstanceUnavailableError);

  const account = providerUnifiedSlotAccount("req-keyring", "apiKey");
  await assert.rejects(bind("req-keyring"), /credentials are not configured/);
  store.setPassword(PROVIDER_KEYRING_SERVICE, account, "live-secret");
  assert.equal((await bind("req-keyring")).extensionBinding?.instanceId, "req-keyring");
  store.deletePassword(PROVIDER_KEYRING_SERVICE, account);
  await assert.rejects(bind("req-keyring"), /credentials are not configured/);
});
