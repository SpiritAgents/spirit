import assert from "node:assert/strict";
import { test } from "vitest";

import { ProviderContractError } from "@spiritagent/provider";
import { ServerRpcError } from "@spiritagent/server/client";

import { mapSessionSetupError } from "../src/transport/map-setup-error.js";

test("mapSessionSetupError maps missing credentials to authRequired", () => {
  const err = mapSessionSetupError(
    new Error('No API key found for model "synth-alpha". Run --setup again.'),
  );
  assert.equal(err.code, -32000);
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

test("mapSessionSetupError maps ServerRpcError ProviderContractError auth errors to authRequired and non-auth to internalError", () => {
  const authErr = mapSessionSetupError(
    new ServerRpcError("Token expired or invalid.", undefined, {
      name: "ProviderContractError",
      kind: "auth",
      retryable: false,
    }),
  );
  assert.equal(authErr.code, -32000);
  assert.match(authErr.message, /Token expired or invalid/);

  const serverErr = mapSessionSetupError(
    new ServerRpcError("Upstream 503.", undefined, {
      name: "ProviderContractError",
      kind: "server",
      retryable: true,
    }),
  );
  assert.equal(serverErr.code, -32603);
});

test("mapSessionSetupError maps direct ProviderContractError auth errors to authRequired and non-auth to internalError", () => {
  const authErr = mapSessionSetupError(
    new ProviderContractError({
      kind: "auth",
      retryable: false,
      message: "Token expired or invalid.",
    }),
  );
  assert.equal(authErr.code, -32000);
  assert.match(authErr.message, /Token expired or invalid/);

  const serverErr = mapSessionSetupError(
    new ProviderContractError({
      kind: "server",
      retryable: true,
      message: "Upstream 503.",
    }),
  );
  assert.equal(serverErr.code, -32603);
});

test("mapSessionSetupError maps unexpected failures to internalError", () => {
  const err = mapSessionSetupError(new Error("Unexpected runtime failure"));
  assert.equal(err.code, -32603);
});
