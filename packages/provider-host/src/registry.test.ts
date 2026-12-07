import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import type { ExtensionSpiritConfigCore } from "@spiritagent/config/provider-config";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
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
