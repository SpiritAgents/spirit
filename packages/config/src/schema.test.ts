import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  assertSpiritConfigSchemaVersion,
  emptyModelRef,
  isEmptyModelRef,
  loadSpiritConfig,
  modelRefKey,
  modelRefsEqual,
  parseModelRef,
  saveSpiritConfig,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  SpiritConfigSchemaError,
  validateSpiritConfig,
} from "./schema.js";

test("assertSpiritConfigSchemaVersion accepts schemaVersion 1 and rejects other values", () => {
  assert.doesNotThrow(() =>
    assertSpiritConfigSchemaVersion({ schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION }),
  );
  assert.throws(
    () => assertSpiritConfigSchemaVersion({ schemaVersion: 2 }),
    SpiritConfigSchemaError,
  );
  assert.throws(() => assertSpiritConfigSchemaVersion(null), SpiritConfigSchemaError);
});

test("model ref helpers handle parsing, equality, keys, and empty refs", () => {
  assert.equal(isEmptyModelRef(emptyModelRef()), true);
  assert.equal(isEmptyModelRef({ providerId: "demo", name: "model-1" }), false);
  assert.equal(modelRefKey({ providerId: "demo", name: "model-1" }), "demo::model-1");
  assert.equal(
    modelRefsEqual(
      { providerId: "demo", name: "model-1" },
      { providerId: "demo", name: "model-1" },
    ),
    true,
  );
  assert.equal(
    modelRefsEqual(
      { providerId: "demo", name: "model-1" },
      { providerId: "demo", name: "model-2" },
    ),
    false,
  );
  assert.deepEqual(parseModelRef({ providerId: " demo ", name: " model-1 " }), {
    providerId: "demo",
    name: "model-1",
  });
  assert.equal(parseModelRef({ providerId: "", name: "model-1" }), undefined);
});

test("validateSpiritConfig validates extension-provider shell and accepts empty activeModel", () => {
  const empty = validateSpiritConfig({
    schemaVersion: 1,
    providers: [],
    activeModel: emptyModelRef(),
  });
  assert.equal(empty.schemaVersion, 1);
  assert.deepEqual(empty.providers, []);

  const configured = validateSpiritConfig({
    schemaVersion: 1,
    providers: [
      {
        id: "demo",
        extensionId: "built-in/demo",
        provider: "demo",
        config: { baseUrl: "https://example.invalid/v1" },
        credentials: { apiKey: { env: "DEMO_API_KEY" } },
        models: [{ name: "model-a", effort: "high" }],
      },
    ],
    activeModel: { providerId: "demo", name: "model-a" },
  });
  assert.equal(configured.providers.length, 1);
  assert.deepEqual(configured.activeModel, { providerId: "demo", name: "model-a" });
});

test("validateSpiritConfig rejects legacy flat provider fields", () => {
  assert.throws(
    () =>
      validateSpiritConfig({
        schemaVersion: 1,
        providers: [
          {
            id: "legacy",
            apiBase: "https://example.invalid/v1",
            apiKey: "secret",
            models: [{ name: "m1" }],
          },
        ],
      }),
    SpiritConfigSchemaError,
  );
});

test("saveSpiritConfig and loadSpiritConfig round-trip atomically", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-config-schema-"));
  try {
    await saveSpiritConfig(dir, {
      schemaVersion: 1,
      providers: [
        {
          id: "demo",
          extensionId: "built-in/demo",
          provider: "demo",
          config: {},
          models: [{ name: "model-1" }],
        },
      ],
      activeModel: { providerId: "demo", name: "model-1" },
    });
    const loaded = loadSpiritConfig(dir);
    assert.ok(loaded);
    assert.equal(loaded.providers[0]?.id, "demo");
    assert.deepEqual(loaded.activeModel, { providerId: "demo", name: "model-1" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
