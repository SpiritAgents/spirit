import assert from "node:assert/strict";
import { test } from "vitest";

import {
  applyProviderModelPreferencesPatch,
  getProviderModelPreferences,
  validateExtensionProviderConfigShell,
  withProviderModelPreferences,
  type ProviderModelPreferences,
} from "./provider-config.js";
import { SpiritConfigSchemaError } from "./schema.js";

test("validateExtensionProviderConfigShell accepts catalog-only instances without manualModels, sparse modelPreferences, manualModels, and unrelated sections", () => {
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
        manualModels: [
          {
            name: "model-alpha",
            profile: {
              capabilities: ["languageModel", "image"],
              contextLength: 128_000,
              outputLimit: 8_192,
              effort: { values: ["low", "high"], default: "low" },
              thinking: { switchable: true, defaultState: "on", blockedEfforts: ["low"] },
              serviceTiers: [
                {
                  id: "fast",
                  displayName: "Fast",
                  description: "2x speed, increased usage",
                  maxInputTokens: 64_000,
                },
              ],
              modes: ["standard", "pro"],
              applyPatch: true,
            },
          },
        ],
        modelPreferences: {
          "model-alpha": {
            effort: "high",
            thinkingEnabled: true,
            serviceTier: "fast",
            mode: "pro",
          },
          "catalog-only-model": {
            effort: "medium",
          },
        },
      },
      {
        id: "catalog-only-instance",
        extensionId: "built-in/catalog-demo",
        provider: "catalog-demo",
        enabled: true,
        config: {},
      },
    ],
    activeModel: { providerId: "catalog-only-instance", name: "discovered-later" },
    secondaryLanguageModel: { providerId: "demo-1", name: "historical-catalog-model" },
    webHost: { enabled: true, port: 7788 },
    permission: { defaultAction: "ask" },
  });

  assert.equal(validated.providers.length, 2);
  assert.equal("manualModels" in validated.providers[1]!, false);
  assert.equal("modelPreferences" in validated.providers[1]!, false);
  assert.deepEqual(validated.activeModel, {
    providerId: "catalog-only-instance",
    name: "discovered-later",
  });
  assert.deepEqual(validated.secondaryLanguageModel, {
    providerId: "demo-1",
    name: "historical-catalog-model",
  });
  assert.deepEqual(validated["webHost"], { enabled: true, port: 7788 });
  assert.deepEqual(validated["permission"], { defaultAction: "ask" });
});

test("validateExtensionProviderConfigShell omits empty manualModels, empty modelPreferences, and empty preference entries", () => {
  const validated = validateExtensionProviderConfigShell({
    schemaVersion: 1,
    providers: [
      {
        id: "demo",
        extensionId: "built-in/demo",
        provider: "demo",
        config: {},
        manualModels: [],
        modelPreferences: {
          "empty-a": {},
          "empty-b": { profile: {} },
        },
      },
    ],
  });

  const entry = validated.providers[0]!;
  assert.equal("manualModels" in entry, false);
  assert.equal("modelPreferences" in entry, false);
});

test("validateExtensionProviderConfigShell explicitly rejects legacy models field, unknown fields, duplicate IDs, and dangling instance refs", () => {
  // Legacy `models` field is explicitly rejected (no backward compatibility)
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
            models: [{ name: "legacy-model" }],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Undeclared fields rejected
  assert.throws(
    () =>
      validateExtensionProviderConfigShell({
        schemaVersion: 1,
        providers: [
          {
            id: "demo",
            extensionId: "built-in/demo",
            provider: "demo",
            unknownField: "x",
            config: {},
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
          { id: "dup", extensionId: "built-in/a", provider: "a", config: {} },
          { id: "dup", extensionId: "built-in/b", provider: "b", config: {} },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Duplicate manualModels names rejected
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
            manualModels: [{ name: "m1" }, { name: "m1" }],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Knob fields on manualModels rejected (must live in modelPreferences)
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
            manualModels: [{ name: "m1", effort: "high" }],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // `name` field inside modelPreferences entry rejected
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
            modelPreferences: { m1: { name: "m1", effort: "high" } },
          },
        ],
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

test("modelPreferences handles prototype property names safely without prototype pollution", () => {
  const raw = JSON.parse(
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "demo",
          extensionId: "built-in/demo",
          provider: "demo",
          config: {},
          modelPreferences: {
            constructor: { effort: "high" },
            toString: { serviceTier: "fast" },
          },
        },
      ],
    }),
  ) as Record<string, unknown>;
  const prefsObj = (raw["providers"] as Array<Record<string, unknown>>)[0]![
    "modelPreferences"
  ] as Record<string, unknown>;
  Object.defineProperty(prefsObj, "__proto__", {
    value: { effort: "low" },
    enumerable: true,
    writable: true,
    configurable: true,
  });

  const validated = validateExtensionProviderConfigShell(raw);
  const entry = validated.providers[0]!;
  assert.deepEqual(getProviderModelPreferences(entry, "__proto__"), { effort: "low" });
  assert.deepEqual(getProviderModelPreferences(entry, "constructor"), { effort: "high" });
  assert.deepEqual(getProviderModelPreferences(entry, "toString"), { serviceTier: "fast" });
  assert.equal(getProviderModelPreferences(entry, "valueOf"), undefined);

  const updated = withProviderModelPreferences(entry.modelPreferences, "__proto__", {
    effort: "max",
  });
  assert.ok(updated);
  assert.equal(Object.getPrototypeOf(updated), Object.prototype);
  assert.deepEqual(getProviderModelPreferences({ modelPreferences: updated }, "__proto__"), {
    effort: "max",
  });
  assert.equal(Object.prototype.hasOwnProperty.call(updated, "__proto__"), true);

  const removed = withProviderModelPreferences(updated, "__proto__", undefined);
  assert.ok(removed);
  assert.equal(getProviderModelPreferences({ modelPreferences: removed }, "__proto__"), undefined);
  assert.deepEqual(getProviderModelPreferences({ modelPreferences: removed }, "constructor"), {
    effort: "high",
  });
});

test("validateExtensionProviderConfigShell validates model profile pricing overrides", () => {
  const valid = validateExtensionProviderConfigShell({
    schemaVersion: 1,
    providers: [
      {
        id: "demo",
        extensionId: "built-in/demo",
        provider: "demo",
        config: {},
        manualModels: [
          {
            name: "m1",
            profile: {
              pricing: {
                inputPerTokenUsd: "0.000001",
                outputPerTokenUsd: "0.000002",
                additionalPricing: { audio: "0.000005" },
                imageExamplePricing: { priceUsd: "0.04", description: "1024x1024" },
                videoDurationPricing: [
                  { resolution: "720p", audio: true, costPerSecondUsd: "0.08" },
                ],
              },
            },
          },
        ],
      },
    ],
  });
  assert.equal(
    valid.providers[0]?.manualModels?.[0]?.profile?.pricing?.inputPerTokenUsd,
    "0.000001",
  );

  // Non-object pricing rejected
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
            manualModels: [{ name: "m1", profile: { pricing: "invalid" } }],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Unknown pricing key rejected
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
            manualModels: [{ name: "m1", profile: { pricing: { unknownField: "1" } } }],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Invalid videoDurationPricing entry rejected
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
            manualModels: [
              {
                name: "m1",
                profile: { pricing: { videoDurationPricing: [{ resolution: "" }] } },
              },
            ],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );

  // Non-string serviceTier displayName / description rejected
  for (const invalidTier of [
    { id: "priority", displayName: 123 },
    { id: "priority", description: true },
  ]) {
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
              modelPreferences: { m1: { profile: { serviceTiers: [invalidTier] } } },
            },
          ],
        }),
      SpiritConfigSchemaError,
    );
  }
});

test("applyProviderModelPreferencesPatch supports first-time writes, field-level merges, clearing on null, and returns undefined when empty", () => {
  const created = applyProviderModelPreferencesPatch(undefined, { effort: "high" });
  assert.deepEqual(created, { effort: "high" });

  const initial: ProviderModelPreferences = {
    effort: "medium",
    thinkingEnabled: true,
    serviceTier: "priority",
    mode: "deep",
    profile: {
      contextLength: 200_000,
      applyPatch: true,
    },
  };

  // Disjoint patches preserve untouched fields and profile override in either order
  const afterA = applyProviderModelPreferencesPatch(initial, { effort: "high" });
  const afterAB = applyProviderModelPreferencesPatch(afterA, { serviceTier: "flex" });
  assert.deepEqual(afterAB, {
    ...initial,
    effort: "high",
    serviceTier: "flex",
  });

  const afterB = applyProviderModelPreferencesPatch(initial, { serviceTier: "flex" });
  const afterBA = applyProviderModelPreferencesPatch(afterB, { effort: "high" });
  assert.deepEqual(afterBA, afterAB);

  // Explicit null clears only the targeted fields
  const cleared = applyProviderModelPreferencesPatch(afterAB, {
    serviceTier: null,
    thinkingEnabled: null,
    mode: null,
  });
  assert.deepEqual(cleared, {
    effort: "high",
    profile: {
      contextLength: 200_000,
      applyPatch: true,
    },
  });

  // Clearing remaining fields returns undefined so empty entries are deleted
  const clearedProfile = applyProviderModelPreferencesPatch(cleared, { profile: null });
  assert.deepEqual(clearedProfile, { effort: "high" });
  const clearedAll = applyProviderModelPreferencesPatch(clearedProfile, { effort: null });
  assert.equal(clearedAll, undefined);

  // Rejects unknown keys, name overrides, non-object patches, and invalid field values
  assert.throws(() => applyProviderModelPreferencesPatch(initial, null), SpiritConfigSchemaError);
  assert.throws(
    () => applyProviderModelPreferencesPatch(initial, { name: "other" }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelPreferencesPatch(initial, { unknown: true }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelPreferencesPatch(initial, { effort: "bogus" }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelPreferencesPatch(initial, { serviceTier: "" }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelPreferencesPatch(initial, { mode: "   " }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelPreferencesPatch(initial, { thinkingEnabled: "yes" }),
    SpiritConfigSchemaError,
  );
});
