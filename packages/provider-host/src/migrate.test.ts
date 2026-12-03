import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
} from "@spiritagent/config/provider-config";
import { PROVIDER_KEYRING_SERVICE } from "@spiritagent/config/provider-credentials";

import { migrateLegacySpiritConfig, type BuiltInContributionMigrationSpec } from "./migrate.js";
import { createMemoryKeyringStore } from "./test-helpers.js";

const BUILT_IN_SPECS: BuiltInContributionMigrationSpec[] = [
  {
    extensionId: "built-in/alpha-catalog",
    providerId: "alpha-catalog",
    models: { catalog: true, manual: false },
  },
  {
    extensionId: "built-in/oauth-service",
    providerId: "oauth-service",
    models: { catalog: true, manual: false },
  },
  {
    extensionId: "built-in/custom",
    providerId: "custom",
    models: { catalog: false, manual: true },
  },
];

test("migrateLegacySpiritConfig migrates built-in, custom, manual profile, sharded keyring, and deletes agents.providerTools", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-ph-migrate-"));
  try {
    const configPath = path.join(dir, "config.json");
    const legacyConfig = {
      schemaVersion: 1,
      providers: [
        {
          id: "alpha-catalog",
          label: "Alpha Catalog",
          apiBase: "https://alpha.example.invalid/v1",
          headers: { "X-Team": "core" },
          providerTools: [{ name: "search" }],
          models: [
            {
              name: "alpha-1",
              capabilities: ["languageModel", "image", "document"],
              contextLength: 128_000,
              reasoningEffort: "high",
              reasoningMode: "pro",
              thinkingEnabled: true,
              serviceTier: "priority",
            },
          ],
        },
        {
          id: "oauth-service",
          apiBase: "https://oauth.example.invalid/v1",
          transportKind: "open-responses",
          models: [{ name: "oauth-model" }],
        },
        {
          id: "my-local-gateway",
          label: "Local Gateway",
          apiBase: "http://127.0.0.1:4000/v1",
          transportKind: "openai-compatible",
          apiKeyEnv: "LOCAL_GW_KEY",
          models: [
            {
              name: "local-llm",
              capabilities: ["languageModel", "document"],
              contextLength: 32_000,
              outputLimit: 4_096,
              effort: "medium",
            },
          ],
        },
        {
          id: "unmappable-custom",
          apiBase: "https://special.example.invalid",
          transportKind: "openai-compatible",
          sdk: "non-generic-adapter",
          models: [{ name: "special-m1" }],
        },
      ],
      activeModel: { providerId: "alpha-catalog", name: "alpha-1" },
      secondaryLanguageModel: { providerId: "my-local-gateway", name: "local-llm" },
      imageGenerationModel: { providerId: "unmappable-custom", name: "special-m1" },
      agents: {
        providerTools: { enabled: true },
        webFetch: { enabled: true },
      },
      webHost: { enabled: true, port: 7788 },
    };
    await writeFile(configPath, `${JSON.stringify(legacyConfig, null, 2)}\n`, "utf8");

    const { store, raw } = createMemoryKeyringStore();
    const shardedSecret = "legacy-secret-chunk-".repeat(300); // > 2500 UTF-16 bytes => sharded
    store.setPassword(PROVIDER_KEYRING_SERVICE, "provider::alpha-catalog", shardedSecret);
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      "provider::oauth-service::oauth",
      JSON.stringify({ token: "oauth-v1" }),
    );
    assert.ok(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::alpha-catalog::shard::0`));

    // Dry run reports without mutating files or keyring
    const dryReport = await migrateLegacySpiritConfig({
      spiritDataDir: dir,
      builtInContributions: BUILT_IN_SPECS,
      dryRun: true,
      keyringStore: store,
    });
    assert.equal(dryReport.migrated, true);
    assert.equal(dryReport.dryRun, true);
    assert.equal(
      store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::alpha-catalog"),
      shardedSecret,
    );
    assert.equal(isLegacySpiritConfig(JSON.parse(await readFile(configPath, "utf8"))), true);

    // Real migration with extension migrator hook renaming oauth slot
    const report = await migrateLegacySpiritConfig({
      spiritDataDir: dir,
      builtInContributions: BUILT_IN_SPECS,
      keyringStore: store,
      loadExtensionMigrator: (_extId, providerId) => {
        if (providerId === "oauth-service") {
          return (input) => ({
            config: { endpoint: input.apiBase },
            credentialSlotRename: { oauth: "oauthSession" },
          });
        }
        return undefined;
      },
    });

    assert.equal(report.migrated, true);
    assert.equal(report.dryRun, false);
    assert.deepEqual(report.migratedProviderIds, [
      "alpha-catalog",
      "oauth-service",
      "my-local-gateway",
    ]);
    assert.equal(report.skippedProviders.length, 1);
    assert.equal(report.skippedProviders[0]?.id, "unmappable-custom");
    assert.equal(report.removedAgentsProviderTools, true);
    assert.deepEqual(report.clearedRoleRefs, ["imageGenerationModel"]);
    assert.deepEqual(report.unmappedFields, [
      { instanceId: "alpha-catalog", fields: ["providerTools"] },
    ]);

    // Persisted config.json passes v2 shell validation
    const persistedRaw = JSON.parse(await readFile(configPath, "utf8")) as unknown;
    assert.equal(isLegacySpiritConfig(persistedRaw), false);
    const persisted = validateExtensionProviderConfigShell(persistedRaw);

    // Role refs preserved for migrated providers, cleared for skipped
    assert.deepEqual(persisted.activeModel, { providerId: "alpha-catalog", name: "alpha-1" });
    assert.deepEqual(persisted.secondaryLanguageModel, {
      providerId: "my-local-gateway",
      name: "local-llm",
    });
    assert.equal(persisted.imageGenerationModel, undefined);

    // Unrelated sections & remaining agents keys preserved; agents.providerTools removed
    assert.deepEqual(persisted["webHost"], { enabled: true, port: 7788 });
    assert.deepEqual(persisted["agents"], { webFetch: { enabled: true } });

    // Catalog provider drops materialized capabilities; preserves merged effort & mode
    const alphaEntry = persisted.providers.find((p) => p.id === "alpha-catalog")!;
    assert.equal(alphaEntry.extensionId, "built-in/alpha-catalog");
    assert.equal(alphaEntry.models[0]?.effort, "high");
    assert.equal(alphaEntry.models[0]?.mode, "pro");
    assert.equal(alphaEntry.models[0]?.thinkingEnabled, true);
    assert.equal(alphaEntry.models[0]?.serviceTier, "priority");
    assert.equal(alphaEntry.models[0]?.profile, undefined);

    // Manual-only custom provider preserves capabilities/contextLength/outputLimit into models[].profile
    const localEntry = persisted.providers.find((p) => p.id === "my-local-gateway")!;
    assert.equal(localEntry.extensionId, "built-in/custom");
    assert.equal(localEntry.provider, "custom");
    assert.deepEqual(localEntry.credentials, { apiKey: { env: "LOCAL_GW_KEY" } });
    assert.deepEqual(localEntry.models[0]?.profile, {
      capabilities: ["languageModel"],
      contextLength: 32_000,
      outputLimit: 4_096,
    });
    assert.equal(localEntry.models[0]?.effort, "medium");

    // Keyring accounts migrated (with shards!) and old accounts deleted
    assert.equal(
      store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::alpha-catalog::apiKey"),
      shardedSecret,
    );
    assert.equal(store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::alpha-catalog"), undefined);
    assert.equal(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::alpha-catalog::shard::0`), false);
    assert.equal(
      store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::oauth-service::oauthSession"),
      JSON.stringify({ token: "oauth-v1" }),
    );
    assert.equal(
      store.getPassword(PROVIDER_KEYRING_SERVICE, "provider::oauth-service::oauth"),
      undefined,
    );

    // Re-running migration is a clean no-op
    const rerun = await migrateLegacySpiritConfig({
      spiritDataDir: dir,
      builtInContributions: BUILT_IN_SPECS,
      keyringStore: store,
    });
    assert.equal(rerun.migrated, false);
    assert.equal(rerun.reason, "already-migrated");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
