import assert from "node:assert/strict";
import { utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "vitest";
import { createTempDir } from "./fixtures/temp-dir.mjs";

import { DEFAULT_TRANSLUCENCY } from "@spiritagent/api/lib/translucency";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";

import {
  createDesktopConfigFlagsReader,
  formatDesktopBootstrapFlagsArg,
  readTrafficLightPositionFromFile,
  readUiLayoutScaleFromFile,
} from "../../electron/desktop-config-flags.ts";

function writeValidConfig(dir, extra = {}) {
  writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [],
      ...extra,
    }),
    "utf8",
  );
}

describe("desktop config flags reader", () => {
  test("returns defaults when config.json is missing", () => {
    const dir = createTempDir("spirit-config-flags-missing-");
    const reader = createDesktopConfigFlagsReader(() => dir);

    assert.deepEqual(reader.readFlags(), {
      translucency: DEFAULT_TRANSLUCENCY,
      onboardingCompleted: false,
    });
  });

  test("normalizes invalid translucency and non-boolean onboardingCompleted", () => {
    const dir = createTempDir("spirit-config-flags-invalid-values-");
    writeValidConfig(dir, { translucency: "frosted", onboardingCompleted: "yes" });

    const reader = createDesktopConfigFlagsReader(() => dir);
    assert.deepEqual(reader.readFlags(), {
      translucency: DEFAULT_TRANSLUCENCY,
      onboardingCompleted: false,
    });
  });

  test("falls back to defaults when config.json fails schema validation", () => {
    const invalidSchemaDir = createTempDir("spirit-config-flags-schema-");
    writeFileSync(
      path.join(invalidSchemaDir, "config.json"),
      JSON.stringify({ translucency: "off", onboardingCompleted: true }),
      "utf8",
    );
    const schemaReader = createDesktopConfigFlagsReader(() => invalidSchemaDir);
    assert.deepEqual(schemaReader.readFlags(), {
      translucency: DEFAULT_TRANSLUCENCY,
      onboardingCompleted: false,
    });
  });

  test("does not cache default flags when config.json fails validation", () => {
    const dir = createTempDir("spirit-config-flags-no-cache-invalid-");
    const filePath = path.join(dir, "config.json");
    const validPayload = JSON.stringify({
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [],
      translucency: "off",
      onboardingCompleted: true,
    });
    const invalidSameSizePayload = " ".repeat(validPayload.length);
    const fixedTime = new Date("2026-01-01T00:00:00.000Z");

    writeFileSync(filePath, invalidSameSizePayload, "utf8");
    utimesSync(filePath, fixedTime, fixedTime);

    const reader = createDesktopConfigFlagsReader(() => dir);
    assert.deepEqual(reader.readFlags(), {
      translucency: DEFAULT_TRANSLUCENCY,
      onboardingCompleted: false,
    });

    // Equal size and mtime make this replacement indistinguishable to the metadata cache.
    writeFileSync(filePath, validPayload, "utf8");
    utimesSync(filePath, fixedTime, fixedTime);
    assert.deepEqual(reader.readFlags(), {
      translucency: "off",
      onboardingCompleted: true,
    });
  });

  test("refreshes cached flags when config.json or dataDir changes", () => {
    const dirA = createTempDir("spirit-config-flags-dir-a-");
    const dirB = createTempDir("spirit-config-flags-dir-b-");
    writeValidConfig(dirA, { translucency: "off", onboardingCompleted: false });
    writeValidConfig(dirB, { translucency: "all", onboardingCompleted: true });

    let currentDir = dirA;
    const reader = createDesktopConfigFlagsReader(() => currentDir);
    assert.deepEqual(reader.readFlags(), { translucency: "off", onboardingCompleted: false });

    currentDir = dirB;
    assert.deepEqual(reader.readFlags(), { translucency: "all", onboardingCompleted: true });

    writeValidConfig(dirB, { translucency: "sidebar", onboardingCompleted: false });
    reader.invalidateCache();
    assert.deepEqual(reader.readFlags(), { translucency: "sidebar", onboardingCompleted: false });
  });

  test("seedFromConfig populates the stat-validated cache and formats bootstrap args", () => {
    const dir = createTempDir("spirit-config-flags-seed-");
    writeValidConfig(dir, { translucency: "sidebar", onboardingCompleted: true });

    const reader = createDesktopConfigFlagsReader(() => dir);
    const seeded = reader.seedFromConfig({ translucency: "sidebar", onboardingCompleted: true });
    assert.deepEqual(seeded, { translucency: "sidebar", onboardingCompleted: true });
    assert.deepEqual(reader.readFlags(), { translucency: "sidebar", onboardingCompleted: true });

    // Replacing config.json on disk still invalidates the seeded cache via stat change.
    writeValidConfig(dir, { translucency: "off", onboardingCompleted: false });
    const future = new Date(Date.now() + 5_000);
    utimesSync(path.join(dir, "config.json"), future, future);
    assert.deepEqual(reader.readFlags(), { translucency: "off", onboardingCompleted: false });

    assert.equal(
      formatDesktopBootstrapFlagsArg({
        translucency: "all",
        onboardingCompleted: true,
        osPrefersDark: false,
      }),
      "--spirit-bootstrap-flags=translucency=all&onboardingCompleted=1&osPrefersDark=0",
    );
  });
});

describe("desktop UI persistence file readers", () => {
  test("clamps and reads ui-layout-scale cache safely", () => {
    const dir = createTempDir("spirit-ui-scale-");
    const file = path.join(dir, "ui-layout-scale.json");
    assert.equal(readUiLayoutScaleFromFile(file), 1);

    writeFileSync(file, JSON.stringify({ scale: 1.5 }), "utf8");
    assert.equal(readUiLayoutScaleFromFile(file), 1.25);

    writeFileSync(file, "{bad", "utf8");
    assert.equal(readUiLayoutScaleFromFile(file), 1);
  });

  test("reads finite traffic-light coordinates and ignores malformed caches", () => {
    const dir = createTempDir("spirit-traffic-light-");
    const file = path.join(dir, "traffic-light-position.json");
    assert.equal(readTrafficLightPositionFromFile(file), undefined);

    writeFileSync(file, JSON.stringify({ x: 18, y: 14 }), "utf8");
    assert.deepEqual(readTrafficLightPositionFromFile(file), { x: 18, y: 14 });

    writeFileSync(file, JSON.stringify({ x: "18", y: 14 }), "utf8");
    assert.equal(readTrafficLightPositionFromFile(file), undefined);
  });
});
