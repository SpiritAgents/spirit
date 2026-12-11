import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import { setKeyringStoreForTests, type KeyringStore } from "@spiritagent/config/credentials";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
  resolveProviderCredentialSlot,
} from "@spiritagent/config/provider-credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";

import {
  allocateInstanceId,
  connectProviderInstance,
  disconnectProviderInstance,
  ProviderAuthorizationOrchestrator,
  removeModelFromInstance,
  updateProviderInstance,
} from "./connect.js";
import { ProviderLoopbackUnavailableError } from "./errors.js";
import { ProviderHostRegistry } from "./registry.js";
import { createMemoryKeyringStore, writePreparedProviderExtension } from "./test-helpers.js";

test("allocateInstanceId uses baseId first, then increments on collisions", () => {
  assert.equal(allocateInstanceId([], "demo-ai"), "demo-ai");
  assert.equal(allocateInstanceId(["demo-ai"], "demo-ai"), "demo-ai-2");
  assert.equal(allocateInstanceId(["demo-ai", "demo-ai-2"], "demo-ai"), "demo-ai-3");
  assert.equal(allocateInstanceId(["demo-ai"], "demo-ai", "Work Endpoint"), "work-endpoint");
});

test("connect, update, 0-model removal, and full keyring/archive cleanup on disconnect", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-connect-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-connect-src-"));
  try {
    const extDir = path.join(srcDir, "connect-demo");
    await writePreparedProviderExtension(extDir, {
      name: "connect-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Connect Demo", description: "Desc", keyword: "provider" },
          provider: { displayName: "Connect Demo", keyLabel: "API Key", regionLabel: "Region" },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "connect-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [
                { key: "apiKey", required: true },
                { key: "oauth", required: false },
              ],
              configSchema: {
                type: "object",
                properties: { region: { type: "string", enum: ["us", "eu"] } },
                additionalProperties: false,
              },
              connectForm: {
                fields: [
                  {
                    key: "apiKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.keyLabel" },
                    required: true,
                  },
                  {
                    key: "region",
                    kind: "select",
                    target: "config",
                    label: { message: "provider.regionLabel" },
                    default: "us",
                  },
                ],
              },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  return {
    providers: {
      "connect-demo": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            catalog: {
              async list() {
                return [{ name: "model-alpha", capabilities: ["languageModel"] }];
              },
            },
            async testConnection() {
              const key = await ctx.credentials.get("apiKey");
              if (key === "bad-key") {
                throw new Error("invalid credentials");
              }
            },
          };
        },
      },
    },
  };
}
`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    // Seed unrelated top-level section to confirm preservation across connect/disconnect
    await writeFile(
      path.join(spiritDataDir, "config.json"),
      JSON.stringify({ schemaVersion: 1, providers: [], webHost: { enabled: true, port: 8899 } }),
      "utf8",
    );

    const { store, raw } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
    });

    // Failed testConnection rolls back newly written credentials
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/connect-demo",
          providerId: "connect-demo",
          credentials: { apiKey: "bad-key" },
        }),
      /invalid credentials/,
    );
    assert.equal(raw.size, 0);

    // Successful connect persists credentials (including sharded oauth), primes catalog, preserves webHost
    const largeOAuthBlob = "oauth-chunk-".repeat(400);
    const connected = await connectProviderInstance(registry, {
      extensionId: "built-in/connect-demo",
      providerId: "connect-demo",
      credentials: { apiKey: "good-key", oauth: largeOAuthBlob },
      models: [{ name: "model-alpha" }],
      setActiveModel: true,
      primeCatalog: true,
    });
    assert.equal(connected.instance.id, "connect-demo");
    assert.deepEqual(connected.instance.config, { region: "us" });
    assert.deepEqual(connected.config.activeModel, {
      providerId: "connect-demo",
      name: "model-alpha",
    });
    assert.deepEqual(connected.config["webHost"], { enabled: true, port: 8899 });
    assert.equal(connected.archive?.models[0]?.name, "model-alpha");
    assert.ok(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::connect-demo::oauth::shard::0`));

    // Update instance config & label
    const updated = await updateProviderInstance(registry, {
      instanceId: "connect-demo",
      label: "Primary",
      config: { region: "eu" },
    });
    assert.equal(updated.instance.label, "Primary");
    assert.deepEqual(updated.instance.config, { region: "eu" });

    // Removing the last model keeps the 0-model instance alive and clears activeModel
    const afterModelRemove = await removeModelFromInstance(registry, {
      instanceId: "connect-demo",
      modelName: "model-alpha",
    });
    assert.equal(afterModelRemove.removed, true);
    assert.equal(afterModelRemove.instance.models.length, 0);
    assert.equal(afterModelRemove.config.providers.length, 1);
    assert.deepEqual(afterModelRemove.clearedRoles, ["activeModel"]);
    assert.equal(afterModelRemove.config.activeModel, undefined);

    // Disconnect removes instance, wipes ALL keyring slots (including shards), and deletes archive
    const disconnected = await disconnectProviderInstance(registry, {
      instanceId: "connect-demo",
    });
    assert.equal(disconnected.config.providers.length, 0);
    assert.equal(raw.size, 0);
    assert.equal(await registry.archive.read("connect-demo"), undefined);
    const onDisk = JSON.parse(
      await readFile(path.join(spiritDataDir, "config.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.deepEqual(onDisk["webHost"], { enabled: true, port: 8899 });
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("ProviderAuthorizationOrchestrator enforces loopbackAvailable and persists credentials atomically on completion", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-auth-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-auth-src-"));
  try {
    const extDir = path.join(srcDir, "oauth-demo");
    await writePreparedProviderExtension(extDir, {
      name: "oauth-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "OAuth Demo", description: "Desc", keyword: "provider" },
          provider: { displayName: "OAuth Demo" },
          auth: { oauth: { displayName: "Sign In" } },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          authorizations: [
            {
              id: "oauth",
              displayName: { message: "auth.oauth.displayName" },
              action: "authorize",
              scope: "provider-instance",
              secretSlots: [],
            },
          ],
          providers: [
            {
              id: "oauth-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "oauth", required: true }],
              connectForm: { fields: [] },
              authorization: "oauth",
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  return {
    providers: {
      "oauth-demo": {
        createInstance() {
          return { chat: { async *streamTurn() {} } };
        },
        async *authorize(ctx) {
          if (ctx.config.mode === "loopback") {
            yield {
              type: "open-url",
              url: "https://auth.example.invalid/authorize",
              requiresLoopback: true,
            };
          } else {
            yield {
              type: "device-code",
              verificationUrl: "https://auth.example.invalid/device",
              userCode: "ABCD-1234",
            };
          }
          yield {
            type: "completed",
            accountLabel: "user@example.invalid",
            credentials: { oauth: JSON.stringify({ accessToken: "tok-123" }) },
          };
        },
      },
    },
  };
}
`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
    });
    const orchestrator = new ProviderAuthorizationOrchestrator(registry);

    // Remote non-same-host access MUST reject loopback-requiring step
    await assert.rejects(
      () =>
        orchestrator.begin({
          extensionId: "built-in/oauth-demo",
          providerId: "oauth-demo",
          instanceId: "oauth-demo",
          config: { mode: "loopback" },
          loopbackAvailable: false,
        }),
      ProviderLoopbackUnavailableError,
    );

    // Device-code flow works remotely and persists credentials on completion
    const started = await orchestrator.begin({
      extensionId: "built-in/oauth-demo",
      providerId: "oauth-demo",
      instanceId: "oauth-demo",
      config: { mode: "device" },
      loopbackAvailable: false,
    });
    assert.equal(started.step?.type, "device-code");
    assert.equal(orchestrator.poll(started.sessionId)?.status, "running");

    const done = await orchestrator.nextStep(started.sessionId);
    assert.equal(done?.type, "completed");
    assert.equal(orchestrator.poll(started.sessionId)?.status, "completed");
    assert.equal(
      resolveProviderCredentialSlot("oauth-demo", "oauth", undefined, { store }),
      JSON.stringify({ accessToken: "tok-123" }),
    );
    assert.equal(
      store.getPassword(
        PROVIDER_KEYRING_SERVICE,
        providerUnifiedSlotAccount("oauth-demo", "oauth"),
      ),
      JSON.stringify({ accessToken: "tok-123" }),
    );
    // Plaintext secret values are redacted from both nextStep() and poll().lastStep while slot keys remain
    if (done?.type === "completed") {
      assert.deepEqual(Object.keys(done.credentials), ["oauth"]);
      assert.equal(done.credentials["oauth"], "");
    }
    const polledDone = orchestrator.poll(started.sessionId);
    if (polledDone?.lastStep?.type === "completed") {
      assert.equal(polledDone.lastStep.credentials["oauth"], "");
    }
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("connectProviderInstance handles emptyModelRef, preserves keyring & env channels on reconnect, enforces chained visibleWhen, and blocks path traversal", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-connect-edge-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-connect-edge-src-"));
  try {
    const extDir = path.join(srcDir, "chained-demo");
    await writePreparedProviderExtension(extDir, {
      name: "chained-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Chained Demo", description: "Desc", keyword: "provider" },
          provider: {
            displayName: "Chained Demo",
            keyLabel: "API Key",
            planLabel: "Plan",
            siteLabel: "Site",
            workspaceLabel: "Workspace",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "chained-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: true }],
              configSchema: {
                type: "object",
                properties: {
                  plan: { type: "string", enum: ["standard", "token"] },
                  site: { type: "string", enum: ["cn", "sg"] },
                  workspaceId: { type: "string" },
                },
                additionalProperties: false,
              },
              connectForm: {
                fields: [
                  {
                    key: "plan",
                    kind: "select",
                    target: "config",
                    label: { message: "provider.planLabel" },
                    default: "standard",
                    required: true,
                  },
                  {
                    key: "site",
                    kind: "select",
                    target: "config",
                    label: { message: "provider.siteLabel" },
                    default: "cn",
                    visibleWhen: { field: "plan", equals: "standard" },
                  },
                  {
                    key: "workspaceId",
                    kind: "string",
                    target: "config",
                    label: { message: "provider.workspaceLabel" },
                    required: true,
                    visibleWhen: { field: "site", in: ["cn", "sg"] },
                  },
                  {
                    key: "apiKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.keyLabel" },
                    required: true,
                  },
                ],
              },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  return {
    providers: {
      "chained-demo": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            async testConnection() {
              const key = await ctx.credentials.get("apiKey");
              if (key === "bad-key") {
                throw new Error("rejected key");
              }
            },
          };
        },
      },
    },
  };
}
`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    // Seed config with emptyModelRef() ({ providerId: "", name: "" })
    await writeFile(
      path.join(spiritDataDir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        providers: [],
        activeModel: { providerId: "", name: "" },
      }),
      "utf8",
    );

    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      env: { DEMO_ENV_KEY: "env-secret-value" },
    });

    // Reject path traversal in instanceId
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/chained-demo",
          providerId: "chained-demo",
          instanceId: "../escape",
          config: { plan: "token" },
          credentials: { apiKey: "good-key" },
        }),
      /Invalid provider instance id/,
    );

    // Chained visibleWhen: plan="token" hides site (so default "cn" is NOT injected) and hides workspaceId
    // Also setActiveModel: true replaces emptyModelRef()
    const connected = await connectProviderInstance(registry, {
      extensionId: "built-in/chained-demo",
      providerId: "chained-demo",
      config: { plan: "token" },
      credentials: { apiKey: "good-key" },
      models: [{ name: "m-1" }],
      setActiveModel: true,
    });
    assert.deepEqual(connected.instance.config, { plan: "token" });
    assert.deepEqual(connected.config.activeModel, {
      providerId: "chained-demo",
      name: "m-1",
    });

    // Failed reconnect with bad-key MUST NOT clobber existing working keyring secret
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/chained-demo",
          providerId: "chained-demo",
          instanceId: "chained-demo",
          config: { plan: "token" },
          credentials: { apiKey: "bad-key" },
        }),
      /rejected key/,
    );
    assert.equal(
      store.getPassword(
        PROVIDER_KEYRING_SERVICE,
        providerUnifiedSlotAccount("chained-demo", "apiKey"),
      ),
      "good-key",
    );

    // Connect an env-channel instance, then reconnect without resending credentialChannels
    const envConnected = await connectProviderInstance(registry, {
      extensionId: "built-in/chained-demo",
      providerId: "chained-demo",
      config: { plan: "token" },
      credentialChannels: { apiKey: { env: "DEMO_ENV_KEY" } },
      models: [{ name: "m-env" }],
    });
    assert.deepEqual(envConnected.instance.credentials, { apiKey: { env: "DEMO_ENV_KEY" } });

    const envReconnected = await connectProviderInstance(registry, {
      extensionId: "built-in/chained-demo",
      providerId: "chained-demo",
      instanceId: envConnected.instance.id,
      config: { plan: "token" },
    });
    assert.deepEqual(envReconnected.instance.credentials, { apiKey: { env: "DEMO_ENV_KEY" } });

    // New instance with unset env channel must fail required-credential validation without probing
    // any synthetic "__pending__" keyring entry
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("__pending__", "apiKey"),
      "must-never-be-read",
    );
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/chained-demo",
          providerId: "chained-demo",
          config: { plan: "token" },
          credentialChannels: { apiKey: { env: "MISSING_ENV_KEY" } },
        }),
      /Missing required credential "apiKey"/,
    );

    // Whitespace-only required config field fails cleanly with unified canonical error
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/chained-demo",
          providerId: "chained-demo",
          config: { plan: "standard", site: "cn", workspaceId: "   " },
          credentials: { apiKey: "good-key" },
        }),
      /Missing required config field "workspaceId"/,
    );

    // New instance with external keyring channel succeeds
    store.setPassword("CustomService", "custom-acct", "external-secret");
    const externalKeyringConnected = await connectProviderInstance(registry, {
      extensionId: "built-in/chained-demo",
      providerId: "chained-demo",
      config: { plan: "token" },
      credentialChannels: {
        apiKey: { keyring: { service: "CustomService", account: "custom-acct" } },
      },
    });
    assert.deepEqual(externalKeyringConnected.instance.credentials, {
      apiKey: { keyring: { service: "CustomService", account: "custom-acct" } },
    });
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("ProviderAuthorizationOrchestrator blocks traversal, cleans up on write failure, and evicts terminal sessions", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-auth-edge-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-auth-edge-src-"));
  try {
    const extDir = path.join(srcDir, "auth-edge");
    await writePreparedProviderExtension(extDir, {
      name: "auth-edge",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Auth Edge", description: "Desc", keyword: "provider" },
          provider: { displayName: "Auth Edge" },
          auth: { oauth: { displayName: "Sign In" } },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          authorizations: [
            {
              id: "oauth",
              displayName: { message: "auth.oauth.displayName" },
              action: "authorize",
              scope: "provider-instance",
              secretSlots: [],
            },
          ],
          providers: [
            {
              id: "auth-edge",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "oauth", required: true }],
              connectForm: { fields: [] },
              authorization: "oauth",
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  return {
    providers: {
      "auth-edge": {
        createInstance() {
          return { chat: { async *streamTurn() {} } };
        },
        async *authorize(ctx) {
          if (ctx.config.undeclared) {
            yield { type: "completed", credentials: { undeclaredSlot: "secret" } };
            return;
          }
          yield { type: "device-code", verificationUrl: "https://example.invalid", userCode: "1234" };
          yield { type: "completed", credentials: { oauth: "tok-secret" } };
        },
      },
    },
  };
}
`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    let fakeNow = 10_000;
    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      now: () => fakeNow,
    });
    const orchestrator = new ProviderAuthorizationOrchestrator(registry, {
      terminalSessionTtlMs: 5_000,
    });

    // Rejects path traversal in instanceId
    await assert.rejects(
      () =>
        orchestrator.begin({
          extensionId: "built-in/auth-edge",
          providerId: "auth-edge",
          instanceId: "../../outside",
          loopbackAvailable: true,
        }),
      /Invalid provider instance id/,
    );

    // Cleans up and marks failed when completed step writes an undeclared slot
    await assert.rejects(
      () =>
        orchestrator.begin({
          extensionId: "built-in/auth-edge",
          providerId: "auth-edge",
          instanceId: "edge-fail",
          config: { undeclared: true },
          loopbackAvailable: true,
        }),
      /not declared/,
    );

    // Cancel immediately evicts session
    const toCancel = await orchestrator.begin({
      extensionId: "built-in/auth-edge",
      providerId: "auth-edge",
      instanceId: "edge-cancel",
      loopbackAvailable: true,
    });
    assert.equal(orchestrator.poll(toCancel.sessionId)?.status, "running");
    await orchestrator.cancel(toCancel.sessionId);
    assert.equal(orchestrator.poll(toCancel.sessionId), undefined);

    // Completed session is evicted after TTL elapses
    const toComplete = await orchestrator.begin({
      extensionId: "built-in/auth-edge",
      providerId: "auth-edge",
      instanceId: "edge-ok",
      loopbackAvailable: true,
    });
    await orchestrator.nextStep(toComplete.sessionId);
    assert.equal(orchestrator.poll(toComplete.sessionId)?.status, "completed");
    fakeNow += 5_000;
    assert.equal(orchestrator.poll(toComplete.sessionId), undefined);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("connectProviderInstance resolves new-instance external keyring channels through setKeyringStoreForTests", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-keyring-chan-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-keyring-chan-src-"));
  const { store } = createMemoryKeyringStore();
  store.setPassword("ExternalVault", "demo-token", "ext-secret-123");
  setKeyringStoreForTests(store);
  try {
    const extDir = path.join(srcDir, "ext-vault-demo");
    await writePreparedProviderExtension(extDir, {
      name: "ext-vault-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Vault Demo", description: "Desc", keyword: "provider" },
          provider: { displayName: "Vault Demo", keyLabel: "API Key" },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "ext-vault-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: true }],
              configSchema: { type: "object", properties: {}, additionalProperties: false },
              connectForm: {
                fields: [
                  {
                    key: "apiKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.keyLabel" },
                    required: true,
                  },
                ],
              },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  return {
    providers: {
      "ext-vault-demo": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            async testConnection() {
              const key = await ctx.credentials.get("apiKey");
              if (key !== "ext-secret-123") {
                throw new Error("unexpected key: " + String(key));
              }
            },
          };
        },
      },
    },
  };
}
`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
    // Intentionally omit registry.keyringStore so new-instance resolution must use keyringStore().
    const registry = new ProviderHostRegistry({ spiritDataDir, extensionManager: manager });

    const connected = await connectProviderInstance(registry, {
      extensionId: "built-in/ext-vault-demo",
      providerId: "ext-vault-demo",
      credentialChannels: {
        apiKey: { keyring: { service: "ExternalVault", account: "demo-token" } },
      },
    });
    assert.equal(connected.instance.id, "ext-vault-demo");
  } finally {
    setKeyringStoreForTests(undefined);
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("connectProviderInstance rolls back keyring slots on reconnect failure and partial multi-slot write failure", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-rollback-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-rollback-src-"));
  try {
    const extDir = path.join(srcDir, "rollback-demo");
    await writePreparedProviderExtension(extDir, {
      name: "rollback-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Rollback Demo", description: "Desc", keyword: "provider" },
          provider: {
            displayName: "Rollback Demo",
            primaryLabel: "Primary Key",
            secondaryLabel: "Secondary Key",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "rollback-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: true, manual: true },
              credentialSlots: [
                { key: "primaryKey", required: true },
                { key: "secondaryKey", required: true },
              ],
              configSchema: {
                type: "object",
                properties: { failCatalog: { type: "boolean" } },
                additionalProperties: false,
              },
              connectForm: {
                fields: [
                  {
                    key: "primaryKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.primaryLabel" },
                    required: true,
                  },
                  {
                    key: "secondaryKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.secondaryLabel" },
                    required: true,
                  },
                ],
              },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  return {
    providers: {
      "rollback-demo": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            catalog: {
              async list() {
                if (ctx.config.failCatalog) {
                  throw new Error("catalog refresh boom");
                }
                return [{ name: "demo-1", capabilities: ["chat"] }];
              },
            },
          };
        },
      },
    },
  };
}
`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const { store: baseStore } = createMemoryKeyringStore();
    let failOnAccount: string | undefined;
    const store: KeyringStore = {
      getPassword: (service, account) => baseStore.getPassword(service, account),
      setPassword: (service, account, value) => {
        if (failOnAccount && account === failOnAccount) {
          throw new Error("keyring write failure");
        }
        baseStore.setPassword(service, account, value);
      },
      deletePassword: (service, account) => baseStore.deletePassword(service, account),
    };

    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
    });

    // 1. Initial connect succeeds and writes both slots.
    await connectProviderInstance(registry, {
      extensionId: "built-in/rollback-demo",
      providerId: "rollback-demo",
      credentials: { primaryKey: "old-primary", secondaryKey: "old-secondary" },
      skipTestConnection: true,
      primeCatalog: false,
    });
    assert.equal(
      resolveProviderCredentialSlot("rollback-demo", "primaryKey", undefined, { store }),
      "old-primary",
    );
    assert.equal(
      resolveProviderCredentialSlot("rollback-demo", "secondaryKey", undefined, { store }),
      "old-secondary",
    );

    // 2. Reconnect fails during primeCatalog -> previous secrets MUST be restored.
    const refreshSpy = vi
      .spyOn(registry, "refreshCatalog")
      .mockRejectedValueOnce(new Error("catalog refresh boom"));
    try {
      await assert.rejects(
        () =>
          connectProviderInstance(registry, {
            extensionId: "built-in/rollback-demo",
            providerId: "rollback-demo",
            instanceId: "rollback-demo",
            config: { failCatalog: true },
            credentials: { primaryKey: "new-primary", secondaryKey: "new-secondary" },
            skipTestConnection: true,
            primeCatalog: true,
          }),
        /catalog refresh boom/,
      );
    } finally {
      refreshSpy.mockRestore();
    }
    assert.equal(
      resolveProviderCredentialSlot("rollback-demo", "primaryKey", undefined, { store }),
      "old-primary",
    );
    assert.equal(
      resolveProviderCredentialSlot("rollback-demo", "secondaryKey", undefined, { store }),
      "old-secondary",
    );

    // 3. New instance partial multi-slot failure (slot 2 write throws) -> slot 1 MUST be deleted.
    failOnAccount = providerUnifiedSlotAccount("rollback-demo-2", "secondaryKey");
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/rollback-demo",
          providerId: "rollback-demo",
          credentials: { primaryKey: "partial-primary", secondaryKey: "partial-secondary" },
          skipTestConnection: true,
          primeCatalog: false,
        }),
      /keyring write failure/,
    );
    failOnAccount = undefined;
    assert.equal(
      resolveProviderCredentialSlot("rollback-demo-2", "primaryKey", undefined, { store }),
      undefined,
    );
    assert.equal(
      resolveProviderCredentialSlot("rollback-demo-2", "secondaryKey", undefined, { store }),
      undefined,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});
