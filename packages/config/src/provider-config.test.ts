import assert from "node:assert/strict";
import { test } from "vitest";

import {
  applyProviderModelIntentPatch,
  validateExtensionProviderConfigShell,
  type ProviderModelIntentEntry,
} from "./provider-config.js";
import { SpiritConfigSchemaError } from "./schema.js";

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

test("validateExtensionProviderConfigShell rejects unknown fields, duplicate IDs, and dangling ModelRefs", () => {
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

test("validateExtensionProviderConfigShell validates model profile pricing overrides", () => {
  const valid = validateExtensionProviderConfigShell({
    schemaVersion: 1,
    providers: [
      {
        id: "demo",
        extensionId: "built-in/demo",
        provider: "demo",
        config: {},
        models: [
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
  assert.equal(valid.providers[0]?.models[0]?.profile?.pricing?.inputPerTokenUsd, "0.000001");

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
            models: [{ name: "m1", profile: { pricing: "invalid" } }],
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
            models: [{ name: "m1", profile: { pricing: { unknownField: "1" } } }],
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
            models: [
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
              models: [{ name: "m1", profile: { serviceTiers: [invalidTier] } }],
            },
          ],
        }),
      SpiritConfigSchemaError,
    );
  }
});

test("applyProviderModelIntentPatch merges field-level updates, clears on null, and preserves manual profile", () => {
  const initial: ProviderModelIntentEntry = {
    name: "studio-pro",
    effort: "medium",
    thinkingEnabled: true,
    serviceTier: "priority",
    mode: "deep",
    profile: {
      contextLength: 200_000,
      applyPatch: true,
    },
  };

  // Disjoint patches preserve untouched fields and manual profile in either order
  const afterA = applyProviderModelIntentPatch(initial, { effort: "high" });
  const afterAB = applyProviderModelIntentPatch(afterA, { serviceTier: "flex" });
  assert.deepEqual(afterAB, {
    ...initial,
    effort: "high",
    serviceTier: "flex",
  });

  const afterB = applyProviderModelIntentPatch(initial, { serviceTier: "flex" });
  const afterBA = applyProviderModelIntentPatch(afterB, { effort: "high" });
  assert.deepEqual(afterBA, afterAB);

  // Explicit null clears only the targeted fields
  const cleared = applyProviderModelIntentPatch(afterAB, {
    serviceTier: null,
    thinkingEnabled: null,
    mode: null,
  });
  assert.deepEqual(cleared, {
    name: "studio-pro",
    effort: "high",
    profile: {
      contextLength: 200_000,
      applyPatch: true,
    },
  });
  assert.equal("serviceTier" in cleared, false);
  assert.equal("thinkingEnabled" in cleared, false);
  assert.equal("mode" in cleared, false);

  // Manual profile can be explicitly cleared with null
  const clearedProfile = applyProviderModelIntentPatch(cleared, { profile: null });
  assert.deepEqual(clearedProfile, { name: "studio-pro", effort: "high" });
  assert.equal("profile" in clearedProfile, false);

  // Rejects unknown keys, name overrides, non-object patches, and invalid field values
  assert.throws(() => applyProviderModelIntentPatch(initial, null), SpiritConfigSchemaError);
  assert.throws(
    () => applyProviderModelIntentPatch(initial, { name: "other" }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelIntentPatch(initial, { unknown: true }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelIntentPatch(initial, { effort: "bogus" }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelIntentPatch(initial, { serviceTier: "" }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelIntentPatch(initial, { mode: "   " }),
    SpiritConfigSchemaError,
  );
  assert.throws(
    () => applyProviderModelIntentPatch(initial, { thinkingEnabled: "yes" }),
    SpiritConfigSchemaError,
  );
});
