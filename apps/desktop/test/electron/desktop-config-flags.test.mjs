import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, test } from "vitest";

import { DEFAULT_TRANSLUCENCY } from "@spiritagent/api/lib/translucency";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";

import {
  clampUiLayoutScaleValue,
  createDesktopConfigFlagsReader,
  readTrafficLightPositionFromFile,
  readUiLayoutScaleFromFile,
} from "../../electron/desktop-config-flags.ts";

const tempDirs = [];

function createTempDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("desktop config flags reader", () => {
  test("returns defaults when config.json is missing", () => {
    const dir = createTempDir("spirit-config-flags-missing-");
    const reader = createDesktopConfigFlagsReader(() => dir);

    assert.deepEqual(reader.readFlags(), {
      translucency: DEFAULT_TRANSLUCENCY,
      onboardingCompleted: false,
    });
    assert.equal(reader.readTranslucency(), DEFAULT_TRANSLUCENCY);
    assert.equal(reader.readOnboardingCompleted(), false);
  });

  test("reads valid translucency and onboardingCompleted via @spiritagent/config", () => {
    const dir = createTempDir("spirit-config-flags-valid-");
    writeValidConfig(dir, { translucency: "sidebar", onboardingCompleted: true });

    const reader = createDesktopConfigFlagsReader(() => dir);
    assert.deepEqual(reader.readFlags(), {
      translucency: "sidebar",
      onboardingCompleted: true,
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

  test("falls back to defaults when config.json fails schema validation or JSON parse", () => {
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

    const brokenJsonDir = createTempDir("spirit-config-flags-broken-");
    writeFileSync(path.join(brokenJsonDir, "config.json"), "{not-json", "utf8");
    const brokenReader = createDesktopConfigFlagsReader(() => brokenJsonDir);
    assert.deepEqual(brokenReader.readFlags(), {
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

    // Replace with a valid config having the exact same size and mtime; cache must not stick.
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
});

describe("desktop UI persistence file readers", () => {
  test("clamps and reads ui-layout-scale cache safely", () => {
    assert.equal(clampUiLayoutScaleValue(0.5), 0.8);
    assert.equal(clampUiLayoutScaleValue(1.1), 1.1);
    assert.equal(clampUiLayoutScaleValue(2.5), 1.25);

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
