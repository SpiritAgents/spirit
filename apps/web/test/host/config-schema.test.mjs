import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { assertSpiritConfigSchemaVersion, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import {
  ConfigSchemaError,
  loadConfig,
  saveConfig,
  setSpiritDataDirOverride,
} from "../../../../packages/sessions/dist/host/storage.js";

test("assertSpiritConfigSchemaVersion rejects unsupported schemaVersion", () => {
  assert.throws(() => assertSpiritConfigSchemaVersion({ schemaVersion: 99 }), ConfigSchemaError);
});

test("assertSpiritConfigSchemaVersion accepts schemaVersion 1", () => {
  assert.doesNotThrow(() =>
    assertSpiritConfigSchemaVersion({ schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION }),
  );
});

async function withConfigFile(rawConfig, run) {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-schema-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: { providerId: "", name: "" },
          ...rawConfig,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await run(await loadConfig());
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

test("loadConfig round-trips the permission allowlist block", async () => {
  const permission = {
    shell: { "git status": "allow" },
    read_file: { "/etc/hosts": "ask" },
  };
  await withConfigFile({ permission }, (config) => {
    assert.deepEqual(config.permission, permission);
  });
});

test("loadConfig drops a non-object permission value", async () => {
  await withConfigFile({ permission: "allow-everything" }, (config) => {
    assert.equal(config.permission, undefined);
  });
});

const fixtureProviderWithModels = (models) => ({
  id: "fixture",
  extensionId: "built-in/custom",
  provider: "custom",
  config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
  models,
});

test("loadConfig preserves declared serviceTier on model entries", async () => {
  await withConfigFile(
    {
      providers: [
        fixtureProviderWithModels([
          {
            name: "fixture-model-a",
            effort: "medium",
            profile: {
              serviceTiers: [
                { id: "auto" },
                { id: "default" },
                { id: "flex" },
                { id: "fast" },
                { id: "ultrafast" },
              ],
            },
            serviceTier: "ultrafast",
          },
          { name: "fixture-model-b", effort: "medium" },
        ]),
      ],
      activeModel: { providerId: "fixture", name: "fixture-model-a" },
    },
    (config) => {
      const [astra, plain] = config.providers[0].models;
      assert.equal(astra.serviceTier, "ultrafast");
      assert.equal("serviceTier" in plain, false);
    },
  );
});

test("loadConfig fails fast on undeclared or malformed model fields", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-schema-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [
            fixtureProviderWithModels([
              {
                name: "fixture-model-b",
                serviceTier: 7,
              },
            ]),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model-b" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    // Invalid field values must surface as a schema error, never a silent rewrite.
    await assert.rejects(loadConfig(), ConfigSchemaError);
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("saveConfig after loadConfig keeps serviceTier on disk", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-config-schema-"));
  setSpiritDataDirOverride(dir);
  try {
    await writeFile(
      path.join(dir, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [
            fixtureProviderWithModels([
              {
                name: "fixture-model-a",
                profile: { serviceTiers: [{ id: "default" }, { id: "flex" }] },
                serviceTier: "flex",
              },
            ]),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model-a" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const config = await loadConfig();
    await saveConfig(config);
    const written = JSON.parse(await readFile(path.join(dir, "config.json"), "utf8"));
    const [model] = written.providers[0].models;
    assert.equal(model.serviceTier, "flex");
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});
