import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  evaluateProviderModelReadiness,
  isProviderModelReady,
  type ProviderModelReadinessInput,
} from "./provider-readiness.js";

function makeInstance(
  overrides: Partial<ProviderModelReadinessInput> = {},
): ProviderModelReadinessInput {
  return {
    id: "studio",
    enabled: true,
    status: "ready",
    credentialsConfigured: true,
    models: [{ name: "studio-pro" }],
    ...overrides,
  };
}

describe("provider model readiness contract", () => {
  it("accepts enabled ready instances with configured credentials and a matching model", () => {
    const instances = [makeInstance()];
    assert.deepEqual(
      evaluateProviderModelReadiness(instances, { providerId: "studio", name: "studio-pro" }),
      {
        ready: true,
        instanceId: "studio",
        modelName: "studio-pro",
      },
    );
    assert.equal(
      isProviderModelReady(instances, { providerId: "studio", name: "studio-pro" }),
      true,
    );
  });

  it("rejects empty model references, missing instances, and missing models", () => {
    const instances = [makeInstance()];
    assert.deepEqual(evaluateProviderModelReadiness(instances, undefined), {
      ready: false,
      reason: "empty-model-ref",
    });
    assert.deepEqual(evaluateProviderModelReadiness(instances, { providerId: "", name: "" }), {
      ready: false,
      reason: "empty-model-ref",
    });
    assert.deepEqual(
      evaluateProviderModelReadiness(instances, { providerId: "other", name: "studio-pro" }),
      {
        ready: false,
        reason: "instance-missing",
      },
    );
    assert.deepEqual(
      evaluateProviderModelReadiness(instances, { providerId: "studio", name: "missing-model" }),
      {
        ready: false,
        reason: "model-missing",
      },
    );
  });

  it("rejects disabled instances, unavailable instances, and missing required credentials", () => {
    assert.deepEqual(
      evaluateProviderModelReadiness([makeInstance({ enabled: false, status: "unavailable" })], {
        providerId: "studio",
        name: "studio-pro",
      }),
      {
        ready: false,
        reason: "instance-disabled",
        unavailableReason: "instance-disabled",
      },
    );

    assert.deepEqual(
      evaluateProviderModelReadiness(
        [
          makeInstance({
            status: "unavailable",
            unavailableReason: "activation-failed",
            unavailableDetail: "Extension failed to load",
          }),
        ],
        { providerId: "studio", name: "studio-pro" },
      ),
      {
        ready: false,
        reason: "instance-unavailable",
        unavailableReason: "activation-failed",
        unavailableDetail: "Extension failed to load",
      },
    );

    assert.deepEqual(
      evaluateProviderModelReadiness([makeInstance({ credentialsConfigured: false })], {
        providerId: "studio",
        name: "studio-pro",
      }),
      {
        ready: false,
        reason: "credentials-missing",
      },
    );
    assert.equal(
      isProviderModelReady([makeInstance({ credentialsConfigured: false })], {
        providerId: "studio",
        name: "studio-pro",
      }),
      false,
    );
  });
});
