import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import type { ExtensionSpiritConfigCore } from "@spiritagent/config/provider-config";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
  setProviderCredentialSlotLocked,
} from "@spiritagent/config/provider-credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";
import { ModelKnobValidationError, type ProviderStreamEvent } from "@spiritagent/provider";

import { ProviderInstanceUnavailableError } from "./errors.js";
import { ProviderHostRegistry } from "./registry.js";
import { createMemoryKeyringStore, writePreparedProviderExtension } from "./test-helpers.js";

function baseMessages(displayName: string) {
  return {
    "en-US": {
      metadata: { displayName, description: "Test provider.", keyword: "provider" },
      provider: { displayName, keyLabel: "API Key" },
    },
  };
}

test("inspectInstances tolerates missing, disabled, and mismatched extensions with zero activation", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-inspect-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-inspect-src-"));
  const markerKey = "__spiritInspectZeroActivation";
  try {
    (globalThis as Record<string, unknown>)[markerKey] = false;
    const extDir = path.join(srcDir, "demo-ext");
    await writePreparedProviderExtension(extDir, {
      name: "demo-ext",
      main: "index.mjs",
      messages: baseMessages("Demo Provider"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "demo",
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
        "index.mjs": `globalThis.${markerKey} = true; export function activate() { return {}; }\n`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
    await manager.setEnabled("built-in/demo-ext", false);

    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "missing-inst",
          extensionId: "built-in/not-installed",
          provider: "nope",
          config: {},
          models: [],
        },
        {
          id: "ext-disabled-inst",
          extensionId: "built-in/demo-ext",
          provider: "demo",
          config: {},
          models: [],
        },
        {
          id: "inst-disabled",
          extensionId: "built-in/demo-ext",
          provider: "demo",
          enabled: false,
          config: {},
          models: [],
        },
      ],
    };

    const inspected = await registry.inspectInstances(config);
    assert.equal(inspected.length, 3);
    assert.equal(inspected[0]?.status, "unavailable");
    assert.equal(inspected[0]?.unavailableReason, "extension-missing");
    assert.equal(inspected[1]?.status, "unavailable");
    assert.equal(inspected[1]?.unavailableReason, "extension-disabled");
    assert.equal(inspected[2]?.status, "unavailable");
    assert.equal(inspected[2]?.unavailableReason, "instance-disabled");
    assert.equal((globalThis as Record<string, unknown>)[markerKey], false);
  } finally {
    delete (globalThis as Record<string, unknown>)[markerKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("getInstance enforces capability parity, scoped credentials, knob fail-fast, providerState isolation, and catalog refresh without config.json writeback", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-live-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-live-src-"));
  const stateKey = "__spiritRegLiveState";
  try {
    const tracker = {
      catalogCalls: 0,
      catalogShouldFail: false,
      unusedActivated: false,
      receivedMessages: [] as unknown[],
      receivedKnobs: undefined as unknown,
      undeclaredSlotError: "",
    };
    (globalThis as Record<string, unknown>)[stateKey] = tracker;

    // 1. Working provider extension
    const goodDir = path.join(srcDir, "good-provider");
    await writePreparedProviderExtension(goodDir, {
      name: "good-provider",
      main: "index.mjs",
      messages: baseMessages("Good Provider"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "good",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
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
              catalogTtl: "1h",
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
      good: {
        async createInstance(ctx) {
          try {
            await ctx.credentials.get("undeclaredSlot");
          } catch (err) {
            globalThis.${stateKey}.undeclaredSlotError = err.message;
          }
          return {
            chat: {
              async *streamTurn(req) {
                globalThis.${stateKey}.receivedMessages = req.messages;
                globalThis.${stateKey}.receivedKnobs = req.knobs;
                yield { type: "text-delta", delta: "ok" };
                yield {
                  type: "finish",
                  result: {
                    assistant: { role: "assistant", content: [{ type: "text", text: "ok" }] },
                    usage: { inputTokens: 10, outputTokens: 2 },
                    finishReason: "stop",
                  },
                };
              },
            },
            catalog: {
              async list() {
                globalThis.${stateKey}.catalogCalls += 1;
                await new Promise((resolve) => setTimeout(resolve, 20));
                if (globalThis.${stateKey}.catalogShouldFail) {
                  throw new Error("offline");
                }
                return [
                  {
                    name: "model-alpha",
                    capabilities: ["languageModel"],
                    contextLength: 64000,
                    effort: { values: ["low", "high"], default: "low" },
                  },
                ];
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

    // 2. Unused provider extension (must NEVER be activated by refreshAllConfiguredCatalogs)
    const unusedDir = path.join(srcDir, "unused-provider");
    await writePreparedProviderExtension(unusedDir, {
      name: "unused-provider",
      main: "index.mjs",
      messages: baseMessages("Unused Provider"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "unused",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [],
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `globalThis.${stateKey}.unusedActivated = true; export function activate() { return {}; }\n`,
      },
    });

    // 3. Capability-mismatch provider extension (declares chat+jsonSchema, omits jsonSchema)
    const badCapDir = path.join(srcDir, "mismatch-provider");
    await writePreparedProviderExtension(badCapDir, {
      name: "mismatch-provider",
      main: "index.mjs",
      messages: baseMessages("Mismatch Provider"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "mismatch",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "jsonSchema"],
              models: { catalog: false, manual: true },
              credentialSlots: [],
              connectForm: { fields: [] },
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
      mismatch: {
        createInstance() {
          return {
            chat: { async *streamTurn() {} },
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
    await manager.installPreparedDirectory({ preparedDirectoryPath: goodDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: unusedDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: badCapDir });

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("good", "apiKey"),
      "k-1",
    );

    let currentNow = 1_000_000;
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      now: () => currentNow,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "good",
          extensionId: "built-in/good-provider",
          provider: "good",
          config: {},
          models: [
            { name: "model-alpha", effort: "high" },
            { name: "bad-knob", effort: "xhigh" },
          ],
        },
        {
          id: "mismatch",
          extensionId: "built-in/mismatch-provider",
          provider: "mismatch",
          config: {},
          models: [],
        },
      ],
    };

    const configFile = path.join(spiritDataDir, "config.json");
    const initialConfigText = `${JSON.stringify(config, null, 2)}\n`;
    await writeFile(configFile, initialConfigText, "utf8");

    // Capability mismatch throws ProviderInstanceUnavailableError("capability-mismatch")
    await assert.rejects(
      () => registry.getInstance(config, "mismatch"),
      (err: unknown) =>
        err instanceof ProviderInstanceUnavailableError && err.reason === "capability-mismatch",
    );

    // Concurrent catalog refresh deduplicates into a single provider.catalog.list() call
    const [r1, r2] = await Promise.all([
      registry.refreshCatalog(config, "good"),
      registry.refreshCatalog(config, "good"),
    ]);
    assert.equal(tracker.catalogCalls, 1);
    assert.equal(r1?.models[0]?.name, "model-alpha");
    assert.equal(r2?.models[0]?.name, "model-alpha");
    // Scoped credentials rejected undeclared slot
    assert.match(tracker.undeclaredSlotError, /not declared/);
    // config.json was NEVER modified by catalog refresh
    assert.equal(await readFile(configFile, "utf8"), initialConfigText);

    // Offline fallback returns stale archive when TTL expires and refresh fails
    currentNow += 2 * 3_600_000;
    tracker.catalogShouldFail = true;
    const staleFallback = await registry.refreshCatalog(config, "good");
    assert.equal(staleFallback?.models[0]?.name, "model-alpha");

    // refreshAllConfiguredCatalogs NEVER activates unconfigured extensions
    await registry.refreshAllConfiguredCatalogs(config);
    assert.equal(tracker.unusedActivated, false);

    // streamChatTurn isolates providerState by producer.instanceId and sends resolved knobs
    const events: ProviderStreamEvent[] = [];
    for await (const event of registry.streamChatTurn(config, {
      instanceId: "good",
      modelName: "model-alpha",
      purpose: "agent",
      system: ["sys"],
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "from-same" }],
          providerState: {
            producer: { instanceId: "good", model: "model-alpha" },
            data: { keep: true },
          },
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "from-other" }],
          providerState: {
            producer: { instanceId: "other-inst", model: "m" },
            data: { secret: true },
          },
        },
      ],
      tools: [],
    })) {
      events.push(event);
    }
    assert.equal(
      events.some((e) => e.type === "finish"),
      true,
    );
    assert.deepEqual(tracker.receivedKnobs, { effort: "high" });
    const received = tracker.receivedMessages as Array<{ providerState?: unknown }>;
    assert.ok(received[0]?.providerState);
    assert.equal(received[1]?.providerState, undefined);

    // Fail-fast knob validation without mutating config when stored effort violates profile
    const invalidKnobConfig: ExtensionSpiritConfigCore = {
      ...config,
      providers: [
        {
          ...config.providers[0]!,
          models: [{ name: "model-alpha", effort: "max" }],
        },
      ],
    };
    await assert.rejects(async () => {
      const stream = registry.streamChatTurn(invalidKnobConfig, {
        instanceId: "good",
        modelName: "model-alpha",
        purpose: "agent",
        system: [],
        messages: [],
        tools: [],
      });
      await stream[Symbol.asyncIterator]().next();
    }, ModelKnobValidationError);
    // Stored config entry remains untouched
    assert.equal(invalidKnobConfig.providers[0]?.models[0]?.effort, "max");

    await registry.dispose();
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("isProviderInstanceConfigured gates requiresProviderInstance and createExtensionProviderAccessor isolates extensions", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-gate-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-gate-src-"));
  try {
    const extA = path.join(srcDir, "ext-a");
    await writePreparedProviderExtension(extA, {
      name: "ext-a",
      messages: baseMessages("Ext A"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "prov-a",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: true }],
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: { "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
    });

    const extB = path.join(srcDir, "ext-b");
    await writePreparedProviderExtension(extB, {
      name: "ext-b",
      messages: baseMessages("Ext B"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "prov-b",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [], // no-auth provider (0 required slots)
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: { "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extA });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extB });

    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "inst-a",
          extensionId: "built-in/ext-a",
          provider: "prov-a",
          config: { region: "us" },
          models: [],
        },
        { id: "inst-b", extensionId: "built-in/ext-b", provider: "prov-b", config: {}, models: [] },
      ],
    };

    // inst-a missing required apiKey -> false; inst-b has 0 required slots -> true
    assert.equal(
      await registry.isProviderInstanceConfigured(config, "built-in/ext-a", "prov-a"),
      false,
    );
    assert.equal(
      await registry.isProviderInstanceConfigured(config, "built-in/ext-b", "prov-b"),
      true,
    );

    // Populate inst-a apiKey -> now configured
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("inst-a", "apiKey"),
      "secret-a",
    );
    assert.equal(
      await registry.isProviderInstanceConfigured(config, "built-in/ext-a", "prov-a"),
      true,
    );

    // Extension provider accessor only exposes instances belonging to its own extensionId
    const accessorA = registry.createExtensionProviderAccessor("built-in/ext-a", () => config);
    const listedA = await accessorA.listInstances();
    assert.deepEqual(
      listedA.map((item) => item.instanceId),
      ["inst-a"],
    );
    assert.equal(await accessorA.getCredential("inst-a", "apiKey"), "secret-a");
    await assert.rejects(
      () => accessorA.getCredential("inst-b", "apiKey"),
      /not available to extension/,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("disposeInstance clears activationFailures and refreshCatalog applies each caller's throwOnError independently", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-fail-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-fail-src-"));
  try {
    const extDir = path.join(srcDir, "flaky-demo");
    await writePreparedProviderExtension(extDir, {
      name: "flaky-demo",
      main: "index.mjs",
      messages: baseMessages("Flaky Demo"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "flaky-demo",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [{ key: "apiKey", required: true }],
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
let catalogFetches = 0;
export function activate() {
  return {
    providers: {
      "flaky-demo": {
        async createInstance(ctx) {
          const key = await ctx.credentials.get("apiKey");
          if (key === "broken") {
            throw new Error("missing valid key");
          }
          return {
            chat: { async *streamTurn() {} },
            catalog: {
              async list() {
                catalogFetches += 1;
                globalThis.spiritFlakyCatalogFetches = catalogFetches;
                await new Promise((r) => setTimeout(r, 20));
                if (key === "fail-catalog") {
                  throw new Error("upstream catalog down");
                }
                return [{ name: "m1", capabilities: ["languageModel"] }];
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

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("flaky-1", "apiKey"),
      "broken",
    );

    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "flaky-1",
          extensionId: "built-in/flaky-demo",
          provider: "flaky-demo",
          config: {},
          models: [],
        },
      ],
    };

    // Initial activation fails and records activationFailure
    await assert.rejects(() => registry.getInstance(config, "flaky-1"), /missing valid key/);
    const failedInspect = await registry.inspectInstances(config);
    assert.equal(failedInspect[0]?.status, "unavailable");
    assert.equal(failedInspect[0]?.unavailableReason, "activation-failed");
    assert.equal(failedInspect[0]?.credentialsConfigured, true);

    // Fixing keyring secret + disposeInstance immediately clears stale activationFailure
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("flaky-1", "apiKey"),
      "fail-catalog",
    );
    await registry.disposeInstance("flaky-1");
    const recoveredInspect = await registry.inspectInstances(config);
    assert.equal(recoveredInspect[0]?.status, "ready");
    assert.equal(recoveredInspect[0]?.credentialsConfigured, true);

    // Concurrent refreshCatalog callers with throwOnError: false vs true share one fetch
    // and each receives its own error/fallback policy.
    (globalThis as Record<string, unknown>)["spiritFlakyCatalogFetches"] = 0;
    const silentPromise = registry.refreshCatalog(config, "flaky-1", {
      force: true,
      throwOnError: false,
    });
    const strictPromise = registry.refreshCatalog(config, "flaky-1", {
      force: true,
      throwOnError: true,
    });

    const silentResult = await silentPromise;
    assert.equal(silentResult, undefined);
    await assert.rejects(() => strictPromise, /upstream catalog down/);
    assert.equal((globalThis as Record<string, unknown>)["spiritFlakyCatalogFetches"], 1);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("inspectInstances reports credentialsConfigured accurately without activating extensions", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-creds-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-creds-src-"));
  try {
    const extDir = path.join(srcDir, "creds-ext");
    await writePreparedProviderExtension(extDir, {
      name: "creds-demo",
      main: "index.mjs",
      messages: {
        "en-US": {
          metadata: { displayName: "Creds Demo", description: "Creds demo.", keyword: "provider" },
          provider: { displayName: "Creds Demo", optionalDisplayName: "Optional Creds" },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "required-cred",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [
                { key: "apiKey", required: true },
                { key: "orgId", required: false },
              ],
              connectForm: { fields: [] },
            },
            {
              id: "optional-only",
              displayName: { message: "provider.optionalDisplayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: false }],
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `export function activate() { throw new Error("must not activate"); }`,
      },
    });

    const manager = createHostExtensionManager({ spiritDataDir });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
    const { store } = createMemoryKeyringStore();
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      env: {},
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "missing-key",
          extensionId: "built-in/creds-demo",
          provider: "required-cred",
          config: {},
          models: [{ name: "m1" }],
        },
        {
          id: "has-key",
          extensionId: "built-in/creds-demo",
          provider: "required-cred",
          config: {},
          credentials: { apiKey: { value: "secret" } },
          models: [{ name: "m1" }],
        },
        {
          id: "optional-inst",
          extensionId: "built-in/creds-demo",
          provider: "optional-only",
          config: {},
          models: [{ name: "m1" }],
        },
      ],
    };

    const inspected = await registry.inspectInstances(config);
    assert.equal(inspected.find((i) => i.id === "missing-key")?.credentialsConfigured, false);
    assert.equal(inspected.find((i) => i.id === "has-key")?.credentialsConfigured, true);
    assert.equal(inspected.find((i) => i.id === "optional-inst")?.credentialsConfigured, true);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("refreshCatalog stamps post-rotation credentialFingerprint when catalog.list rotates a credential slot", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-cat-rot-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-cat-rot-src-"));
  const stateKey = "__spiritRegCatalogRotateState";
  try {
    const tracker = {
      receivedKnobs: undefined as unknown,
    };
    (globalThis as Record<string, unknown>)[stateKey] = tracker;

    const extDir = path.join(srcDir, "rotating-catalog");
    await writePreparedProviderExtension(extDir, {
      name: "rotating-catalog",
      main: "index.mjs",
      messages: baseMessages("Rotating Catalog"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "rotating",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [{ key: "oauth", required: true }],
              connectForm: { fields: [] },
              catalogTtl: "1h",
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
      rotating: {
        createInstance(ctx) {
          return {
            chat: {
              async *streamTurn(req) {
                globalThis.${stateKey}.receivedKnobs = req.knobs;
                yield {
                  type: "finish",
                  result: {
                    assistant: { role: "assistant", content: [{ type: "text", text: "ok" }] },
                    usage: { inputTokens: 1, outputTokens: 1 },
                    finishReason: "stop",
                  },
                };
              },
            },
            catalog: {
              async list() {
                await ctx.credentials.update("oauth", () => "token-v2");
                return [
                  {
                    name: "model-alpha",
                    capabilities: ["languageModel"],
                    contextLength: 128000,
                    effort: { values: ["low", "high"], default: "low" },
                  },
                ];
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

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("rot-inst", "oauth"),
      "token-v1",
    );

    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      now: () => 2_000_000,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "rot-inst",
          extensionId: "built-in/rotating-catalog",
          provider: "rotating",
          config: {},
          models: [{ name: "model-alpha", effort: "high" }],
        },
      ],
    };

    const contribution = { credentialSlots: [{ key: "oauth", required: true }] };
    const preFingerprint = registry.computeInstanceCredentialFingerprint(
      config.providers[0]!,
      contribution,
    );

    const written = await registry.refreshCatalog(config, "rot-inst");
    const postFingerprint = registry.computeInstanceCredentialFingerprint(
      config.providers[0]!,
      contribution,
    );

    assert.notEqual(postFingerprint, preFingerprint);
    assert.equal(written?.credentialFingerprint, postFingerprint);
    assert.equal(
      (await registry.archive.read("rot-inst", postFingerprint))?.models[0]?.name,
      "model-alpha",
    );

    const inspected = await registry.inspectInstances(config);
    assert.equal(inspected[0]?.models[0]?.profileSource, "catalog");
    assert.equal(inspected[0]?.models[0]?.profile?.contextLength, 128000);

    for await (const _event of registry.streamChatTurn(config, {
      instanceId: "rot-inst",
      modelName: "model-alpha",
      purpose: "agent",
      system: [],
      messages: [],
      tools: [],
    })) {
      // consume
    }
    assert.deepEqual(tracker.receivedKnobs, { effort: "high" });

    await registry.dispose();
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("credentials.update re-stamps archive on in-place rotation while wipe and external replacement still invalidate", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-cred-rot-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-cred-rot-src-"));
  const stateKey = "__spiritRegCredRotateState";
  try {
    const tracker = {
      mode: "noop" as "noop" | "rotate" | "wipe" | "recreate",
      nextToken: "token-v2",
      receivedKnobs: [] as unknown[],
    };
    (globalThis as Record<string, unknown>)[stateKey] = tracker;

    const extDir = path.join(srcDir, "turn-rotating");
    await writePreparedProviderExtension(extDir, {
      name: "turn-rotating",
      main: "index.mjs",
      messages: baseMessages("Turn Rotating"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "turn-rot",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [{ key: "oauth", required: true }],
              connectForm: { fields: [] },
              catalogTtl: "1h",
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
      "turn-rot": {
        createInstance(ctx) {
          return {
            chat: {
              async *streamTurn(req) {
                const state = globalThis.${stateKey};
                state.receivedKnobs.push(req.knobs);
                if (state.mode === "rotate" || state.mode === "recreate") {
                  await ctx.credentials.update("oauth", () => state.nextToken);
                } else if (state.mode === "wipe") {
                  await ctx.credentials.update("oauth", () => undefined);
                }
                yield {
                  type: "finish",
                  result: {
                    assistant: { role: "assistant", content: [{ type: "text", text: "ok" }] },
                    usage: { inputTokens: 1, outputTokens: 1 },
                    finishReason: "stop",
                  },
                };
              },
            },
            catalog: {
              async list() {
                return [
                  {
                    name: "model-alpha",
                    capabilities: ["languageModel"],
                    contextLength: 128000,
                    effort: { values: ["low", "high"], default: "low" },
                  },
                ];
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

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("turn-inst", "oauth"),
      "token-v1",
    );

    let currentNow = 1_000_000;
    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      now: () => currentNow,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "turn-inst",
          extensionId: "built-in/turn-rotating",
          provider: "turn-rot",
          config: {},
          models: [{ name: "model-alpha", effort: "high" }],
        },
      ],
    };

    const contribution = { credentialSlots: [{ key: "oauth", required: true }] };
    const runTurn = async () => {
      for await (const _event of registry.streamChatTurn(config, {
        instanceId: "turn-inst",
        modelName: "model-alpha",
        purpose: "agent",
        system: [],
        messages: [],
        tools: [],
      })) {
        // consume
      }
    };

    // 1. Seed catalog archive under token-v1
    const initialArchive = await registry.refreshCatalog(config, "turn-inst");
    assert.ok(initialArchive);
    assert.equal(initialArchive.fetchedAtUnixMs, 1_000_000);
    assert.equal(initialArchive.ttlMs, 3_600_000);

    // 2. In-place token rotation during a turn re-stamps the archive preserving metadata
    currentNow = 1_500_000;
    tracker.mode = "rotate";
    tracker.nextToken = "token-v2";
    await runTurn();

    const fp2 = registry.computeInstanceCredentialFingerprint(config.providers[0]!, contribution);
    assert.notEqual(fp2, initialArchive.credentialFingerprint);
    const restamped = await registry.archive.read("turn-inst", fp2);
    assert.ok(restamped);
    assert.equal(restamped.credentialFingerprint, fp2);
    assert.equal(restamped.fetchedAtUnixMs, initialArchive.fetchedAtUnixMs);
    assert.equal(restamped.ttlMs, initialArchive.ttlMs);
    assert.deepEqual(restamped.models, initialArchive.models);
    assert.equal(
      await registry.archive.read("turn-inst", initialArchive.credentialFingerprint),
      undefined,
    );

    const afterRotateInspect = await registry.inspectInstances(config);
    assert.equal(afterRotateInspect[0]?.models[0]?.profileSource, "catalog");

    // Next turn still resolves knobs from the re-stamped archive
    tracker.mode = "noop";
    await runTurn();
    assert.deepEqual(tracker.receivedKnobs, [{ effort: "high" }, { effort: "high" }]);

    // 3. Terminal wipe (returning undefined) invalidates the archive
    tracker.mode = "wipe";
    await runTurn();
    const afterWipeInspect = await registry.inspectInstances(config);
    assert.equal(afterWipeInspect[0]?.models[0]?.profileSource, "unknown");

    // Writing a new token into a previously empty slot must NOT resurrect the wiped archive
    tracker.mode = "recreate";
    tracker.nextToken = "token-v3";
    await runTurn();
    const afterRecreateInspect = await registry.inspectInstances(config);
    assert.equal(afterRecreateInspect[0]?.models[0]?.profileSource, "unknown");

    // 4. Refresh under token-v3, then externally replace the slot (reconnect path) -> invalidates
    await registry.refreshCatalog(config, "turn-inst", { force: true });
    assert.equal((await registry.inspectInstances(config))[0]?.models[0]?.profileSource, "catalog");

    await setProviderCredentialSlotLocked(
      spiritDataDir,
      "turn-inst",
      "oauth",
      "token-reconnected",
      { store },
    );
    assert.equal((await registry.inspectInstances(config))[0]?.models[0]?.profileSource, "unknown");

    // Subsequent in-place rotation after external replacement must NOT resurrect stale archive
    tracker.mode = "rotate";
    tracker.nextToken = "token-reconnected-2";
    await runTurn();
    assert.equal((await registry.inspectInstances(config))[0]?.models[0]?.profileSource, "unknown");

    await registry.dispose();
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("refreshCatalog serializes archive writes with concurrent credentials.update restamps", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-race-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-race-src-"));
  const stateKey = "__spiritRegArchiveRaceState";
  try {
    let releaseCatalog!: () => void;
    const catalogPaused = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    let catalogStarted!: () => void;
    const catalogEntered = new Promise<void>((resolve) => {
      catalogStarted = resolve;
    });
    let triggerRotate!: () => Promise<void>;

    (globalThis as Record<string, unknown>)[stateKey] = {
      onCatalogEnter: () => catalogStarted(),
      waitForRelease: () => catalogPaused,
      setTriggerRotate: (fn: () => Promise<void>) => {
        triggerRotate = fn;
      },
    };

    const extDir = path.join(srcDir, "race-ext");
    await writePreparedProviderExtension(extDir, {
      name: "race-ext",
      main: "index.mjs",
      messages: baseMessages("Race Ext"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "race",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["catalog"],
              models: { catalog: true, manual: false },
              credentialSlots: [{ key: "oauth", required: true }],
              connectForm: { fields: [] },
              catalogTtl: "1h",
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
      race: {
        createInstance(ctx) {
          globalThis.${stateKey}.setTriggerRotate(async () => {
            await ctx.credentials.update("oauth", () => "token-v2");
          });
          return {
            catalog: {
              async list() {
                globalThis.${stateKey}.onCatalogEnter();
                await globalThis.${stateKey}.waitForRelease();
                return [{ name: "model-race", capabilities: ["languageModel"] }];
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

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("race-inst", "oauth"),
      "token-v1",
    );

    const registry = new ProviderHostRegistry({
      spiritDataDir,
      extensionManager: manager,
      keyringStore: store,
      now: () => 4_000_000,
    });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "race-inst",
          extensionId: "built-in/race-ext",
          provider: "race",
          config: {},
          models: [{ name: "model-race" }],
        },
      ],
    };

    const refreshPromise = registry.refreshCatalog(config, "race-inst", { force: true });
    await catalogEntered;

    // Interleave credential rotation right as catalog.list completes so both race to write the archive.
    const rotatePromise = triggerRotate();
    releaseCatalog();
    await Promise.all([refreshPromise, rotatePromise]);

    const inspected = await registry.inspectInstances(config);
    assert.equal(inspected[0]?.models[0]?.profileSource, "catalog");

    await registry.dispose();
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("disposeInstance with abortInFlight: false retires an active stream without aborting it and disposes on completion", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-retire-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-retire-src-"));
  const stateKey = "__spiritRegRetireState";
  try {
    let releaseStream!: () => void;
    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    let streamEnteredResolve!: () => void;
    const streamEntered = new Promise<void>((resolve) => {
      streamEnteredResolve = resolve;
    });
    const state = {
      disposedEndpoints: [] as string[],
      seenAborted: false,
      onStreamEntered: streamEnteredResolve,
      streamGate,
    };
    (globalThis as Record<string, unknown>)[stateKey] = state;

    const extDir = path.join(srcDir, "retire-ext");
    await writePreparedProviderExtension(extDir, {
      name: "retire-ext",
      main: "index.mjs",
      messages: baseMessages("Retire Ext"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "retire",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [],
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  const state = globalThis[${JSON.stringify(stateKey)}];
  return {
    providers: {
      retire: {
        createInstance(ctx) {
          const endpoint = String(ctx.config.baseUrl ?? "");
          return {
            describeModel(name) {
              return name === "m1" ? { name, capabilities: ["languageModel"] } : undefined;
            },
            chat: {
              async *streamTurn(req) {
                if (endpoint === "https://v1.invalid") {
                  state.onStreamEntered();
                  await state.streamGate;
                  state.seenAborted = req.signal.aborted;
                }
                yield { type: "text-delta", delta: endpoint };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text: endpoint }],
                    },
                    finishReason: "stop",
                    usage: { inputTokens: 1, outputTokens: 1 },
                  },
                };
              },
            },
            dispose() {
              state.disposedEndpoints.push(endpoint);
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
    const registry = new ProviderHostRegistry({ spiritDataDir, extensionManager: manager });

    const configV1: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "inst-1",
          extensionId: "built-in/retire-ext",
          provider: "retire",
          config: { baseUrl: "https://v1.invalid" },
          models: [{ name: "m1" }],
        },
      ],
    };
    const configV2: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "inst-1",
          extensionId: "built-in/retire-ext",
          provider: "retire",
          config: { baseUrl: "https://v2.invalid" },
          models: [{ name: "m1" }],
        },
      ],
    };

    const collectV1 = (async () => {
      const texts: string[] = [];
      for await (const ev of registry.streamChatTurn(configV1, {
        instanceId: "inst-1",
        modelName: "m1",
        purpose: "agent",
        system: [],
        messages: [],
        tools: [],
      })) {
        if (ev.type === "text-delta") texts.push(ev.delta);
      }
      return texts;
    })();

    await streamEntered;
    await registry.disposeInstance("inst-1", { abortInFlight: false });
    assert.deepEqual(state.disposedEndpoints, []);

    // While v1 is retired with an active stream, inspectInstances still preserves describeModel.
    const inspectedWhileRetired = await registry.inspectInstances(configV2);
    assert.equal(inspectedWhileRetired[0]?.models[0]?.profileSource, "described");
    assert.deepEqual(inspectedWhileRetired[0]?.models[0]?.profile?.capabilities, ["languageModel"]);

    // Next turn on v2 uses a fresh instance without disturbing v1.
    const textsV2: string[] = [];
    for await (const ev of registry.streamChatTurn(configV2, {
      instanceId: "inst-1",
      modelName: "m1",
      purpose: "agent",
      system: [],
      messages: [],
      tools: [],
    })) {
      if (ev.type === "text-delta") textsV2.push(ev.delta);
    }
    assert.deepEqual(textsV2, ["https://v2.invalid"]);

    releaseStream();
    assert.deepEqual(await collectV1, ["https://v1.invalid"]);
    assert.equal(state.seenAborted, false);
    assert.deepEqual(state.disposedEndpoints, ["https://v1.invalid"]);

    await registry.dispose();
    assert.deepEqual(state.disposedEndpoints, ["https://v1.invalid", "https://v2.invalid"]);
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test("explicit disposeInstance and registry.dispose abort retired instances once and await async teardown", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-retire-abort-"));
  const srcDir = await mkdtemp(path.join(tmpdir(), "spirit-ph-reg-retire-abort-src-"));
  const stateKey = "__spiritRegRetireAbortState";
  try {
    let streamEnteredResolve!: () => void;
    const streamEntered = new Promise<void>((resolve) => {
      streamEnteredResolve = resolve;
    });
    let releaseAsyncDispose!: () => void;
    const asyncDisposeGate = new Promise<void>((resolve) => {
      releaseAsyncDispose = resolve;
    });
    const state = {
      disposeCount: 0,
      asyncDisposeCompleted: false,
      abortedInStream: false,
      onStreamEntered: streamEnteredResolve,
      asyncDisposeGate,
    };
    (globalThis as Record<string, unknown>)[stateKey] = state;

    const extDir = path.join(srcDir, "retire-abort-ext");
    await writePreparedProviderExtension(extDir, {
      name: "retire-abort-ext",
      main: "index.mjs",
      messages: baseMessages("Retire Abort Ext"),
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "retire-abort",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [],
              connectForm: { fields: [] },
            },
          ],
        },
      },
      files: {
        "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "index.mjs": `
export function activate() {
  const state = globalThis[${JSON.stringify(stateKey)}];
  return {
    providers: {
      "retire-abort": {
        createInstance() {
          return {
            chat: {
              async *streamTurn(req) {
                state.onStreamEntered();
                await new Promise((resolve) => {
                  if (req.signal.aborted) {
                    resolve();
                    return;
                  }
                  req.signal.addEventListener("abort", () => resolve(), { once: true });
                });
                state.abortedInStream = req.signal.aborted;
              },
            },
            async dispose() {
              state.disposeCount += 1;
              await state.asyncDisposeGate;
              state.asyncDisposeCompleted = true;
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
    const registry = new ProviderHostRegistry({ spiritDataDir, extensionManager: manager });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "inst-retire",
          extensionId: "built-in/retire-abort-ext",
          provider: "retire-abort",
          config: {},
          models: [{ name: "m1" }],
        },
      ],
    };

    const streamPromise = (async () => {
      const drained: ProviderStreamEvent[] = [];
      for await (const ev of registry.streamChatTurn(config, {
        instanceId: "inst-retire",
        modelName: "m1",
        purpose: "agent",
        system: [],
        messages: [],
        tools: [],
      })) {
        drained.push(ev);
      }
      return drained;
    })();

    await streamEntered;
    // Soft-retire first (e.g. reconnect while busy)
    await registry.disposeInstance("inst-retire", { abortInFlight: false });
    assert.equal(state.disposeCount, 0);

    // Explicit disposeInstance (disconnect/disable) MUST abort the retired handle AND await async dispose once
    let explicitResolved = false;
    const explicitDispose = registry.disposeInstance("inst-retire").then(() => {
      explicitResolved = true;
    });
    await streamPromise;
    assert.equal(state.abortedInStream, true);
    // Async dispose gate has not opened yet, so disposeInstance must still be waiting
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(explicitResolved, false);

    // Concurrent registry.dispose() must share the same teardown promise and NOT double-dispose
    let registryDisposeResolved = false;
    const regDispose = registry.dispose().then(() => {
      registryDisposeResolved = true;
    });
    releaseAsyncDispose();
    await Promise.all([explicitDispose, regDispose]);

    assert.equal(explicitResolved, true);
    assert.equal(registryDisposeResolved, true);
    assert.equal(state.asyncDisposeCompleted, true);
    assert.equal(state.disposeCount, 1);
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});
