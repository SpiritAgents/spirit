import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

import { AuthState, createAuthState } from "../src/auth/auth-state.js";
import { buildAuthMethods, buildTerminalAuthMethod } from "../src/auth/build-auth-methods.js";
import { TERMINAL_AUTH_ARGS, TERMINAL_AUTH_METHOD_ID } from "../src/auth/constants.js";
import {
  canCreateSessionAsync,
  createInitialAuthStateAsync,
  hasResolvableCredentialsAsync,
  isProviderInstancesResponseReady,
} from "../src/auth/session-auth.js";
import { loadBaseConfig } from "../src/config.js";
import { validateConnectFormField, validateModelName } from "../src/setup/provider-wizard.js";
import { createDaemonTestFixture } from "./fixtures/daemon-fixture.js";
import { customFixtureProvider, v1ConfigFixture } from "./fixtures/v1-config.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

test("buildTerminalAuthMethod declares terminal setup args", () => {
  const method = buildTerminalAuthMethod();
  assert.equal(method.id, TERMINAL_AUTH_METHOD_ID);
  assert.equal((method as { type?: string }).type, "terminal");
  assert.deepEqual((method as { args?: string[] }).args, [...TERMINAL_AUTH_ARGS]);
});

test("buildAuthMethods returns a non-empty terminal method list", () => {
  const methods = buildAuthMethods();
  assert.equal(methods.length, 1);
  assert.equal((methods[0] as { type?: string }).type, "terminal");
});

test("AuthState pre-authenticates when constructed with true", () => {
  const state = createAuthState(true);
  assert.equal(state.isAuthenticated(), true);
  state.logout();
  assert.equal(state.isAuthenticated(), false);
});

test("isProviderInstancesResponseReady requires enabled, ready, and credentialsConfigured", () => {
  assert.equal(isProviderInstancesResponseReady(undefined), false);
  assert.equal(isProviderInstancesResponseReady({ instances: [] }), false);
  assert.equal(
    isProviderInstancesResponseReady({
      activeModel: { providerId: "fixture", name: "m1" },
      instances: [
        {
          id: "fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          enabled: true,
          status: "ready",
          credentialsConfigured: false,
          configErrors: [],
          models: [
            {
              name: "m1",
              selection: { name: "m1" },
              profile: undefined,
              profileSource: "unknown",
              delisted: false,
            },
          ],
        },
      ],
    }),
    false,
  );
  assert.equal(
    isProviderInstancesResponseReady({
      activeModel: { providerId: "fixture", name: "m1" },
      instances: [
        {
          id: "fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          enabled: true,
          status: "ready",
          credentialsConfigured: true,
          configErrors: [],
          models: [
            {
              name: "m1",
              selection: { name: "m1" },
              profile: undefined,
              profileSource: "unknown",
              delisted: false,
            },
          ],
        },
      ],
    }),
    true,
  );
});

test("logout allows authenticate to restore session creation via Spirit Server daemon", async () => {
  const fixture = await createDaemonTestFixture({
    configJson: v1ConfigFixture({
      providers: [
        customFixtureProvider([
          { name: "fixture-model", profile: { capabilities: ["languageModel"] } },
        ]),
      ],
      activeModel: { providerId: "fixture", name: "fixture-model" },
    }),
  });
  cleanups.push(() => fixture.dispose());
  const daemon = fixture.createConnection("auth-test-1");

  const authState = await createInitialAuthStateAsync(fixture.config, daemon);
  assert.equal(authState.isAuthenticated(), true);
  assert.equal(await canCreateSessionAsync(fixture.config, authState, daemon), true);

  authState.logout();
  assert.equal(await canCreateSessionAsync(fixture.config, authState, daemon), false);

  authState.markAuthenticated();
  assert.equal(await canCreateSessionAsync(fixture.config, authState, daemon), true);
});

test("canCreateSessionAsync requires authenticate when using shared credentials without pre-auth", async () => {
  const fixture = await createDaemonTestFixture({
    configJson: v1ConfigFixture({
      providers: [
        customFixtureProvider([
          { name: "fixture-model", profile: { capabilities: ["languageModel"] } },
        ]),
      ],
      activeModel: { providerId: "fixture", name: "fixture-model" },
    }),
  });
  cleanups.push(() => fixture.dispose());
  const daemon = fixture.createConnection("auth-test-2");

  const unauthenticated = new AuthState(false);
  assert.equal(await hasResolvableCredentialsAsync(daemon), true);
  assert.equal(await canCreateSessionAsync(fixture.config, unauthenticated, daemon), false);

  unauthenticated.markAuthenticated();
  assert.equal(await canCreateSessionAsync(fixture.config, unauthenticated, daemon), true);
});

test("hasResolvableCredentialsAsync returns false when config.json is absent", async () => {
  const fixture = await createDaemonTestFixture({ configJson: null });
  cleanups.push(() => fixture.dispose());
  const daemon = fixture.createConnection("auth-test-empty");

  const authState = await createInitialAuthStateAsync(fixture.config, daemon);
  assert.equal(authState.isAuthenticated(), false);
  assert.equal(await hasResolvableCredentialsAsync(daemon), false);
});

test("loadBaseConfig only resolves runtime paths", () => {
  const config = loadBaseConfig();
  assert.ok(config.workspaceRoot);
  assert.ok(config.spiritDataDir);
  assert.equal(Object.keys(config).sort().join(","), "spiritDataDir,workspaceRoot");
});

test("connectForm field and model validators reject invalid inputs", () => {
  assert.ok(
    validateConnectFormField(
      { key: "baseUrl", kind: "url", target: "config", label: "URL", required: true },
      "not-a-url",
    ),
  );
  assert.equal(
    validateConnectFormField(
      { key: "baseUrl", kind: "url", target: "config", label: "URL", required: true },
      "https://api.example.com/v1",
    ),
    undefined,
  );
  assert.ok(validateModelName(""));
  assert.equal(validateModelName("fixture-model"), undefined);
});
