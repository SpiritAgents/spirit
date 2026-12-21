import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  clearEvalProviderCache,
  computeRoundCostUsd,
  EVAL_MODELS,
  resolveEvalProvider,
  resolveModelSpec,
} from "./models.js";
import type { EvalModelSpec } from "./types.js";

describe("models", () => {
  it("resolves catalog models and allows effort overrides", () => {
    const first = EVAL_MODELS[0];
    expect(first).toBeDefined();
    if (!first) return;

    const direct = resolveModelSpec(first.id);
    expect(direct.id).toBe(first.id);
    expect(direct.providerId).toBe(first.providerId);

    const inline = resolveModelSpec(`${first.id}@low`);
    expect(inline.effort).toBe("low");

    const overridden = resolveModelSpec(`${first.id}@low`, { effortOverride: "medium" });
    expect(overridden.effort).toBe("medium");
  });

  it("parses ad-hoc provider:model[@effort] selectors", () => {
    const spec = resolveModelSpec("acme-provider:model-alpha@medium");
    expect(spec.id).toBe("acme-provider:model-alpha");
    expect(spec.providerId).toBe("acme-provider");
    expect(spec.modelName).toBe("model-alpha");
    expect(spec.apiKeyEnv).toBe("ACME_PROVIDER_API_KEY");
    expect(spec.effort).toBe("medium");
    expect(spec.shortLabel).toBe("model-alpha");
  });

  it("resolves a provider by its contribution ID independently of its extension name and directory", () => {
    using repo = mkdtempDisposableSync(path.join(tmpdir(), "eval-models-"));
    const directory = path.join(repo.path, "extensions", "providers", "bundle");
    mkdirSync(directory, { recursive: true });
    const properties = { webSearchEnabled: { type: "boolean" } };
    const providers = [
      { id: "other" },
      {
        id: "sample",
        credentialSlots: [{ key: "apiKey", envHint: "SAMPLE_TOKEN" }],
        configSchema: { properties },
      },
    ];
    writeFileSync(
      path.join(directory, "spirit-extension.json"),
      JSON.stringify({
        sourceId: "built-in",
        name: "sample-provider",
        manifest: { contributes: { providers } },
      }),
    );

    const model = resolveModelSpec("sample:model-alpha", { repoRoot: repo.path });
    expect(model.apiKeyEnv).toBe("SAMPLE_TOKEN");
    expect(resolveEvalProvider(repo.path, model.providerId)).toMatchObject({
      extensionId: "built-in/sample-provider",
      configProperties: properties,
    });
    // Cached lookup returns an equivalent defensive copy and misses return undefined
    const cachedHit = resolveEvalProvider(repo.path, "sample");
    expect(cachedHit).toMatchObject({
      extensionId: "built-in/sample-provider",
      apiKeyEnv: "SAMPLE_TOKEN",
    });
    expect(resolveEvalProvider(repo.path, "unknown-provider")).toBeUndefined();
    clearEvalProviderCache();
  });

  it("throws on unknown non-provider selector", () => {
    expect(() => resolveModelSpec("nonexistent-model")).toThrow(/Unknown model/);
  });

  it("computes normal, cached, and long-context round costs accurately", () => {
    const model: EvalModelSpec = {
      id: "synthetic/model-a",
      providerId: "synthetic",
      apiKeyEnv: "SYNTHETIC_API_KEY",
      label: "Synthetic A",
      shortLabel: "Syn A",
      color: "#2563EB",
      pricing: {
        input: 10 / 1_000_000,
        output: 20 / 1_000_000,
        cacheRead: 1 / 1_000_000,
        cacheWrite: 0,
        longContextThreshold: 100_000,
        longContextInput: 20 / 1_000_000,
        longContextOutput: 40 / 1_000_000,
        longContextCacheRead: 2 / 1_000_000,
      },
    };

    // 10k input (4k cached -> 6k uncached @ $10/M = $0.06, 4k cached @ $1/M = $0.004), 1k output @ $20/M = $0.02 -> $0.084
    const normalCost = computeRoundCostUsd(model, {
      inputTokens: 10_000,
      cachedInputTokens: 4_000,
      outputTokens: 1_000,
    });
    expect(normalCost).toBeCloseTo(0.084, 6);

    // 120k input (>= 100k threshold): 20k cached @ $2/M = $0.04, 100k uncached @ $20/M = $2.00, 1k output @ $40/M = $0.04 -> $2.08
    const longCost = computeRoundCostUsd(model, {
      inputTokens: 120_000,
      cachedInputTokens: 20_000,
      outputTokens: 1_000,
    });
    expect(longCost).toBeCloseTo(2.08, 6);
  });
});
