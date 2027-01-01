import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import type { ModelProfile } from "@spiritagent/provider";

import {
  computeCredentialFingerprint,
  deepEqualJson,
  pickDefaultActiveModelName,
  ProviderModelArchive,
  resolveEffectiveProviderModel,
  resolveEffectiveProviderModels,
  resolveModelProfile,
} from "./profile-archive.js";
import { deferred } from "./test-helpers.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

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

    const [wrongFingerprint, wrongConfig, match, shared] = await Promise.all([
      archive.read("demo-1", fp2, "cfg-hash-1"),
      archive.read("demo-1", fp1, "cfg-hash-2"),
      archive.read("demo-1", fp1, "cfg-hash-1"),
      archive.read("demo-1", fp1),
    ]);
    assert.equal(wrongFingerprint, undefined);
    assert.equal(wrongConfig, undefined);
    assert.equal(match?.models.length, 2);
    assert.equal(shared, match);
    assert.equal(await archive.read("demo-1", fp1), match);
    assert.equal(await archive.read("demo-1", fp2, "cfg-hash-1"), undefined);
    assert.equal(await archive.read("demo-1", fp1, "cfg-hash-2"), undefined);

    await archive.write({
      instanceId: "demo-no-config-hash",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 1_000_000,
      credentialFingerprint: fp1,
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL],
    });
    assert.ok(await archive.read("demo-no-config-hash", fp1));
    assert.equal(await archive.read("demo-no-config-hash", fp1, "cfg-hash-1"), undefined);
    await archive.delete("demo-no-config-hash");

    await archive.delete("demo-1");
    assert.equal(await archive.read("demo-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a read of a replaced archive cannot join an older read or lose its cached snapshot", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-ph-replace-"));
  const entered = deferred();
  const resume = deferred();
  try {
    const archive = new ProviderModelArchive(dir);
    const initial = await archive.write({
      instanceId: "main",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 1_000_000,
      credentialFingerprint: "fixture",
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL],
    });
    const earlierModels = [null, SAMPLE_CHAT_MODEL];
    vi.mocked(readFile).mockImplementationOnce(async () => {
      entered.resolve();
      await resume.promise;
      return JSON.stringify({ ...initial, models: earlierModels });
    });
    const earlier = archive.read("main");
    await entered.promise;
    await new ProviderModelArchive(dir).write({ ...initial, models: [SAMPLE_BETA_MODEL] });
    const current = await archive.read("main");
    assert.deepEqual(current?.models, [SAMPLE_BETA_MODEL]);
    resume.resolve();
    const previous = await earlier;
    assert.ok(previous);
    assert.deepEqual(previous.models, earlierModels);
    const resolved = resolveEffectiveProviderModel(
      { entry: {}, archiveRecord: previous },
      SAMPLE_CHAT_MODEL.name,
    );
    assert.equal(resolved?.profile?.name, SAMPLE_CHAT_MODEL.name);
    assert.equal(await archive.read("main"), current);
  } finally {
    resume.resolve();
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveModelProfile enforces user override -> catalog -> manual base -> describeModel -> unknown", () => {
  const fromCatalog = resolveModelProfile({
    modelName: "model-alpha",
    catalogProfile: SAMPLE_CHAT_MODEL,
  });
  assert.equal(fromCatalog.profileSource, "catalog");
  assert.equal(fromCatalog.profile?.contextLength, 128_000);

  const fromUser = resolveModelProfile({
    modelName: "model-alpha",
    catalogProfile: SAMPLE_CHAT_MODEL,
    userOverride: { outputLimit: 16_384 },
  });
  assert.equal(fromUser.profileSource, "user");
  assert.equal(fromUser.profile?.contextLength, 128_000);
  assert.equal(fromUser.profile?.outputLimit, 16_384);

  const hybridCatalogWins = resolveModelProfile({
    modelName: "model-alpha",
    catalogProfile: SAMPLE_CHAT_MODEL,
    manualProfile: { capabilities: ["languageModel"], contextLength: 32_000 },
  });
  assert.equal(hybridCatalogWins.profileSource, "catalog");
  assert.equal(hybridCatalogWins.profile?.contextLength, 128_000);

  const fromManualOverDescribed = resolveModelProfile({
    modelName: "manual-m",
    manualProfile: { contextLength: 200_000 },
    describeModel: (name) => ({ name, capabilities: ["languageModel"], contextLength: 32_000 }),
  });
  assert.equal(fromManualOverDescribed.profileSource, "user");
  assert.equal(fromManualOverDescribed.profile?.capabilities.includes("languageModel"), true);
  assert.equal(fromManualOverDescribed.profile?.contextLength, 200_000);

  const fromDescribed = resolveModelProfile({
    modelName: "described-m",
    describeModel: (name) =>
      name === "described-m"
        ? { name, capabilities: ["languageModel"], contextLength: 32_000 }
        : undefined,
  });
  assert.equal(fromDescribed.profileSource, "described");
  assert.equal(fromDescribed.profile?.contextLength, 32_000);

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

  assert.deepEqual(
    effective.map((m) => m.name),
    ["model-alpha", "model-beta", "custom-only"],
  );

  const beta = effective.find((m) => m.name === "model-beta")!;
  assert.equal(beta.inCatalog, true);
  assert.equal(beta.isManual, true);
  assert.equal(beta.profile?.contextLength, 64_000);
  assert.equal(beta.preferences?.effort, "high");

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

  const nonMember = resolveEffectiveProviderModel(
    {
      entry: {},
      archiveRecord,
      describeModel: (name) => ({ name, capabilities: ["languageModel"] }),
    },
    "not-in-catalog",
  );
  assert.equal(nonMember, undefined);

  assert.equal(
    pickDefaultActiveModelName(
      [
        {
          name: "model-paint",
          isManual: false,
          profile: { ...SAMPLE_IMAGE_GEN_MODEL, source: "catalog" },
        },
        {
          name: "model-alpha",
          isManual: false,
          profile: { ...SAMPLE_CHAT_MODEL, source: "catalog" },
        },
      ],
      { capabilities: ["chat"], modelCapabilities: [{ id: "imageGeneration" }] },
    ),
    "model-alpha",
  );
});

test("initial selection skips input-only models and disconnected operations and allows manual chat", () => {
  const candidates = [
    {
      name: "input",
      isManual: false,
      profile: { name: "input", capabilities: ["image"], source: "catalog" as const },
    },
    {
      name: "model-paint",
      isManual: false,
      profile: { ...SAMPLE_IMAGE_GEN_MODEL, source: "catalog" as const },
    },
    { name: "custom", isManual: true, profile: undefined },
  ];
  assert.equal(pickDefaultActiveModelName(candidates, { capabilities: [] }), undefined);
  assert.equal(pickDefaultActiveModelName(candidates, { capabilities: ["chat"] }), "custom");
  assert.equal(
    pickDefaultActiveModelName(candidates, {
      capabilities: [],
      modelCapabilities: [{ id: "imageGeneration" }],
    }),
    "model-paint",
  );
});

test("ProviderModelArchive caches reads by stat, detects external writes/deletes, and freezes cached records", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-ph-archive-cache-"));
  try {
    const archive = new ProviderModelArchive(dir);
    await archive.write({
      instanceId: "cache-1",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 1_000_000,
      credentialFingerprint: "fp-1",
      configHash: "cfg-1",
      ttlMs: 60_000,
      models: [SAMPLE_CHAT_MODEL, SAMPLE_BETA_MODEL],
    });

    const first = await archive.read("cache-1", "fp-1", "cfg-1");
    const second = await archive.read("cache-1", "fp-1", "cfg-1");
    assert.ok(first);
    assert.equal(first, second);
    // Warm cache preserves exact instanceId check for untrimmed inputs
    assert.equal(await archive.read(" cache-1 ", "fp-1", "cfg-1"), undefined);
    assert.equal(Object.isFrozen(first), true);
    assert.equal(Object.isFrozen(first.models), true);
    assert.equal(Object.isFrozen(first.models[0]), true);
    assert.throws(() => {
      (first.models as ModelProfile[]).push(SAMPLE_IMAGE_GEN_MODEL);
    }, TypeError);
    assert.throws(() => {
      (first.models[0] as { contextLength?: number }).contextLength = 1;
    }, TypeError);

    // Indexed lookup via resolveEffectiveProviderModel resolves catalog models cleanly
    const resolved = resolveEffectiveProviderModel(
      { entry: {}, archiveRecord: first },
      "model-beta",
    );
    assert.equal(resolved?.inCatalog, true);
    assert.equal(resolved?.profile?.contextLength, 64_000);

    // External in-place overwrite on disk invalidates the stat-keyed cache
    const externalRecord = {
      version: 1,
      instanceId: "cache-1",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 2_000_000,
      credentialFingerprint: "fp-1",
      configHash: "cfg-1",
      ttlMs: 60_000,
      models: [{ ...SAMPLE_CHAT_MODEL, contextLength: 256_000 }],
    };
    await writeFile(archive.filePath("cache-1"), JSON.stringify(externalRecord), "utf8");

    const afterExternalWrite = await archive.read("cache-1", "fp-1", "cfg-1");
    assert.ok(afterExternalWrite);
    assert.notEqual(afterExternalWrite, first);
    assert.equal(afterExternalWrite.models.length, 1);
    assert.equal(afterExternalWrite.models[0]?.contextLength, 256_000);

    // archive.write invalidates previous cached record
    await archive.write({
      instanceId: "cache-1",
      extensionId: "built-in/demo",
      provider: "demo",
      fetchedAtUnixMs: 3_000_000,
      credentialFingerprint: "fp-1",
      configHash: "cfg-1",
      ttlMs: 60_000,
      models: [SAMPLE_IMAGE_GEN_MODEL],
    });
    const afterWrite = await archive.read("cache-1", "fp-1", "cfg-1");
    assert.equal(afterWrite?.models[0]?.name, "model-paint");

    // External deletion clears cached entry
    await rm(archive.filePath("cache-1"), { force: true });
    assert.equal(await archive.read("cache-1", "fp-1", "cfg-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("deepEqualJson matches canonicalJson semantics across edge cases", () => {
  assert.equal(deepEqualJson(null, null), true);
  assert.equal(deepEqualJson(null, {}), false);
  assert.equal(deepEqualJson([1, 2], { 0: 1, 1: 2 }), false);
  assert.equal(deepEqualJson(Number.NaN, Number.NaN), true);
  assert.equal(deepEqualJson(Number.NaN, null), false);
  assert.equal(deepEqualJson(0, -0), true);
  assert.equal(deepEqualJson({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(deepEqualJson({ a: 1, b: undefined }, { a: 1 }), true);
  assert.equal(deepEqualJson({ a: 1 }, { a: 1, b: undefined }), true);
  assert.equal(deepEqualJson({ a: 1 }, { a: undefined }), false);
  assert.equal(deepEqualJson({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(deepEqualJson({ a: [1, { x: true, y: undefined }] }, { a: [1, { x: true }] }), true);
  assert.equal(deepEqualJson({ a: [1, 2] }, { a: [2, 1] }), false);
  assert.equal(deepEqualJson({ toString: "safe" }, { toString: "safe" }), true);
  assert.equal(deepEqualJson({ toString: "safe" }, {}), false);
  assert.equal(deepEqualJson({}, { constructor: "x" }), false);
});

test("a harness exposes model effort independently of stored session permissions", () => {
  const archiveRecord = {
    version: 1 as const,
    instanceId: "demo-1",
    extensionId: "built-in/demo",
    provider: "demo",
    fetchedAtUnixMs: 1_000_000,
    credentialFingerprint: "fp-1",
    ttlMs: 60_000,
    models: [{ ...SAMPLE_CHAT_MODEL, modes: ["auto"] }],
  };
  const entry = {
    modelPreferences: { [SAMPLE_CHAT_MODEL.name]: { mode: "auto", effort: "high" as const } },
  };
  const [model] = resolveEffectiveProviderModels({ entry, archiveRecord, harness: true });
  assert.deepEqual(model?.preferences, { effort: "high" });
  assert.deepEqual(model?.profile, { ...SAMPLE_CHAT_MODEL, source: "catalog" });
  assert.deepEqual(
    resolveEffectiveProviderModel({ entry, archiveRecord }, SAMPLE_CHAT_MODEL.name)?.profile?.modes,
    ["auto"],
  );
});
