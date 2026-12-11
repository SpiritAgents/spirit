import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { configFilePath } from "./data-paths.js";
import { emptyModelRef, SPIRIT_CONFIG_SCHEMA_VERSION, SpiritConfigSchemaError } from "./schema.js";
import { createConfigStore } from "./store.js";

test("section updates preserve unrelated fields from the latest document", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-config-store-"));
  try {
    const store = createConfigStore({ dataDir });
    await store.updateSection(
      "webHost",
      () => ({ devices: [] as string[] }),
      (current) => ({
        ...current,
        enabled: true,
      }),
    );
    await store.updateSection(
      "agents",
      () => ({}),
      () => ({ lsp: { enabled: true } }),
    );
    const raw = JSON.parse(await readFile(configFilePath(dataDir), "utf8")) as Record<
      string,
      unknown
    >;
    assert.deepEqual(raw.webHost, { devices: [], enabled: true });
    assert.deepEqual(raw.agents, { lsp: { enabled: true } });
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("createConfigStore.read returns empty default on ENOENT and throws on corrupt config.json", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-config-store-corrupt-"));
  try {
    const store = createConfigStore({ dataDir });
    const initial = await store.read();
    assert.equal(initial.schemaVersion, SPIRIT_CONFIG_SCHEMA_VERSION);
    assert.deepEqual(initial.providers, []);

    const malformed = "{corrupt-json";
    await writeFile(configFilePath(dataDir), malformed, "utf8");
    await assert.rejects(() => store.read(), SyntaxError);

    // updateSection must also fail and leave the corrupt file untouched on disk.
    await assert.rejects(
      () =>
        store.updateSection(
          "permission",
          () => ({}),
          () => ({ shell: { "git *": "allow" } }),
        ),
      SyntaxError,
    );
    assert.equal(await readFile(configFilePath(dataDir), "utf8"), malformed);

    const invalidSchema = JSON.stringify({ schemaVersion: 2, providers: [] });
    await writeFile(configFilePath(dataDir), invalidSchema, "utf8");
    await assert.rejects(() => store.read(), SpiritConfigSchemaError);
    await assert.rejects(
      () =>
        store.write({
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: [],
          activeModel: emptyModelRef(),
        }),
      SpiritConfigSchemaError,
    );
    assert.equal(await readFile(configFilePath(dataDir), "utf8"), invalidSchema);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
