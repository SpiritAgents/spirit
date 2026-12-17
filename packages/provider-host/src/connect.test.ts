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
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import { createHostExtensionManager } from "@spiritagent/extensions";

import {
  addManualModelsToInstance,
  allocateInstanceId,
  connectProviderInstance,
  disconnectProviderInstance,
  ProviderAuthorizationOrchestrator,
  readExtensionSpiritConfig,
  removeManualModelFromInstance,
  updateModelPreferencesOnInstance,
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
  assert.equal(allocateInstanceId([], "demo-ai", ".."), "demo-ai");
  assert.equal(allocateInstanceId([], "demo-ai", "."), "demo-ai");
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

    const largeOAuthBlob = "oauth-chunk-".repeat(400);
    const connected = await connectProviderInstance(registry, {
      extensionId: "built-in/connect-demo",
      providerId: "connect-demo",
      credentials: { apiKey: "good-key", oauth: largeOAuthBlob },
      setActiveModel: true,
      primeCatalog: true,
    });
    assert.equal(connected.instance.id, "connect-demo");
    assert.deepEqual(connected.instance.config, { region: "us" });
    assert.equal("manualModels" in connected.instance, false);
    assert.equal("modelPreferences" in connected.instance, false);
    assert.deepEqual(connected.config.activeModel, {
      providerId: "connect-demo",
      name: "model-alpha",
    });
    assert.deepEqual(connected.config["webHost"], { enabled: true, port: 8899 });
    assert.equal(connected.archive?.models[0]?.name, "model-alpha");
    assert.ok(raw.has(`${PROVIDER_KEYRING_SERVICE}\0provider::connect-demo::oauth::shard::0`));

    await assert.rejects(
      () =>
        addManualModelsToInstance(registry, {
          instanceId: "connect-demo",
          models: [{ name: "manual-nope" }],
        }),
      /does not support manual models/,
    );
    await assert.rejects(
      () =>
        removeManualModelFromInstance(registry, {
          instanceId: "connect-demo",
          modelName: "model-alpha",
        }),
      /cannot be removed/,
    );

    const prefUpdated = await updateModelPreferencesOnInstance(registry, {
      instanceId: "connect-demo",
      modelName: "model-alpha",
      patch: { effort: "high" },
    });
    assert.deepEqual(prefUpdated.preferences, { effort: "high" });
    assert.deepEqual(prefUpdated.instance.modelPreferences, {
      "model-alpha": { effort: "high" },
    });
    const prefCleared = await updateModelPreferencesOnInstance(registry, {
      instanceId: "connect-demo",
      modelName: "model-alpha",
      patch: { effort: null },
    });
    assert.equal(prefCleared.preferences, undefined);
    assert.equal("modelPreferences" in prefCleared.instance, false);

    const updated = await updateProviderInstance(registry, {
      instanceId: "connect-demo",
      label: "Primary",
      config: { region: "eu" },
    });
    assert.equal(updated.instance.label, "Primary");
    assert.deepEqual(updated.instance.config, { region: "eu" });

    const disconnected = await disconnectProviderInstance(registry, {
      instanceId: "connect-demo",
    });
    assert.equal(disconnected.config.providers.length, 0);
    assert.deepEqual(disconnected.clearedRoles, ["activeModel"]);
    assert.equal(disconnected.config.activeModel, undefined);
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

test("provider reconnects preserve credentials and unmanaged config while clearing hidden fields", async () => {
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
                  headersJson: { type: "string" },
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
              if (key === "headers-required" && !ctx.config.headersJson) {
                throw new Error("missing required custom headers");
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

    const provider = { extensionId: "built-in/chained-demo", providerId: "chained-demo" };
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          ...provider,
          instanceId: "../escape",
          config: { plan: "token" },
          credentials: { apiKey: "good-key" },
        }),
      /Invalid provider instance id/,
    );

    const headersJson = '{"X-Team":"alpha"}';
    const connected = await connectProviderInstance(registry, {
      ...provider,
      config: { plan: "standard", workspaceId: "ws-100", headersJson },
      credentials: { apiKey: "headers-required" },
      manualModels: [{ name: "m-1" }],
      setActiveModel: true,
    });
    assert.equal(connected.instance.config.site, "cn");
    assert.deepEqual(connected.config.activeModel, {
      providerId: "chained-demo",
      name: "m-1",
    });

    const reconnected = await connectProviderInstance(registry, {
      ...provider,
      instanceId: connected.instance.id,
      config: { plan: "token" },
    });
    assert.deepEqual(reconnected.instance.config, { plan: "token", headersJson });

    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          ...provider,
          instanceId: "chained-demo",
          config: { plan: "standard", workspaceId: "new" },
          credentials: { apiKey: "bad-key" },
        }),
      /rejected key/,
    );
    assert.equal(
      store.getPassword(
        PROVIDER_KEYRING_SERVICE,
        providerUnifiedSlotAccount("chained-demo", "apiKey"),
      ),
      "headers-required",
    );
    const onDisk = await readExtensionSpiritConfig(spiritDataDir);
    assert.deepEqual(onDisk.providers[0]?.config, reconnected.instance.config);

    const envConnected = await connectProviderInstance(registry, {
      ...provider,
      config: { plan: "token" },
      credentialChannels: { apiKey: { env: "DEMO_ENV_KEY" } },
      manualModels: [{ name: "m-env" }],
    });
    assert.deepEqual(envConnected.instance.config, { plan: "token" });

    const envReconnected = await connectProviderInstance(registry, {
      ...provider,
      instanceId: envConnected.instance.id,
      config: { plan: "token" },
    });
    assert.deepEqual(envReconnected.instance.credentials, { apiKey: { env: "DEMO_ENV_KEY" } });

    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          ...provider,
          config: { plan: "token" },
          credentialChannels: { apiKey: { env: "MISSING_ENV_KEY" } },
        }),
      /Missing required credential "apiKey"/,
    );

    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          ...provider,
          config: { plan: "standard", site: "cn", workspaceId: "   " },
          credentials: { apiKey: "good-key" },
        }),
      /Missing required config field "workspaceId"/,
    );

    store.setPassword("CustomService", "custom-acct", "external-secret");
    setKeyringStoreForTests(store);
    const defaultRegistry = new ProviderHostRegistry({ spiritDataDir, extensionManager: manager });
    const external = { apiKey: { keyring: { service: "CustomService", account: "custom-acct" } } };
    const viaKeyring = await connectProviderInstance(defaultRegistry, {
      ...provider,
      config: { plan: "token" },
      credentialChannels: external,
    });
    assert.deepEqual(viaKeyring.instance.credentials, external);
  } finally {
    setKeyringStoreForTests(undefined);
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

    const toCancel = await orchestrator.begin({
      extensionId: "built-in/auth-edge",
      providerId: "auth-edge",
      instanceId: "edge-cancel",
      loopbackAvailable: true,
    });
    assert.equal(orchestrator.poll(toCancel.sessionId)?.status, "running");
    await orchestrator.cancel(toCancel.sessionId);
    assert.equal(orchestrator.poll(toCancel.sessionId), undefined);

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

test("connectProviderInstance atomically reserves distinct IDs for concurrent new instances without clobbering config or credentials", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-concurrent-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-concurrent-src-"));
  try {
    const extDir = path.join(srcDir, "concurrent-demo");
    const gateKey = "__spiritConcurrentConnectGate";
    let arrivedCount = 0;
    let releaseGate!: () => void;
    const gatePromise = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let bothArrivedResolve!: () => void;
    const bothArrived = new Promise<void>((resolve) => {
      bothArrivedResolve = resolve;
    });
    (globalThis as Record<string, unknown>)[gateKey] = async () => {
      arrivedCount += 1;
      if (arrivedCount === 2) {
        bothArrivedResolve();
      }
      await gatePromise;
    };

    try {
      await writePreparedProviderExtension(extDir, {
        name: "concurrent-demo",
        main: "index.mjs",
        messages: {
          "en-US": {
            metadata: { displayName: "Concurrent Demo", description: "Desc", keyword: "provider" },
            provider: {
              displayName: "Concurrent Demo",
              keyLabel: "API Key",
              regionLabel: "Region",
            },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider"],
          contributes: {
            providers: [
              {
                id: "concurrent-demo",
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities: ["chat"],
                models: { catalog: false, manual: true },
                credentialSlots: [{ key: "apiKey", required: true }],
                configSchema: {
                  type: "object",
                  properties: { region: { type: "string" } },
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
                      kind: "string",
                      target: "config",
                      label: { message: "provider.regionLabel" },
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
      "concurrent-demo": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            async testConnection() {
              await globalThis[${JSON.stringify(gateKey)}]();
              const key = await ctx.credentials.get("apiKey");
              if (!key) {
                throw new Error("missing key");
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

      const { store } = createMemoryKeyringStore();
      const registry = new ProviderHostRegistry({
        spiritDataDir,
        extensionManager: manager,
        keyringStore: store,
      });

      const firstPromise = connectProviderInstance(registry, {
        extensionId: "built-in/concurrent-demo",
        providerId: "concurrent-demo",
        label: "Primary Account",
        config: { region: "us" },
        credentials: { apiKey: "secret-alpha" },
        manualModels: [{ name: "model-a" }],
      });
      const secondPromise = connectProviderInstance(registry, {
        extensionId: "built-in/concurrent-demo",
        providerId: "concurrent-demo",
        label: "Secondary Account",
        config: { region: "eu" },
        credentials: { apiKey: "secret-beta" },
        manualModels: [{ name: "model-b" }],
      });

      // The config lock must be free while either connection waits on the provider.
      await bothArrived;
      releaseGate();

      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      assert.notEqual(first.instance.id, second.instance.id);
      assert.deepEqual([first.instance.id, second.instance.id].sort(), [
        "concurrent-demo",
        "concurrent-demo-2",
      ]);

      const onDisk = JSON.parse(
        await readFile(path.join(spiritDataDir, "config.json"), "utf8"),
      ) as {
        providers: Array<{
          id: string;
          label?: string;
          config: Record<string, unknown>;
          manualModels?: Array<{ name: string }>;
        }>;
      };
      assert.equal(onDisk.providers.length, 2);

      const persistedFirst = onDisk.providers.find((entry) => entry.id === first.instance.id);
      const persistedSecond = onDisk.providers.find((entry) => entry.id === second.instance.id);
      assert.ok(persistedFirst);
      assert.ok(persistedSecond);

      assert.equal(persistedFirst.label, "Primary Account");
      assert.deepEqual(persistedFirst.config, { region: "us" });
      assert.deepEqual(persistedFirst.manualModels, [{ name: "model-a" }]);
      assert.equal(
        resolveProviderCredentialSlot(first.instance.id, "apiKey", undefined, { store }),
        "secret-alpha",
      );

      assert.equal(persistedSecond.label, "Secondary Account");
      assert.deepEqual(persistedSecond.config, { region: "eu" });
      assert.deepEqual(persistedSecond.manualModels, [{ name: "model-b" }]);
      assert.equal(
        resolveProviderCredentialSlot(second.instance.id, "apiKey", undefined, { store }),
        "secret-beta",
      );
    } finally {
      delete (globalThis as Record<string, unknown>)[gateKey];
    }
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("ProviderAuthorizationOrchestrator reserves distinct IDs across interleaved auth flows and releases on failure, cancel, commit, or expiry", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-auth-res-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-auth-res-src-"));
  try {
    const extDir = path.join(srcDir, "oauth-res");
    await writePreparedProviderExtension(extDir, {
      name: "oauth-res",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "OAuth Res", description: "Desc", keyword: "provider" },
          provider: { displayName: "OAuth Res" },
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
              id: "oauth-res",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "oauth", required: true }],
              configSchema: {
                type: "object",
                properties: {
                  outcome: { type: "string" },
                  token: { type: "string" },
                },
                additionalProperties: false,
              },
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
      "oauth-res": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            async testConnection() {
              const token = await ctx.credentials.get("oauth");
              if (!token) {
                throw new Error("missing oauth token");
              }
            },
          };
        },
        async *authorize(ctx) {
          yield {
            type: "device-code",
            verificationUrl: "https://auth.example.invalid/device",
            userCode: "CODE-" + ctx.instanceId,
          };
          if (ctx.config.outcome === "fail") {
            yield { type: "failed", message: "denied" };
            return;
          }
          yield {
            type: "completed",
            credentials: { oauth: String(ctx.config.token || ("tok-" + ctx.instanceId)) },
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

    let fakeNow = 50_000;
    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      now: () => fakeNow,
    });
    const orchestrator = new ProviderAuthorizationOrchestrator(registry, {
      terminalSessionTtlMs: 10_000,
    });

    const [flowA, flowB] = await Promise.all([
      orchestrator.begin({
        extensionId: "built-in/oauth-res",
        providerId: "oauth-res",
        config: { outcome: "fail" },
        loopbackAvailable: false,
      }),
      orchestrator.begin({
        extensionId: "built-in/oauth-res",
        providerId: "oauth-res",
        config: { token: "tok-flow-b" },
        loopbackAvailable: false,
      }),
    ]);
    assert.notEqual(flowA.instanceId, flowB.instanceId);
    assert.deepEqual([flowA.instanceId, flowB.instanceId].sort(), ["oauth-res", "oauth-res-2"]);

    const failedStep = await orchestrator.nextStep(flowA.sessionId);
    assert.equal(failedStep?.type, "failed");

    const flowC = await orchestrator.begin({
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      config: { token: "tok-flow-c" },
      loopbackAvailable: false,
    });
    assert.equal(flowC.instanceId, flowA.instanceId);

    await orchestrator.cancel(flowC.sessionId);

    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/oauth-res",
          providerId: "oauth-res",
          instanceId: flowB.instanceId,
          credentials: { oauth: "hijack-token" },
        }),
      /already reserved/,
    );

    // Completed auth retains the instance ID until commit.
    const doneB = await orchestrator.nextStep(flowB.sessionId);
    assert.equal(doneB?.type, "completed");

    const directConnect = await connectProviderInstance(registry, {
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      credentials: { oauth: "tok-direct" },
      label: "Direct",
    });
    assert.equal(directConnect.instance.id, flowA.instanceId);
    assert.notEqual(directConnect.instance.id, flowB.instanceId);

    const committedB = await connectProviderInstance(registry, {
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      instanceId: flowB.instanceId,
      label: "Flow B",
    });
    assert.equal(committedB.instance.id, flowB.instanceId);
    assert.equal(
      resolveProviderCredentialSlot(flowB.instanceId, "oauth", undefined, { store }),
      "tok-flow-b",
    );
    assert.equal(
      resolveProviderCredentialSlot(directConnect.instance.id, "oauth", undefined, { store }),
      "tok-direct",
    );

    const flowD = await orchestrator.begin({
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      config: { token: "tok-flow-d" },
      loopbackAvailable: false,
    });
    assert.equal(flowD.instanceId, "oauth-res-3");
    await orchestrator.nextStep(flowD.sessionId);

    const flowE = await orchestrator.begin({
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      config: { token: "tok-flow-e" },
      loopbackAvailable: false,
    });
    assert.equal(flowE.instanceId, "oauth-res-4");
    await orchestrator.cancel(flowE.sessionId);

    // Expiry releases the abandoned ID and deletes its secret before reuse.
    fakeNow += 10_000;
    const flowF = await orchestrator.begin({
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      config: { token: "tok-flow-f" },
      loopbackAvailable: false,
    });
    assert.equal(flowF.instanceId, "oauth-res-3");
    assert.equal(
      resolveProviderCredentialSlot("oauth-res-3", "oauth", undefined, { store }),
      undefined,
    );
    await orchestrator.cancel(flowF.sessionId);

    const flowG = await orchestrator.begin({
      extensionId: "built-in/oauth-res",
      providerId: "oauth-res",
      config: { token: "tok-flow-g" },
      loopbackAvailable: false,
    });
    const pendingStep = orchestrator.nextStep(flowG.sessionId);
    const cancelTask = orchestrator.cancel(flowG.sessionId);
    await Promise.all([pendingStep, cancelTask]);
    assert.equal(orchestrator.poll(flowG.sessionId), undefined);
    assert.equal(
      resolveProviderCredentialSlot(flowG.instanceId, "oauth", undefined, { store }),
      undefined,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("connectProviderInstance refuses to overwrite an existing persisted instance when creating a new instance", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-no-overwrite-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-no-overwrite-src-"));
  try {
    const extDir = path.join(srcDir, "race-demo");
    const hookKey = "__spiritExternalWriteHook";
    (globalThis as Record<string, unknown>)[hookKey] = async () => {
      // Simulate an external process persisting "race-demo" while this connect is in testConnection.
      await writeFile(
        path.join(spiritDataDir, "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          providers: [
            {
              id: "race-demo",
              extensionId: "built-in/race-demo",
              provider: "race-demo",
              label: "External Process Instance",
              config: {},
            },
          ],
        }),
        "utf8",
      );
    };

    try {
      await writePreparedProviderExtension(extDir, {
        name: "race-demo",
        main: "index.mjs",
        messages: {
          "en-US": {
            metadata: { displayName: "Race Demo", description: "Desc", keyword: "provider" },
            provider: { displayName: "Race Demo", keyLabel: "API Key" },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider"],
          contributes: {
            providers: [
              {
                id: "race-demo",
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities: ["chat"],
                models: { catalog: false, manual: true },
                credentialSlots: [{ key: "apiKey", required: true }],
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
      "race-demo": {
        createInstance() {
          return {
            chat: { async *streamTurn() {} },
            async testConnection() {
              await globalThis[${JSON.stringify(hookKey)}]();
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

      const { store } = createMemoryKeyringStore();
      store.setPassword(
        PROVIDER_KEYRING_SERVICE,
        providerUnifiedSlotAccount("race-demo", "apiKey"),
        "external-secret",
      );
      const registry = new ProviderHostRegistry({
        spiritDataDir,
        extensionManager: manager,
        keyringStore: store,
      });

      await assert.rejects(
        () =>
          connectProviderInstance(registry, {
            extensionId: "built-in/race-demo",
            providerId: "race-demo",
            label: "New Caller",
            credentials: { apiKey: "new-caller-secret" },
          }),
        /already exists/,
      );

      const onDisk = JSON.parse(
        await readFile(path.join(spiritDataDir, "config.json"), "utf8"),
      ) as { providers: Array<{ id: string; label?: string }> };
      assert.equal(onDisk.providers.length, 1);
      assert.equal(onDisk.providers[0]?.label, "External Process Instance");
      assert.equal(
        resolveProviderCredentialSlot("race-demo", "apiKey", undefined, { store }),
        "external-secret",
      );
    } finally {
      delete (globalThis as Record<string, unknown>)[hookKey];
    }
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("connectProviderInstance aligns test, catalog warmup, persisted config, and reloaded runtime credential resolution per slot", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-cred-replace-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-cred-replace-src-"));
  const probeKey = "__spiritCredentialReplacementProbes";
  const probes: {
    testSlots: Array<{ primaryKey: string | undefined; secondaryKey: string | undefined }>;
    catalogSlots: Array<{ primaryKey: string | undefined; secondaryKey: string | undefined }>;
  } = {
    testSlots: [],
    catalogSlots: [],
  };
  (globalThis as Record<string, unknown>)[probeKey] = probes;

  try {
    const extDir = path.join(srcDir, "cred-slots-demo");
    await writePreparedProviderExtension(extDir, {
      name: "cred-slots-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Cred Slots Demo", description: "Desc", keyword: "provider" },
          provider: {
            displayName: "Cred Slots Demo",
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
              id: "cred-slots-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [
                { key: "primaryKey", required: true },
                { key: "secondaryKey", required: true },
              ],
              configSchema: { type: "object", properties: {}, additionalProperties: false },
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
      "cred-slots-demo": {
        createInstance(ctx) {
          return {
            chat: { async *streamTurn() {} },
            catalog: {
              async list() {
                const primaryKey = await ctx.credentials.get("primaryKey");
                const secondaryKey = await ctx.credentials.get("secondaryKey");
                globalThis[${JSON.stringify(probeKey)}].catalogSlots.push({ primaryKey, secondaryKey });
                return [{ name: "demo-1", capabilities: ["languageModel"] }];
              },
            },
            async testConnection() {
              const primaryKey = await ctx.credentials.get("primaryKey");
              const secondaryKey = await ctx.credentials.get("secondaryKey");
              globalThis[${JSON.stringify(probeKey)}].testSlots.push({ primaryKey, secondaryKey });
              if (primaryKey === "rejected-primary") {
                throw new Error("rejected primary credential");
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

    const { store } = createMemoryKeyringStore();
    store.setPassword("ExtVault", "secondary-ext", "ext-secondary-old");
    const env = {
      OLD_PRIMARY_ENV: "env-primary-old",
      NEW_SECONDARY_ENV: "env-secondary-new",
    };

    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      env,
    });

    const loadRuntimeResolved = async (instanceId: string) => {
      const reloaded = await readExtensionSpiritConfig(spiritDataDir);
      const entry = reloaded.providers.find((item) => item.id === instanceId);
      assert.ok(entry);
      return {
        entry,
        primaryKey: resolveProviderCredentialSlot(
          instanceId,
          "primaryKey",
          entry.credentials?.["primaryKey"],
          { env, store },
        ),
        secondaryKey: resolveProviderCredentialSlot(
          instanceId,
          "secondaryKey",
          entry.credentials?.["secondaryKey"],
          { env, store },
        ),
      };
    };

    const envInst = await connectProviderInstance(registry, {
      extensionId: "built-in/cred-slots-demo",
      providerId: "cred-slots-demo",
      credentialChannels: {
        primaryKey: { env: "OLD_PRIMARY_ENV" },
        secondaryKey: { keyring: { service: "ExtVault", account: "secondary-ext" } },
      },
    });

    probes.testSlots.length = 0;
    probes.catalogSlots.length = 0;
    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/cred-slots-demo",
          providerId: "cred-slots-demo",
          instanceId: envInst.instance.id,
          credentials: { primaryKey: "rejected-primary" },
        }),
      /rejected primary credential/,
    );
    assert.equal(probes.testSlots.length, 1);
    assert.equal(probes.testSlots[0]?.primaryKey, "rejected-primary");
    const afterFail = await loadRuntimeResolved(envInst.instance.id);
    assert.deepEqual(afterFail.entry.credentials, {
      primaryKey: { env: "OLD_PRIMARY_ENV" },
      secondaryKey: { keyring: { service: "ExtVault", account: "secondary-ext" } },
    });
    assert.equal(afterFail.primaryKey, "env-primary-old");

    probes.testSlots.length = 0;
    probes.catalogSlots.length = 0;
    await connectProviderInstance(registry, {
      extensionId: "built-in/cred-slots-demo",
      providerId: "cred-slots-demo",
      instanceId: envInst.instance.id,
      credentials: { primaryKey: "plain-primary-v2", secondaryKey: "   " },
      primeCatalog: true,
    });
    const { entry: afterEnvReplace, ...afterEnvReplaceValues } = await loadRuntimeResolved(
      envInst.instance.id,
    );
    assert.deepEqual(afterEnvReplaceValues, {
      primaryKey: "plain-primary-v2",
      secondaryKey: "ext-secondary-old",
    });
    assert.deepEqual(probes.testSlots, [afterEnvReplaceValues]);
    assert.deepEqual(probes.catalogSlots, [afterEnvReplaceValues]);
    assert.deepEqual(afterEnvReplace.credentials, {
      secondaryKey: { keyring: { service: "ExtVault", account: "secondary-ext" } },
    });

    const explicitInst = await connectProviderInstance(registry, {
      extensionId: "built-in/cred-slots-demo",
      providerId: "cred-slots-demo",
      credentialChannels: {
        primaryKey: { value: "explicit-primary-old" },
        secondaryKey: { keyring: { service: "ExtVault", account: "secondary-ext" } },
      },
    });
    probes.testSlots.length = 0;
    probes.catalogSlots.length = 0;
    await connectProviderInstance(registry, {
      extensionId: "built-in/cred-slots-demo",
      providerId: "cred-slots-demo",
      instanceId: explicitInst.instance.id,
      credentials: { primaryKey: "plain-from-explicit", secondaryKey: "plain-from-ext" },
      primeCatalog: true,
    });
    const { entry: afterExplicitReplace, ...afterExplicitReplaceValues } =
      await loadRuntimeResolved(explicitInst.instance.id);
    assert.deepEqual(afterExplicitReplaceValues, {
      primaryKey: "plain-from-explicit",
      secondaryKey: "plain-from-ext",
    });
    assert.deepEqual(probes.testSlots, [afterExplicitReplaceValues]);
    assert.deepEqual(probes.catalogSlots, [afterExplicitReplaceValues]);
    assert.equal(afterExplicitReplace.credentials, undefined);

    await assert.rejects(
      () =>
        connectProviderInstance(registry, {
          extensionId: "built-in/cred-slots-demo",
          providerId: "cred-slots-demo",
          instanceId: envInst.instance.id,
          credentials: { primaryKey: "secret-should-not-leak" },
          credentialChannels: { primaryKey: { env: "OLD_PRIMARY_ENV" } },
        }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /primaryKey/);
        assert.equal(message.includes("secret-should-not-leak"), false);
        return true;
      },
    );

    probes.testSlots.length = 0;
    await connectProviderInstance(registry, {
      extensionId: "built-in/cred-slots-demo",
      providerId: "cred-slots-demo",
      instanceId: envInst.instance.id,
      credentials: { primaryKey: "plain-primary-v3", secondaryKey: "   " },
      credentialChannels: { secondaryKey: { env: "NEW_SECONDARY_ENV" } },
    });
    const { entry: afterDisjoint, ...afterDisjointValues } = await loadRuntimeResolved(
      envInst.instance.id,
    );
    assert.deepEqual(afterDisjointValues, {
      primaryKey: "plain-primary-v3",
      secondaryKey: "env-secondary-new",
    });
    assert.deepEqual(probes.testSlots, [afterDisjointValues]);
    assert.deepEqual(afterDisjoint.credentials, {
      secondaryKey: { env: "NEW_SECONDARY_ENV" },
    });

    // A cached instance would warm the catalog with stale credentials.
    const cachedConfig = await readExtensionSpiritConfig(spiritDataDir);
    const handleBeforeRotate = await registry.getInstance(cachedConfig, explicitInst.instance.id);
    probes.catalogSlots.length = 0;
    await connectProviderInstance(registry, {
      extensionId: "built-in/cred-slots-demo",
      providerId: "cred-slots-demo",
      instanceId: explicitInst.instance.id,
      credentials: { primaryKey: "plain-rotated-v4" },
      skipTestConnection: true,
      primeCatalog: true,
    });
    assert.equal(handleBeforeRotate.signal.aborted, true);
    assert.equal(probes.catalogSlots.length, 1);
    assert.equal(probes.catalogSlots[0]?.primaryKey, "plain-rotated-v4");
  } finally {
    delete (globalThis as Record<string, unknown>)[probeKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("ProviderAuthorizationOrchestrator clears shadowed explicit channels when re-authorizing an existing instance", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reauth-chan-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reauth-chan-src-"));
  try {
    const extDir = path.join(srcDir, "reauth-demo");
    await writePreparedProviderExtension(extDir, {
      name: "reauth-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Reauth Demo", description: "Desc", keyword: "provider" },
          provider: { displayName: "Reauth Demo" },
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
              id: "reauth-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [
                { key: "oauth", required: true },
                { key: "extra", required: false },
              ],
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
      "reauth-demo": {
        createInstance() {
          return { chat: { async *streamTurn() {} } };
        },
        async *authorize(ctx) {
          if (ctx.config.twoStep) {
            yield {
              type: "device-code",
              verificationUrl: "https://auth.example.invalid/device",
              userCode: "REAUTH-1",
            };
          }
          yield {
            type: "completed",
            credentials: {
              oauth: ctx.config.twoStep ? "cancelled-reauth-token" : "fresh-oauth-token",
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

    const { store } = createMemoryKeyringStore();
    const env = { OLD_OAUTH_ENV: "stale-env-oauth", KEEP_EXTRA_ENV: "keep-extra-secret" };
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      env,
    });
    const orchestrator = new ProviderAuthorizationOrchestrator(registry);

    const initial = await connectProviderInstance(registry, {
      extensionId: "built-in/reauth-demo",
      providerId: "reauth-demo",
      credentialChannels: {
        oauth: { env: "OLD_OAUTH_ENV" },
        extra: { env: "KEEP_EXTRA_ENV" },
      },
      skipTestConnection: true,
    });

    const begun = await orchestrator.begin({
      extensionId: "built-in/reauth-demo",
      providerId: "reauth-demo",
      instanceId: initial.instance.id,
      loopbackAvailable: true,
    });
    assert.equal(begun.step?.type, "completed");

    const reconnected = await connectProviderInstance(registry, {
      extensionId: "built-in/reauth-demo",
      providerId: "reauth-demo",
      instanceId: initial.instance.id,
      skipTestConnection: true,
    });
    const reconnectedChannels = reconnected.instance.credentials;
    assert.deepEqual(reconnectedChannels, {
      extra: { env: "KEEP_EXTRA_ENV" },
    });
    assert.equal(
      resolveProviderCredentialSlot(initial.instance.id, "oauth", undefined, { env, store }) ===
        "fresh-oauth-token",
      true,
    );
    assert.equal(
      resolveProviderCredentialSlot(initial.instance.id, "extra", reconnectedChannels?.["extra"], {
        env,
        store,
      }) === "keep-extra-secret",
      true,
    );

    // Cancelling an existing-instance re-auth while waiting for the config lock must preserve the
    // existing env channel and roll back the newly written keyring token.
    const second = await connectProviderInstance(registry, {
      extensionId: "built-in/reauth-demo",
      providerId: "reauth-demo",
      credentialChannels: {
        oauth: { env: "OLD_OAUTH_ENV" },
      },
      skipTestConnection: true,
    });
    const started = await orchestrator.begin({
      extensionId: "built-in/reauth-demo",
      providerId: "reauth-demo",
      instanceId: second.instance.id,
      config: { twoStep: true },
      loopbackAvailable: true,
    });
    assert.equal(started.step?.type, "device-code");

    let releaseLock!: () => void;
    const lockReleased = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let lockAcquired!: () => void;
    const waitLockAcquired = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });
    const holdLock = withSpiritConfigWriteLock(spiritDataDir, async () => {
      lockAcquired();
      await lockReleased;
    });
    await waitLockAcquired;

    const pendingStep = orchestrator.nextStep(started.sessionId);
    // Allow nextStep to write the keyring slot and block on updateExtensionSpiritConfigLocked.
    await new Promise((resolve) => setTimeout(resolve, 40));
    const cancelTask = orchestrator.cancel(started.sessionId);
    releaseLock();
    const [stepResult] = await Promise.all([pendingStep, cancelTask, holdLock]);

    assert.equal(stepResult, undefined);
    assert.equal(orchestrator.poll(started.sessionId), undefined);
    const persistedAfterCancel = await readExtensionSpiritConfig(spiritDataDir);
    const persistedSecond = persistedAfterCancel.providers.find(
      (entry) => entry.id === second.instance.id,
    );
    assert.deepEqual(persistedSecond?.credentials, { oauth: { env: "OLD_OAUTH_ENV" } });
    assert.equal(
      store.getPassword(
        PROVIDER_KEYRING_SERVICE,
        providerUnifiedSlotAccount(second.instance.id, "oauth"),
      ),
      undefined,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("updateProviderInstance and reconnect without primeCatalog delete stale catalog archive when baseUrl/config changes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spirit-ph-cfg-inval-"));
  const spiritDataDir = path.join(root, "data");
  try {
    const id = "endpoint-demo";
    const extDir = path.join(root, "src", id);
    const label = { message: "provider.displayName" };
    const msg = { displayName: id, description: id, keyword: "provider" };
    const provider = {
      id,
      displayName: label,
      icon: { type: "file", path: "icon.svg" },
      capabilities: ["chat", "catalog"],
      models: { catalog: true, manual: false },
      credentialSlots: [{ key: "apiKey", required: true }],
      connectForm: { fields: [{ key: "baseUrl", kind: "string", target: "config", label }] },
      catalogTtl: "1h",
    };
    await writePreparedProviderExtension(extDir, {
      name: id,
      main: "index.mjs",
      messages: { "en-US": { metadata: msg, provider: msg } },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: { providers: [provider] },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `export function activate(){return{providers:{"endpoint-demo":{createInstance(ctx){const b=String(ctx.config.baseUrl??"");return{chat:{async *streamTurn(){}},catalog:{async list(){return[{name:b.includes("b.test")?"model-b":"model-a",capabilities:["languageModel"]}];}}};}}}};}`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: createMemoryKeyringStore().store,
    });
    const connect = (baseUrl: string, extra?: Record<string, unknown>) =>
      connectProviderInstance(registry, {
        extensionId: `built-in/${id}`,
        providerId: id,
        skipTestConnection: true,
        config: { baseUrl },
        ...extra,
      });
    const update = (patch: Omit<Parameters<typeof updateProviderInstance>[1], "instanceId">) =>
      updateProviderInstance(registry, { instanceId: id, ...patch });
    const archived = async () => (await registry.archive.read(id))?.models[0]?.name;

    await connect("https://a.test", { credentials: { apiKey: "k" }, primeCatalog: true });
    assert.equal(await archived(), "model-a");

    await update({ label: "Primary", config: { baseUrl: "https://a.test" } });
    assert.equal(await archived(), "model-a");
    const updated = await update({ config: { baseUrl: "https://b.test" } });
    assert.equal(await archived(), undefined);
    assert.equal((await registry.inspectInstances(updated.config))[0]?.catalog?.state, "unloaded");

    await registry.refreshCatalog(updated.config, id, { force: true });
    const same = await connect("https://b.test", { instanceId: id, primeCatalog: false });
    assert.equal(same.archive?.models[0]?.name, "model-b");
    const changed = await connect("https://c.test", { instanceId: id, primeCatalog: false });
    assert.equal(changed.archive, undefined);
    assert.equal(await archived(), undefined);
    assert.equal((await registry.inspectInstances(changed.config))[0]?.catalog?.state, "unloaded");
    await registry.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
