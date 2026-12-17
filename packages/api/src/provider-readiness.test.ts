import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  evaluateProviderModelReadiness,
  type ProviderModelReadinessInput,
} from "./provider-readiness.js";

const model = { providerId: "studio", name: "studio-pro" };
const instance: ProviderModelReadinessInput = {
  id: model.providerId,
  enabled: true,
  status: "ready",
  credentialsConfigured: true,
  models: [{ name: model.name }],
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
