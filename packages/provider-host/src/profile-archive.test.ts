import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import type { ModelProfile } from "@spiritagent/provider";

import {
  computeCredentialFingerprint,
  listResolvedSubagentModelSelectors,
  pickDefaultActiveModelName,
  ProviderModelArchive,
  resolveEffectiveProviderModel,
  resolveEffectiveProviderModels,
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

const SAMPLE_BETA_MODEL: ModelProfile = {
  name: "model-beta",
  displayName: "Model Beta",
  capabilities: ["languageModel"],
  contextLength: 64_000,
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
      configHash: "cfg-hash-1",
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL, SAMPLE_IMAGE_GEN_MODEL],
    });

    assert.equal(archive.isFresh(written, 1_059_999), true);
    assert.equal(archive.isFresh(written, 1_060_000), false);

    // Reading with matching fingerprint/configHash returns record; mismatches invalidate it
    const match = await archive.read("demo-1", fp1, "cfg-hash-1");
    assert.equal(match?.models.length, 2);
    assert.deepEqual(await archive.read("demo-1", fp1), match);
    assert.equal(await archive.read("demo-1", fp2, "cfg-hash-1"), undefined);
    assert.equal(await archive.read("demo-1", fp1, "cfg-hash-2"), undefined);

    // Archive without configHash is treated as a cache miss when expectedConfigHash is supplied
    await archive.write({
      instanceId: "demo-legacy",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 1_000_000,
      credentialFingerprint: fp1,
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL],
    });
    assert.ok(await archive.read("demo-legacy", fp1));
    assert.equal(await archive.read("demo-legacy", fp1, "cfg-hash-1"), undefined);
    await archive.delete("demo-legacy");

    await archive.delete("demo-1");
    assert.equal(await archive.read("demo-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveModelProfile enforces user override -> catalog -> manual base -> describeModel -> unknown", () => {
  // 1. Catalog hit
  const fromCatalog = resolveModelProfile({
    modelName: "model-alpha",
    catalogProfile: SAMPLE_CHAT_MODEL,
  });
  assert.equal(fromCatalog.profileSource, "catalog");
  assert.equal(fromCatalog.profile?.contextLength, 128_000);

  // 2. User field-level override on top of catalog
  const fromUser = resolveModelProfile({
    modelName: "model-alpha",
    catalogProfile: SAMPLE_CHAT_MODEL,
    userOverride: { outputLimit: 16_384 },
  });
  assert.equal(fromUser.profileSource, "user");
  assert.equal(fromUser.profile?.contextLength, 128_000);
  assert.equal(fromUser.profile?.outputLimit, 16_384);

  // 3. Hybrid overlap: catalog facts win over manual base, while user override still wins on top
  const hybridCatalogWins = resolveModelProfile({
    modelName: "model-alpha",
    catalogProfile: SAMPLE_CHAT_MODEL,
    manualProfile: { capabilities: ["languageModel"], contextLength: 32_000 },
  });
  assert.equal(hybridCatalogWins.profileSource, "catalog");
  assert.equal(hybridCatalogWins.profile?.contextLength, 128_000);

  // 4. Manual-only merges manualProfile over describeModel
  const fromManualOverDescribed = resolveModelProfile({
    modelName: "manual-m",
    manualProfile: { contextLength: 200_000 },
    describeModel: (name) => ({ name, capabilities: ["languageModel"], contextLength: 32_000 }),
  });
  assert.equal(fromManualOverDescribed.profileSource, "user");
  assert.equal(fromManualOverDescribed.profile?.capabilities.includes("languageModel"), true);
  assert.equal(fromManualOverDescribed.profile?.contextLength, 200_000);

  // 5. Manual-only with describeModel fallback
  const fromDescribed = resolveModelProfile({
    modelName: "described-m",
    describeModel: (name) =>
      name === "described-m"
        ? { name, capabilities: ["languageModel"], contextLength: 32_000 }
        : undefined,
  });
  assert.equal(fromDescribed.profileSource, "described");
  assert.equal(fromDescribed.profile?.contextLength, 32_000);

  // 6. Completely unknown => explicit undefined profile
  const unknown = resolveModelProfile({ modelName: "mystery-model" });
  assert.equal(unknown.profile, undefined);
  assert.equal(unknown.profileSource, "unknown");
});

test("resolveModelProfile preserves manualProfile fields when described is absent and capabilities come from userOverride", () => {
  const resolved = resolveModelProfile({
    modelName: "custom-model",
    manualProfile: {
      contextLength: 200_000,
      outputLimit: 8_192,
      displayName: "Custom Model",
    },
    userOverride: {
      capabilities: ["languageModel", "image"],
      outputLimit: 16_384,
      contextLength: undefined,
    } as unknown as NonNullable<Parameters<typeof resolveModelProfile>[0]["userOverride"]>,
  });

  assert.equal(resolved.profileSource, "user");
  assert.ok(resolved.profile);
  assert.deepEqual(resolved.profile.capabilities, ["languageModel", "image"]);
  assert.equal(resolved.profile.contextLength, 200_000);
  assert.equal(resolved.profile.outputLimit, 16_384);
  assert.equal(resolved.profile.displayName, "Custom Model");
});

test("resolveEffectiveProviderModels merges catalog + manual + preferences without letting preferences grant membership", () => {
  const archiveRecord = {
    version: 1 as const,
    instanceId: "hybrid-1",
    extensionId: "built-in/hybrid",
    provider: "hybrid",
    fetchedAtUnixMs: 100,
    credentialFingerprint: "abc",
    ttlMs: 60_000,
    models: [SAMPLE_CHAT_MODEL, SAMPLE_BETA_MODEL],
  };

  const effective = resolveEffectiveProviderModels({
    entry: {
      manualModels: [
        { name: "model-beta", profile: { capabilities: ["languageModel"], contextLength: 16_000 } },
        {
          name: "custom-only",
          profile: { capabilities: ["languageModel"], contextLength: 32_000 },
        },
      ],
      modelPreferences: {
        "model-beta": { effort: "high" },
        "removed-upstream-model": { effort: "medium" },
      },
    },
    archiveRecord,
  });

  // Preferences for removed-upstream-model MUST NOT resurrect it into effective models
  assert.deepEqual(
    effective.map((m) => m.name),
    ["model-alpha", "model-beta", "custom-only"],
  );

  // Hybrid overlap: catalog facts win while preserving isManual: true and user preference
  const beta = effective.find((m) => m.name === "model-beta")!;
  assert.equal(beta.inCatalog, true);
  assert.equal(beta.isManual, true);
  assert.equal(beta.profile?.contextLength, 64_000);
  assert.equal(beta.preferences?.effort, "high");

  // Manual-only appended after catalog in declaration order
  const customOnly = effective.find((m) => m.name === "custom-only")!;
  assert.equal(customOnly.inCatalog, false);
  assert.equal(customOnly.isManual, true);
  assert.equal(customOnly.profile?.contextLength, 32_000);

  // When catalog later removes model-beta, it remains as manual with its manual base and preserved preferences
  const afterCatalogDrop = resolveEffectiveProviderModels({
    entry: {
      manualModels: [
        { name: "model-beta", profile: { capabilities: ["languageModel"], contextLength: 16_000 } },
        {
          name: "custom-only",
          profile: { capabilities: ["languageModel"], contextLength: 32_000 },
        },
      ],
      modelPreferences: {
        "model-beta": { effort: "high" },
        "removed-upstream-model": { effort: "medium" },
      },
    },
    archiveRecord: { ...archiveRecord, models: [SAMPLE_CHAT_MODEL] },
  });
  assert.deepEqual(
    afterCatalogDrop.map((m) => m.name),
    ["model-alpha", "model-beta", "custom-only"],
  );
  const betaManual = afterCatalogDrop.find((m) => m.name === "model-beta")!;
  assert.equal(betaManual.inCatalog, false);
  assert.equal(betaManual.isManual, true);
  assert.equal(betaManual.profile?.contextLength, 16_000);
  assert.equal(betaManual.preferences?.effort, "high");

  // describeModel never grants membership on its own
  const nonMember = resolveEffectiveProviderModel(
    {
      entry: {},
      archiveRecord,
      describeModel: (name) => ({ name, capabilities: ["languageModel"] }),
    },
    "not-in-catalog",
  );
  assert.equal(nonMember, undefined);

  // pickDefaultActiveModelName prefers languageModel over imageGeneration
  assert.equal(
    pickDefaultActiveModelName([
      { name: "model-paint", profile: { ...SAMPLE_IMAGE_GEN_MODEL, source: "catalog" } },
      { name: "model-alpha", profile: { ...SAMPLE_CHAT_MODEL, source: "catalog" } },
    ]),
    "model-alpha",
  );
});

test("listResolvedSubagentModelSelectors filters inspected profiles and excludes unknown, non-language, uncredentialed, disabled, and unavailable models", () => {
  const selectors = listResolvedSubagentModelSelectors([
    {
      id: "ready-inst",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      models: [
        { name: "model-alpha", profile: { capabilities: ["languageModel", "image"] } },
        { name: "model-paint", profile: { capabilities: ["imageGeneration"] } },
        { name: "unknown-model", profile: undefined },
        { name: "manual-chat", profile: { capabilities: ["languageModel"] } },
      ],
    },
    {
      id: "missing-creds-inst",
      enabled: true,
      status: "ready",
      credentialsConfigured: false,
      models: [{ name: "m0", profile: { capabilities: ["languageModel"] } }],
    },
    {
      id: "disabled-inst",
      enabled: false,
      status: "unavailable",
      credentialsConfigured: true,
      models: [{ name: "m1", profile: { capabilities: ["languageModel"] } }],
    },
    {
      id: "unavail-inst",
      enabled: true,
      status: "unavailable",
      credentialsConfigured: true,
      models: [{ name: "m2", profile: { capabilities: ["languageModel"] } }],
    },
  ]);

  assert.deepEqual(selectors, ["ready-inst::manual-chat", "ready-inst::model-alpha"]);
});
