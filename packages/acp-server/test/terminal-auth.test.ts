import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

import type { ProviderInspectedInstanceDto } from "@spiritagent/api/types";

import { AuthState } from "../src/auth/auth-state.js";
import {
  canCreateSessionAsync,
  createInitialAuthStateAsync,
  hasResolvableCredentialsAsync,
  isProviderInstancesResponseReady,
} from "../src/auth/session-auth.js";
import { createDaemonTestFixture } from "./fixtures/daemon-fixture.js";
import { customFixtureProvider, v1ConfigFixture } from "./fixtures/v1-config.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function makeInstance(
  overrides: Partial<ProviderInspectedInstanceDto> = {},
): ProviderInspectedInstanceDto {
  return {
    id: "catalog-prov",
    extensionId: "built-in/synth",
    provider: "synth",
    enabled: true,
    status: "ready",
    credentialsConfigured: true,
    contribution: {
      extensionId: "built-in/synth",
      providerId: "synth",
      displayName: "Synth",
      defaultDisplayName: "Synth",
      iconMonochrome: false,
      featured: false,
      capabilities: ["chat", "catalog"],
      models: { catalog: true, manual: false },
      credentialSlots: [],
      connectForm: { fields: [] },
      catalogTtlMs: 60_000,
    },
    configErrors: [],
    catalog: { state: "ready", refreshing: false },
    models: [],
    ...overrides,
  };
}

test("preflight allows catalog hydration only for ready credentialed instances", () => {
  assert.equal(isProviderInstancesResponseReady(undefined), false);
  assert.equal(isProviderInstancesResponseReady({ instances: [] }), false);
  const catalogModel = {
    name: "cat-1",
    inCatalog: true,
    isManual: false,
    profile: { name: "cat-1", source: "catalog" as const, capabilities: ["languageModel"] },
    profileSource: "catalog" as const,
  };
  const check = (overrides: Partial<ProviderInspectedInstanceDto>, activeName = "cat-1"): boolean =>
    isProviderInstancesResponseReady({
      activeModel: { providerId: "catalog-prov", name: activeName },
      instances: [makeInstance(overrides)],
    });

  assert.equal(check({ models: [catalogModel] }), true);
  assert.equal(check({ models: [catalogModel], credentialsConfigured: false }), false);
  assert.equal(check({ catalog: { state: "loading", refreshing: true }, enabled: false }), false);
  assert.equal(check({ catalog: { state: "unloaded", refreshing: false } }), true);
  assert.equal(check({ catalog: { state: "loading", refreshing: true } }), true);
  assert.equal(
    check({ credentialsConfigured: false, catalog: { state: "unloaded", refreshing: false } }),
    false,
  );
  assert.equal(check({ models: [catalogModel] }, "retired-model"), false);
  assert.equal(check({ catalog: { state: "empty", refreshing: false } }), false);

  const unsupported = {
    ...catalogModel,
    name: "disabled",
    profile: { ...catalogModel.profile, name: "disabled", capabilities: [] },
  };
  const loading = { state: "loading", refreshing: true } as const;
  assert.equal(check({ models: [unsupported], catalog: loading }, unsupported.name), false);
  assert.equal(check({ models: [unsupported], catalog: loading }, "unknown"), true);
  assert.equal(
    isProviderInstancesResponseReady({
      instances: [makeInstance({ models: [unsupported], catalog: loading })],
    }),
    false,
  );
  assert.equal(
    isProviderInstancesResponseReady({
      instances: [makeInstance({ models: [unsupported, catalogModel] })],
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

  assert.equal(await hasResolvableCredentialsAsync(daemon), true);
  assert.equal(await canCreateSessionAsync(fixture.config, new AuthState(false), daemon), false);
  const authState = await createInitialAuthStateAsync(fixture.config, daemon);
  assert.equal(authState.isAuthenticated(), true);
  assert.equal(await canCreateSessionAsync(fixture.config, authState, daemon), true);

  authState.logout();
  assert.equal(await canCreateSessionAsync(fixture.config, authState, daemon), false);

  authState.markAuthenticated();
  assert.equal(await canCreateSessionAsync(fixture.config, authState, daemon), true);
});

test("hasResolvableCredentialsAsync returns false when config.json is absent", async () => {
  const fixture = await createDaemonTestFixture({ configJson: null });
  cleanups.push(() => fixture.dispose());
  const daemon = fixture.createConnection("auth-test-empty");

  const authState = await createInitialAuthStateAsync(fixture.config, daemon);
  assert.equal(authState.isAuthenticated(), false);
  assert.equal(await hasResolvableCredentialsAsync(daemon), false);
});
