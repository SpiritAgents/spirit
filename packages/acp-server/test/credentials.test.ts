import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { afterEach, test } from "vitest";

import {
  loadSpiritConfig,
  setKeyringStoreForTests,
  type KeyringStore,
} from "@spiritagent/config/credentials";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
} from "@spiritagent/config/provider-credentials";
import { connectProviderInstance, readExtensionSpiritConfig } from "@spiritagent/provider-host";

import { createEmbeddedAcpProviderHost } from "../src/provider-host.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  setKeyringStoreForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function writeSyntheticCredExtension(dir: string): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "synth-cred-provider", version: "1.0.0", main: "index.mjs" }, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        sourceId: "built-in",
        name: "synth-cred-provider",
        version: "1.0.0",
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        keywords: [{ message: "metadata.keyword" }],
        defaultLocale: "en",
        messages: {
          en: {
            metadata: {
              displayName: "Synthetic Cred Provider",
              description: "Synthetic credential persistence test extension.",
              keyword: "provider",
            },
            provider: {
              displayName: "Synthetic Cred Engine",
              region: "Region",
              primaryKey: "Primary Key",
              secondaryKey: "Secondary Key",
            },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider"],
          contributes: {
            providers: [
              {
                id: "synth-cred",
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities: ["chat"],
                models: { catalog: false, manual: true },
                credentialSlots: [
                  { key: "primaryKey", required: true },
                  { key: "secondaryKey", required: false },
                ],
                configSchema: {
                  type: "object",
                  properties: {
                    region: { type: "string", minLength: 1 },
                  },
                  additionalProperties: false,
                },
                connectForm: {
                  fields: [
                    {
                      key: "region",
                      kind: "string",
                      target: "config",
                      label: { message: "provider.region" },
                      required: false,
                    },
                    {
                      key: "primaryKey",
                      kind: "secret",
                      target: "credential",
                      label: { message: "provider.primaryKey" },
                      required: true,
                    },
                    {
                      key: "secondaryKey",
                      kind: "secret",
                      target: "credential",
                      label: { message: "provider.secondaryKey" },
                      required: false,
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  await writeFile(
    path.join(dir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>',
    "utf8",
  );
  await writeFile(
    path.join(dir, "index.mjs"),
    `
export function activate() {
  return {
    providers: {
      "synth-cred": {
        async createInstance(ctx) {
          return {
            async testConnection() {
              const primary = await ctx.credentials.get("primaryKey");
              if (!primary) {
                throw new Error("missing primaryKey");
              }
            },
            chat: {
              async *streamTurn() {
                yield {
                  type: "finish",
                  result: {
                    assistant: { role: "assistant", content: [{ type: "text", text: "ok" }] },
                    usage: { inputTokens: 1, outputTokens: 1 },
                  },
                };
              },
            },
          };
        },
      },
    },
  };
}
`,
    "utf8",
  );
}

test("loadSpiritConfig returns undefined for invalid JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-acp-config-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "config.json"), "{not json", "utf8");
  assert.equal(loadSpiritConfig(dir), undefined);
});

test("loadSpiritConfig rejects legacy schemaVersion 2 config", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-acp-config-v2-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 2,
      providerGroups: [
        {
          id: "synth",
          provider: "synth",
          apiBase: "https://synth.internal/v1",
          models: [{ name: "synth-model" }],
        },
      ],
      activeModel: { groupId: "synth", name: "synth-model" },
    }),
    "utf8",
  );
  assert.equal(loadSpiritConfig(dir), undefined);
});

test("connectProviderInstance writes keyring before config and does not create config on keyring failure", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-acp-cred-fail-"));
  const extSrcDir = await mkdtemp(join(tmpdir(), "spirit-acp-cred-ext-"));
  cleanups.push(
    () => rm(spiritDataDir, { recursive: true, force: true }),
    () => rm(extSrcDir, { recursive: true, force: true }),
  );

  const extDir = join(extSrcDir, "synth-cred-provider");
  await writeSyntheticCredExtension(extDir);

  const failingKeyring: KeyringStore = {
    getPassword: () => undefined,
    setPassword: () => {
      throw new Error("keyring unavailable");
    },
    deletePassword: () => {},
  };

  const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: failingKeyring });
  cleanups.push(() => embedded.dispose());
  await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });

  await assert.rejects(
    () =>
      connectProviderInstance(embedded.registry, {
        extensionId: "built-in/synth-cred-provider",
        providerId: "synth-cred",
        credentials: { primaryKey: "secret-key" },
        models: [{ name: "synth-model", profile: { capabilities: ["languageModel"] } }],
        setActiveModel: true,
      }),
    /keyring unavailable/,
  );
  assert.equal(existsSync(join(spiritDataDir, "config.json")), false);
});

test("connectProviderInstance persists multi-slot keyring credentials and config together", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-acp-cred-ok-"));
  const extSrcDir = await mkdtemp(join(tmpdir(), "spirit-acp-cred-ext2-"));
  cleanups.push(
    () => rm(spiritDataDir, { recursive: true, force: true }),
    () => rm(extSrcDir, { recursive: true, force: true }),
  );

  const extDir = join(extSrcDir, "synth-cred-provider");
  await writeSyntheticCredExtension(extDir);

  const passwords = new Map<string, string>();
  const keyring: KeyringStore = {
    getPassword: (service, account) => passwords.get(`${service}\0${account}`),
    setPassword: (service, account, password) => {
      passwords.set(`${service}\0${account}`, password);
    },
    deletePassword: (service, account) => {
      passwords.delete(`${service}\0${account}`);
    },
  };

  const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: keyring });
  cleanups.push(() => embedded.dispose());
  await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });

  await connectProviderInstance(embedded.registry, {
    extensionId: "built-in/synth-cred-provider",
    providerId: "synth-cred",
    config: { region: "east-1" },
    credentials: {
      primaryKey: "primary-secret",
      secondaryKey: "secondary-secret",
    },
    models: [{ name: "synth-model", profile: { capabilities: ["languageModel"] } }],
    setActiveModel: { providerId: "synth-cred", name: "synth-model" },
  });

  assert.equal(
    passwords.get(
      `${PROVIDER_KEYRING_SERVICE}\0${providerUnifiedSlotAccount("synth-cred", "primaryKey")}`,
    ),
    "primary-secret",
  );
  assert.equal(
    passwords.get(
      `${PROVIDER_KEYRING_SERVICE}\0${providerUnifiedSlotAccount("synth-cred", "secondaryKey")}`,
    ),
    "secondary-secret",
  );

  const config = await readExtensionSpiritConfig(spiritDataDir);
  assert.equal(config.schemaVersion, 1);
  assert.deepEqual(config.activeModel, { providerId: "synth-cred", name: "synth-model" });
  assert.equal(config.providers.length, 1);
  assert.deepEqual(config.providers[0]?.config, { region: "east-1" });
  assert.equal(config.providers[0]?.models[0]?.name, "synth-model");
});
