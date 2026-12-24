import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  evaluateProviderModelReadiness,
  type ProviderModelReadinessInput,
  type ResolvedModelCapability,
} from "./provider-readiness.js";

const model = { providerId: "studio", name: "studio-pro" };
const instance: ProviderModelReadinessInput = {
  id: model.providerId,
  enabled: true,
  status: "ready",
  credentialsConfigured: true,
  contribution: { capabilities: ["chat"] },
  models: [{ name: model.name, isManual: true, profile: undefined }],
};

describe("provider model readiness contract", () => {
  it("returns the matched instance and model after trimming the reference", () => {
    assert.deepEqual(
      evaluateProviderModelReadiness([instance], { providerId: " studio ", name: " studio-pro " }),
      { ready: true, instanceId: "studio", modelName: "studio-pro" },
    );
  });

  it("distinguishes incomplete references, missing providers and missing models", () => {
    for (const [ref, reason] of [
      [undefined, "empty-model-ref"],
      [{ ...model, name: " " }, "empty-model-ref"],
      [{ ...model, providerId: "other" }, "instance-missing"],
      [{ ...model, name: "other" }, "model-missing"],
    ] as const) {
      assert.deepEqual(evaluateProviderModelReadiness([instance], ref), { ready: false, reason });
    }
  });

  it("permits an unprofiled model only for a manual chat endpoint", () => {
    const unknown = { name: model.name, isManual: false, profile: undefined };
    for (const candidate of [
      { ...instance, models: [unknown] },
      { ...instance, contribution: { capabilities: [] } },
    ]) {
      assert.deepEqual(evaluateProviderModelReadiness([candidate], model), {
        ready: false,
        reason: "model-unsupported",
      });
    }
  });

  it("requires an enabled operation for generation-only models and retains mixed chat models", () => {
    const render: ResolvedModelCapability = {
      id: "render",
      extensionId: "personal/studio-render",
      displayName: "Render",
      description: "Render an image.",
      tool: { server: "studio", name: "render" },
      output: "image",
      headlines: { "en-US": { default: "Render" } },
    };
    const check = (capabilities: string[], modelCapabilities: ResolvedModelCapability[]) => {
      const profile = { name: model.name, capabilities, source: "user" as const };
      const models = [{ name: model.name, isManual: true, profile }];
      return evaluateProviderModelReadiness([{ ...instance, models, modelCapabilities }], model);
    };
    const unsupported = { ready: false, reason: "model-unsupported" };
    assert.deepEqual(check([], []), unsupported);
    assert.deepEqual(check([render.id], []), unsupported);
    assert.deepEqual(check(["image"], [render]), unsupported);
    assert.equal(check(["languageModel", render.id], []).ready, true);
    assert.equal(check([render.id], [render]).ready, true);
  });

  it("distinguishes disabled instances and activation failures from missing credentials", () => {
    const check = (overrides: Partial<ProviderModelReadinessInput>) =>
      evaluateProviderModelReadiness([{ ...instance, ...overrides }], model);

    assert.deepEqual(check({ enabled: false, status: "unavailable" }), {
      ready: false,
      reason: "instance-disabled",
      unavailableReason: "instance-disabled",
    });
    const failure = {
      unavailableReason: "activation-failed",
      unavailableDetail: "Extension failed to load",
    } as const;
    assert.deepEqual(check({ status: "unavailable", ...failure }), {
      ready: false,
      reason: "instance-unavailable",
      ...failure,
    });
    assert.deepEqual(check({ credentialsConfigured: false }), {
      ready: false,
      reason: "credentials-missing",
    });
  });
});
