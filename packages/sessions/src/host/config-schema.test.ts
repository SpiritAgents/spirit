import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  assertSpiritConfigSchemaVersion,
  SpiritConfigSchemaError,
  SPIRIT_CONFIG_SCHEMA_VERSION,
} from "@spiritagent/config";

import { loadConfig, saveConfig, setSpiritDataDirOverride } from "./storage.js";

test("assertSpiritConfigSchemaVersion rejects unsupported schemaVersion", () => {
  assert.throws(
    () => assertSpiritConfigSchemaVersion({ schemaVersion: 99 }),
    SpiritConfigSchemaError,
  );
});

async function withConfigFile(
  rawConfig: Record<string, unknown>,
  run: (config: Awaited<ReturnType<typeof loadConfig>>) => void | Promise<void>,
) {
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

const fixtureProviderWithPreferences = (
  manualModels: unknown[],
  modelPreferences?: Record<string, unknown>,
) => ({
  id: "fixture",
  extensionId: "built-in/custom",
  provider: "custom",
  config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
  ...(manualModels.length > 0 ? { manualModels } : {}),
  ...(modelPreferences !== undefined ? { modelPreferences } : {}),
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
            fixtureProviderWithPreferences([{ name: "fixture-model-b" }], {
              "fixture-model-b": { serviceTier: 7 },
            }),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model-b" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    // Invalid field values must surface as a schema error, never a silent rewrite.
    await assert.rejects(loadConfig(), SpiritConfigSchemaError);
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
            fixtureProviderWithPreferences(
              [
                {
                  name: "fixture-model-a",
                  profile: { serviceTiers: [{ id: "default" }, { id: "flex" }] },
                },
              ],
              {
                "fixture-model-a": { serviceTier: "flex" },
              },
            ),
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
    assert.equal(written.providers[0].modelPreferences["fixture-model-a"].serviceTier, "flex");
  } finally {
    setSpiritDataDirOverride(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});
