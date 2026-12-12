import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

import { configFilePath } from "./data-paths.js";
import {
  emptyModelRef,
  loadSpiritConfig,
  SpiritConfigSchemaError,
  validateSpiritConfig,
} from "./schema.js";
import { createConfigStore } from "./store.js";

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
        modelPreferences: {
          "model-a": { effort: "high" },
        },
      },
    ],
    activeModel: { providerId: "demo", name: "model-a" },
  });
  assert.equal(configured.providers.length, 1);
  assert.deepEqual(configured.activeModel, { providerId: "demo", name: "model-a" });
});

test("createConfigStore.write and loadSpiritConfig round-trip atomically", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-config-schema-"));
  try {
    await createConfigStore({ dataDir: dir }).write({
      schemaVersion: 1,
      providers: [
        {
          id: "demo",
          extensionId: "built-in/demo",
          provider: "demo",
          config: {},
          manualModels: [{ name: "model-1" }],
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

test("loadSpiritConfig returns undefined ONLY when config.json is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-config-missing-"));
  try {
    assert.equal(loadSpiritConfig(dir), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadSpiritConfig throws on malformed JSON instead of returning undefined", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-config-corrupt-"));
  try {
    writeFileSync(configFilePath(dir), "{not valid json", "utf8");
    assert.throws(() => loadSpiritConfig(dir), SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadSpiritConfig throws SpiritConfigSchemaError on invalid schema instead of returning undefined", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-config-bad-schema-"));
  try {
    writeFileSync(
      configFilePath(dir),
      JSON.stringify({ schemaVersion: 999, providers: [] }),
      "utf8",
    );
    assert.throws(() => loadSpiritConfig(dir), SpiritConfigSchemaError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("provider-config and schema modules load cleanly in either order with shared error identity", async () => {
  vi.resetModules();
  const providerConfig = await import("./provider-config.js");
  const schema = await import("./schema.js");
  const index = await import("./index.js");

  assert.equal(schema.SPIRIT_CONFIG_SCHEMA_VERSION, index.SPIRIT_CONFIG_SCHEMA_VERSION);
  assert.equal(schema.SpiritConfigSchemaError, index.SpiritConfigSchemaError);
  assert.throws(
    () => providerConfig.validateExtensionProviderConfigShell({ schemaVersion: 999 }),
    schema.SpiritConfigSchemaError,
  );
});
