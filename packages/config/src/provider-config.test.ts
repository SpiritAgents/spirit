import assert from "node:assert/strict";
import { test } from "vitest";

import {
  isLegacyProviderConfigEntry,
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
} from "./provider-config-v2.js";
import { SpiritConfigSchemaError } from "./schema.js";

test("isLegacyProviderConfigEntry and isLegacySpiritConfig use structural apiBase vs extensionId check", () => {
  const legacyEntry = {
    id: "demo-provider",
    apiBase: "https://api.example.invalid/v1",
    models: [{ name: "model-alpha" }],
  };
  const v2Entry = {
    id: "demo-provider",
    extensionId: "built-in/demo-provider",
    provider: "demo-provider",
    config: { apiBase: "https://api.example.invalid/v1" },
    models: [{ name: "model-alpha" }],
  };

  assert.equal(isLegacyProviderConfigEntry(legacyEntry), true);
  assert.equal(isLegacyProviderConfigEntry(v2Entry), false);
  assert.equal(isLegacyProviderConfigEntry(null), false);

  assert.equal(isLegacySpiritConfig({ schemaVersion: 1, providers: [legacyEntry] }), true);
  assert.equal(isLegacySpiritConfig({ schemaVersion: 1, providers: [v2Entry] }), false);
  assert.equal(isLegacySpiritConfig({ schemaVersion: 1, providers: [] }), false);
});

test("validateExtensionProviderConfigShell accepts unknown extensionId, opaque config, 0-model instances, and unrelated sections", () => {
  const validated = validateExtensionProviderConfigShell({
    schemaVersion: 1,
    providers: [
      {
        id: "demo-1",
        extensionId: "community/nonexistent-ext",
        provider: "demo",
        label: "Demo Work",
        enabled: true,
        config: {
          endpoint: "https://api.example.invalid",
          nested: { retries: 3, flags: ["a", "b"] },
        },
        credentials: {
          apiKey: { env: "DEMO_API_KEY" },
          secondary: { keyring: { service: "CustomSvc", account: "acct-1" } },
        },
        models: [
          {
            name: "model-alpha",
            effort: "high",
            thinkingEnabled: true,
            serviceTier: "fast",
            mode: "pro",
            profile: {
              capabilities: ["languageModel", "image"],
              contextLength: 128_000,
              outputLimit: 8_192,
              effort: { values: ["low", "high"], default: "low" },
              thinking: { switchable: true, defaultState: "on", blockedEfforts: ["low"] },
              serviceTiers: [{ id: "fast", maxInputTokens: 64_000 }],
              modes: ["standard", "pro"],
              applyPatch: true,
            },
          },
        ],
      },
      {
        id: "empty-models-instance",
        extensionId: "built-in/empty-demo",
        provider: "empty-demo",
        enabled: false,
        config: {},
        models: [],
      },
    ],
    activeModel: { providerId: "demo-1", name: "model-alpha" },
    webHost: { enabled: true, port: 7788 },
    permission: { defaultAction: "ask" },
  });

  assert.equal(validated.providers.length, 2);
  assert.deepEqual(validated.activeModel, { providerId: "demo-1", name: "model-alpha" });
  assert.deepEqual(validated["webHost"], { enabled: true, port: 7788 });
  assert.deepEqual(validated["permission"], { defaultAction: "ask" });
});

test("validateExtensionProviderConfigShell rejects flat legacy credential sugar, duplicate IDs, and dangling ModelRefs", () => {
  // Flat apiKey sugar rejected
  assert.throws(
    () =>
      validateExtensionProviderConfigShell({
        schemaVersion: 1,
        providers: [
          {
            id: "demo",
            extensionId: "built-in/demo",
            provider: "demo",
            apiKey: "secret",
            config: {},
            models: [],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Duplicate instance IDs rejected
  assert.throws(
    () =>
      validateExtensionProviderConfigShell({
        schemaVersion: 1,
        providers: [
          { id: "dup", extensionId: "built-in/a", provider: "a", config: {}, models: [] },
          { id: "dup", extensionId: "built-in/b", provider: "b", config: {}, models: [] },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Dangling activeModel pointing to missing model rejected
  assert.throws(
    () =>
      validateExtensionProviderConfigShell({
        schemaVersion: 1,
        providers: [
          {
            id: "demo",
            extensionId: "built-in/demo",
            provider: "demo",
            config: {},
            models: [{ name: "m1" }],
          },
        ],
        activeModel: { providerId: "demo", name: "missing-model" },
      }),
    SpiritConfigSchemaError,
  );

  // Dangling secondaryLanguageModel pointing to missing instance rejected
  assert.throws(
    () =>
      validateExtensionProviderConfigShell({
        schemaVersion: 1,
        providers: [],
        secondaryLanguageModel: { providerId: "missing", name: "m1" },
      }),
    SpiritConfigSchemaError,
  );

  // Wrong schemaVersion rejected
  assert.throws(
    () =>
      validateExtensionProviderConfigShell({
        schemaVersion: 2,
        providers: [],
      }),
    SpiritConfigSchemaError,
  );
});
