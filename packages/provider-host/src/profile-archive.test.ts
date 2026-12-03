import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import type { ModelProfile } from "@spiritagent/provider";

import {
  computeCredentialFingerprint,
  listResolvedSubagentModelSelectors,
  ProviderModelArchive,
  resolveModelProfile,
} from "./profile-archive.js";

const SAMPLE_CHAT_MODEL: ModelProfile = {
  name: "model-alpha",
  displayName: "Model Alpha",
  capabilities: ["languageModel", "image"],
  contextLength: 128_000,
  outputLimit: 8_192,
  effort: { values: ["low", "high"], default: "low" },
};

const SAMPLE_IMAGE_GEN_MODEL: ModelProfile = {
  name: "model-paint",
  capabilities: ["imageGeneration"],
};

test("ProviderModelArchive persists, validates credential fingerprint, and checks TTL freshness", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-ph-archive-"));
  try {
    const archive = new ProviderModelArchive(dir);
    const fp1 = computeCredentialFingerprint({ apiKey: "secret-1", region: "us" });
    const fp2 = computeCredentialFingerprint({ apiKey: "secret-2", region: "us" });
    assert.notEqual(fp1, fp2);
    // Order-independent fingerprint
    assert.equal(fp1, computeCredentialFingerprint({ region: "us", apiKey: "secret-1" }));

    const written = await archive.write({
      instanceId: "demo-1",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 1_000_000,
      credentialFingerprint: fp1,
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL, SAMPLE_IMAGE_GEN_MODEL],
    });

    assert.equal(archive.isFresh(written, 1_059_999), true);
    assert.equal(archive.isFresh(written, 1_060_000), false);

    // Reading with matching fingerprint returns record; mismatched fingerprint invalidates it
    const match = await archive.read("demo-1", fp1);
    assert.equal(match?.models.length, 2);
    assert.equal(await archive.read("demo-1", fp2), undefined);

    await archive.delete("demo-1");
    assert.equal(await archive.read("demo-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveModelProfile enforces user -> archive -> describeModel -> unknown and marks delisted models", () => {
  const archiveRecord = {
    version: 1 as const,
    instanceId: "demo-1",
    extensionId: "built-in/demo",
    provider: "demo",
    fetchedAtUnixMs: 100,
    credentialFingerprint: "abc",
    ttlMs: 60_000,
    models: [SAMPLE_CHAT_MODEL],
  };

  // 1. Archive hit
  const fromCatalog = resolveModelProfile({
    modelEntry: { name: "model-alpha" },
    archiveRecord,
  });
  assert.equal(fromCatalog.profileSource, "catalog");
  assert.equal(fromCatalog.delisted, false);
  assert.equal(fromCatalog.profile?.contextLength, 128_000);

  // 2. User field-level override on top of archive
  const fromUser = resolveModelProfile({
    modelEntry: { name: "model-alpha", profile: { outputLimit: 16_384 } },
    archiveRecord,
  });
  assert.equal(fromUser.profileSource, "user");
  assert.equal(fromUser.profile?.contextLength, 128_000);
  assert.equal(fromUser.profile?.outputLimit, 16_384);

  // 3. Missing from non-empty archive => delisted; falls back to describeModel
  const fromDescribed = resolveModelProfile({
    modelEntry: { name: "legacy-model" },
    archiveRecord,
    describeModel: (name) =>
      name === "legacy-model"
        ? { name, capabilities: ["languageModel"], contextLength: 32_000 }
        : undefined,
  });
  assert.equal(fromDescribed.profileSource, "described");
  assert.equal(fromDescribed.delisted, true);
  assert.equal(fromDescribed.profile?.delisted, true);

  // 4. Completely unknown => explicit undefined profile
  const unknown = resolveModelProfile({
    modelEntry: { name: "mystery-model" },
    archiveRecord,
  });
  assert.equal(unknown.profile, undefined);
  assert.equal(unknown.profileSource, "unknown");
  assert.equal(unknown.delisted, true);
});

test("listResolvedSubagentModelSelectors excludes unknown, non-language, disabled, and unavailable models", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-ph-subagent-"));
  try {
    const archive = new ProviderModelArchive(dir);
    await archive.write({
      instanceId: "ready-inst",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: Date.now(),
      credentialFingerprint: "fp",
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL, SAMPLE_IMAGE_GEN_MODEL],
    });

    const selectors = await listResolvedSubagentModelSelectors(
      [
        {
          id: "ready-inst",
          enabled: true,
          status: "ready",
          models: [
            { name: "model-alpha" },
            { name: "model-paint" }, // imageGeneration only -> excluded
            { name: "unknown-model" }, // profile undefined -> excluded
            { name: "manual-chat", profile: { capabilities: ["languageModel"] } }, // user profile -> included
          ],
        },
        {
          id: "disabled-inst",
          enabled: false,
          models: [{ name: "m1", profile: { capabilities: ["languageModel"] } }],
        },
        {
          id: "unavail-inst",
          enabled: true,
          status: "unavailable",
          models: [{ name: "m2", profile: { capabilities: ["languageModel"] } }],
        },
      ],
      archive,
    );

    assert.deepEqual(selectors, ["ready-inst::manual-chat", "ready-inst::model-alpha"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
