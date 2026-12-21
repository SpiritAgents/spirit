import assert from "node:assert/strict";
import { test } from "vitest";

import { ProviderContractError } from "@spiritagent/provider";
import { ServerRpcError } from "@spiritagent/server/client";

import { mapSessionSetupError } from "../src/transport/map-setup-error.js";

test("mapSessionSetupError maps missing credentials and invalid configuration to authRequired", () => {
  const err = mapSessionSetupError(
    new Error('No API key found for model "synth-alpha". Run --setup again.'),
  );
  assert.equal(err.code, -32000);
  const invalidConfigErr = mapSessionSetupError(
    new Error("Invalid configuration: Expected schemaVersion 1."),
  );
  assert.equal(invalidConfigErr.code, -32000);
});

test("mapSessionSetupError maps ServerRpcError ProviderInstanceUnavailableError to authRequired with structured data", () => {
  const err = mapSessionSetupError(
    new ServerRpcError(
      'Provider instance "studio" is unavailable (extension-missing): Extension "built-in/studio" is not installed.',
      undefined,
      {
        name: "ProviderInstanceUnavailableError",
        instanceId: "studio",
        reason: "extension-missing",
        detail: 'Extension "built-in/studio" is not installed.',
      },
    ),
  );
  assert.equal(err.code, -32000);
  assert.match(err.message, /Provider instance "studio" is unavailable/);
  assert.deepEqual(err.data, {
    reason: "extension-missing",
    instanceId: "studio",
    detail: 'Extension "built-in/studio" is not installed.',
  });
});

test("mapSessionSetupError maps ServerRpcError ProviderModelNotFoundError to authRequired with structured data", () => {
  const err = mapSessionSetupError(
    new ServerRpcError(
      'Model "removed-model" is not configured on provider instance "studio".',
      undefined,
      {
        name: "ProviderModelNotFoundError",
        instanceId: "studio",
        modelName: "removed-model",
      },
    ),
  );
  assert.equal(err.code, -32000);
  assert.match(err.message, /Model "removed-model" is not configured/);
  assert.deepEqual(err.data, {
    reason: "model-not-found",
    instanceId: "studio",
    modelName: "removed-model",
  });
});

test("direct and remote auth errors require login, while server failures stay internal", () => {
  for (const kind of ["auth", "server"] as const) {
    const retryable = kind === "server";
    const expected = kind === "auth" ? -32000 : -32603;
    const message = "Provider rejected request";
    const direct = new ProviderContractError({ kind, retryable, message });
    const remote = new ServerRpcError(message, undefined, {
      name: "ProviderContractError",
      kind,
      retryable,
    });
    for (const error of [direct, remote]) {
      const mapped = mapSessionSetupError(error);
      assert.equal(mapped.code, expected);
      if (kind === "auth") assert.deepEqual(mapped.data, { reason: "provider-auth-error" });
    }
  }
  assert.equal(mapSessionSetupError(new Error("Unexpected failure")).code, -32603);
});
