import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { configFilePath } from "./data-paths.js";
import { loadSpiritConfig, SpiritConfigSchemaError } from "./schema.js";
import { createConfigStore } from "./store.js";

test("createConfigStore.write and loadSpiritConfig round-trip the active provider and model", async () => {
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

test("loadSpiritConfig distinguishes missing, malformed, and invalid files", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-config-"));
  try {
    assert.equal(loadSpiritConfig(dir), undefined);
    writeFileSync(configFilePath(dir), "{not valid json", "utf8");
    assert.throws(() => loadSpiritConfig(dir), SyntaxError);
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
