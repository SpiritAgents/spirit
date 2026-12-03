import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { AuthState, createAuthState } from "../src/auth/auth-state.js";
import { buildAuthMethods, buildTerminalAuthMethod } from "../src/auth/build-auth-methods.js";
import { TERMINAL_AUTH_ARGS, TERMINAL_AUTH_METHOD_ID } from "../src/auth/constants.js";
import {
  canCreateSessionAsync,
  createInitialAuthStateAsync,
  hasResolvableCredentialsAsync,
} from "../src/auth/session-auth.js";
import { loadBaseConfig } from "../src/config.js";
import { validateConnectFormField, validateModelName } from "../src/setup/provider-wizard.js";
import { customFixtureProvider, v1ConfigFixture } from "./fixtures/v1-config.js";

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

test("buildAuthMethods returns terminal auth even when shared credentials exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-acp-auth-"));
  try {
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify(
        v1ConfigFixture({
          providers: [
            customFixtureProvider([
              { name: "fixture-model", profile: { capabilities: ["languageModel"] } },
            ]),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model" },
        }),
      ),
      "utf8",
    );
    assert.equal(buildAuthMethods().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("logout allows authenticate to restore session creation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-acp-auth-"));
  try {
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify(
        v1ConfigFixture({
          providers: [
            customFixtureProvider([
              { name: "fixture-model", profile: { capabilities: ["languageModel"] } },
            ]),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model" },
        }),
      ),
      "utf8",
    );

    const config = loadBaseConfig();
    config.spiritDataDir = dir;
    const authState = await createInitialAuthStateAsync(config);
    assert.equal(await canCreateSessionAsync(config, authState), true);

    authState.logout();
    assert.equal(await canCreateSessionAsync(config, authState), false);

    authState.markAuthenticated();
    assert.equal(await canCreateSessionAsync(config, authState), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createInitialAuthStateAsync pre-authenticates when shared credentials exist", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-acp-auth-"));
  try {
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify(
        v1ConfigFixture({
          providers: [
            customFixtureProvider([
              { name: "fixture-model", profile: { capabilities: ["languageModel"] } },
            ]),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model" },
        }),
      ),
      "utf8",
    );

    const config = loadBaseConfig();
    config.spiritDataDir = dir;
    const authState = await createInitialAuthStateAsync(config);
    assert.equal(authState.isAuthenticated(), true);
    assert.equal(await canCreateSessionAsync(config, authState), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("canCreateSessionAsync requires authenticate when using shared credentials without pre-auth", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spirit-acp-auth-"));
  try {
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify(
        v1ConfigFixture({
          providers: [
            customFixtureProvider([
              { name: "fixture-model", profile: { capabilities: ["languageModel"] } },
            ]),
          ],
          activeModel: { providerId: "fixture", name: "fixture-model" },
        }),
      ),
      "utf8",
    );

    const config = loadBaseConfig();
    config.spiritDataDir = dir;
    const unauthenticated = new AuthState(false);
    assert.equal(await hasResolvableCredentialsAsync(dir), true);
    assert.equal(await canCreateSessionAsync(config, unauthenticated), false);

    unauthenticated.markAuthenticated();
    assert.equal(await canCreateSessionAsync(config, unauthenticated), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
