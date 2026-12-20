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

test("ConfigStore.read isolates caller mutations and invalidates cache on external edits and deletions", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-config-store-cache-"));
  const filePath = configFilePath(dataDir);
  try {
    const store = createConfigStore({ dataDir });
    await store.write({
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [
        {
          id: "demo",
          extensionId: "built-in/demo",
          provider: "demo",
          config: { nested: { flag: true } },
          modelPreferences: {
            "model-1": {
              effort: "high",
              profile: { contextLength: 128_000, modes: ["standard"] },
            },
          },
        },
      ],
      activeModel: { providerId: "demo", name: "model-1" },
      uiLocale: "en-US",
    });

    // Mutating returned config in place must not pollute subsequent cached reads.
    const first = await store.read();
    first.uiLocale = "mutated";
    first.providers[0]!.id = "corrupted";
    (first.providers[0]!.config["nested"] as { flag: boolean }).flag = false;
    first.providers[0]!.modelPreferences!["model-1"]!.profile!.modes!.push("tampered");
    first.providers.push({
      id: "injected",
      extensionId: "built-in/x",
      provider: "x",
      config: {},
    });

    const second = await store.read();
    assert.equal(second.uiLocale, "en-US");
    assert.equal(second.providers.length, 1);
    assert.equal(second.providers[0]!.id, "demo");
    assert.equal((second.providers[0]!.config["nested"] as { flag: boolean }).flag, true);
    assert.deepEqual(second.providers[0]!.modelPreferences!["model-1"]!.profile!.modes, [
      "standard",
    ]);

    // External write to config.json invalidates the stat-keyed cache.
    await writeFile(
      filePath,
      JSON.stringify({
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        activeModel: emptyModelRef(),
        uiLocale: "zh-CN",
      }),
      "utf8",
    );
    const afterExternalEdit = await store.read();
    assert.equal(afterExternalEdit.uiLocale, "zh-CN");
    assert.deepEqual(afterExternalEdit.providers, []);

    // External deletion clears cached config back to empty default.
    await rm(filePath, { force: true });
    const afterDelete = await store.read();
    assert.equal(afterDelete.uiLocale, undefined);
    assert.deepEqual(afterDelete.providers, []);

    // Updates preserve disk JSON semantics (undefined keys omitted, toJSON values serialized).
    const timestamp = new Date("2026-01-02T03:04:05.000Z");
    await store.update((current) => ({
      ...current,
      uiLocale: "en-US",
      customMeta: { updatedAt: timestamp, dropped: undefined },
    }));
    await store.update((current) => ({
      ...current,
      uiLocale: undefined,
    }));
    const roundTripped = await store.read();
    assert.equal(Object.prototype.hasOwnProperty.call(roundTripped, "uiLocale"), false);
    assert.deepEqual(roundTripped["customMeta"], { updatedAt: timestamp.toISOString() });
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
