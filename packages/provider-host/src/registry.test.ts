import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test, vi } from "vitest";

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
import {
  createMemoryKeyringStore,
  deferred,
  providerWorkspace,
  writePreparedProviderExtension,
} from "./test-helpers.js";

function baseMessages(displayName: string) {
  return {
    "en-US": {
      metadata: { displayName, description: "Test provider.", keyword: "provider" },
      provider: { displayName, keyLabel: "API Key" },
    },
  };
}

test("inspectInstances tolerates missing, disabled, and mismatched extensions with zero activation", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const markerKey = "__spiritInspectZeroActivation";
  try {
    (globalThis as Record<string, unknown>)[markerKey] = false;
    const extDir = path.join(srcDir, "demo-ext");
    await writePreparedProviderExtension(extDir, {
      name: "demo-ext",
      messages: baseMessages("Demo Provider"),
      providers: [
        {
          id: "demo",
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
      entry: `globalThis.${markerKey} = true; export function activate() { return {}; }\n`,
    });

    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
    await manager.setEnabled("built-in/demo-ext", false);

    const { store } = createMemoryKeyringStore();
    const registry = createRegistry({ keyringStore: store });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "missing-inst",
          extensionId: "built-in/not-installed",
          provider: "nope",
          config: {},
        },
        {
          id: "ext-disabled-inst",
          extensionId: "built-in/demo-ext",
          provider: "demo",
          config: {},
        },
        {
          id: "inst-disabled",
          extensionId: "built-in/demo-ext",
          provider: "demo",
          enabled: false,
          config: {},
        },
      ],
    };

    const inspected = await registry.inspectInstances(config);
    assert.deepEqual(
      inspected.map((entry) => entry.unavailableReason),
      ["extension-missing", "extension-disabled", "instance-disabled"],
    );
    assert.equal(inspected[1]?.contribution?.providerId, "demo");
    for (const { id, unavailableReason } of inspected) {
      await assert.rejects(
        registry.getInstance(config, id),
        (error) =>
          error instanceof ProviderInstanceUnavailableError &&
          error.instanceId === id &&
          error.reason === unavailableReason,
      );
    }
    await manager.setEnabled("built-in/demo-ext", true);
    const mismatch = {
      ...config,
      providers: [
        { id: "mismatch", extensionId: "built-in/demo-ext", provider: "other", config: {} },
      ],
    };
    await assert.rejects(
      registry.getInstance(mismatch, "mismatch"),
      (error) =>
        error instanceof ProviderInstanceUnavailableError &&
        error.reason === "contribution-missing",
    );
    assert.equal((globalThis as Record<string, unknown>)[markerKey], false);
  } finally {
    delete (globalThis as Record<string, unknown>)[markerKey];
  }
});

test("getInstance enforces capability parity, scoped credentials, knob fail-fast, providerState isolation, and catalog refresh without config.json writeback", async () => {
  const { spiritDataDir, srcDir, manager, createRegistry } = await providerWorkspace();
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

    const goodDir = path.join(srcDir, "good-provider");
    await writePreparedProviderExtension(goodDir, {
      name: "good-provider",
      messages: baseMessages("Good Provider"),
      providers: [
        {
          id: "good",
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
      entry: `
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
    });

    const unusedDir = path.join(srcDir, "unused-provider");
    await writePreparedProviderExtension(unusedDir, {
      name: "unused-provider",
      messages: baseMessages("Unused Provider"),
      providers: [
        {
          id: "unused",
          capabilities: ["chat", "catalog"],
          models: { catalog: true, manual: false },
          credentialSlots: [],
        },
      ],
      entry: `globalThis.${stateKey}.unusedActivated = true; export function activate() { return {}; }\n`,
    });

    const badCapDir = path.join(srcDir, "mismatch-provider");
    await writePreparedProviderExtension(badCapDir, {
      name: "mismatch-provider",
      messages: baseMessages("Mismatch Provider"),
      providers: [
        {
          id: "mismatch",
          capabilities: ["chat", "jsonSchema"],
          models: { catalog: false, manual: true },
          credentialSlots: [],
        },
      ],
      entry: `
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
    });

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
    const registry = createRegistry({ keyringStore: store, now: () => currentNow });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "good",
          extensionId: "built-in/good-provider",
          provider: "good",
          config: {},
          modelPreferences: {
            "model-alpha": { effort: "high" },
            "bad-knob": { effort: "xhigh" },
          },
        },
        {
          id: "mismatch",
          extensionId: "built-in/mismatch-provider",
          provider: "mismatch",
          config: {},
        },
      ],
    };

    const configFile = path.join(spiritDataDir, "config.json");
    const initialConfigText = `${JSON.stringify(config, null, 2)}\n`;
    await writeFile(configFile, initialConfigText, "utf8");

    await assert.rejects(
      () => registry.getInstance(config, "mismatch"),
      (err: unknown) =>
        err instanceof ProviderInstanceUnavailableError && err.reason === "capability-mismatch",
    );

    const [r1, r2] = await Promise.all([
      registry.refreshCatalog(config, "good"),
      registry.refreshCatalog(config, "good"),
    ]);
    assert.equal(tracker.catalogCalls, 1);
    assert.equal(r1?.models[0]?.name, "model-alpha");
    assert.equal(r2?.models[0]?.name, "model-alpha");
    assert.match(tracker.undeclaredSlotError, /not declared/);
    assert.equal(await readFile(configFile, "utf8"), initialConfigText);

    currentNow += 2 * 3_600_000;
    tracker.catalogShouldFail = true;
    const staleFallback = await registry.refreshCatalog(config, "good");
    assert.equal(staleFallback?.models[0]?.name, "model-alpha");

    await registry.refreshAllConfiguredCatalogs(config);
    assert.equal(tracker.unusedActivated, false);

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

    const invalidKnobConfig: ExtensionSpiritConfigCore = {
      ...config,
      providers: [
        {
          ...config.providers[0]!,
          modelPreferences: { "model-alpha": { effort: "max" } },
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
    assert.equal(invalidKnobConfig.providers[0]?.modelPreferences?.["model-alpha"]?.effort, "max");
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

test("isProviderInstanceConfigured gates requiresProviderInstance and createExtensionProviderAccessor isolates extensions", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const extA = path.join(srcDir, "ext-a");
  await writePreparedProviderExtension(extA, {
    name: "ext-a",
    messages: baseMessages("Ext A"),
    providers: [
      {
        id: "prov-a",
        capabilities: ["chat"],
        models: { catalog: false, manual: true },
        credentialSlots: [{ key: "apiKey", required: true }],
      },
    ],
  });

  const extB = path.join(srcDir, "ext-b");
  await writePreparedProviderExtension(extB, {
    name: "ext-b",
    messages: baseMessages("Ext B"),
    providers: [
      {
        id: "prov-b",
        capabilities: ["chat"],
        models: { catalog: false, manual: true },
        credentialSlots: [], // no-auth provider (0 required slots)
      },
    ],
  });

  await manager.installPreparedDirectory({ preparedDirectoryPath: extA });
  await manager.installPreparedDirectory({ preparedDirectoryPath: extB });

  const { store } = createMemoryKeyringStore();
  const registry = createRegistry({ keyringStore: store });

  const config: ExtensionSpiritConfigCore = {
    schemaVersion: 1,
    providers: [
      {
        id: "inst-a",
        extensionId: "built-in/ext-a",
        provider: "prov-a",
        config: { region: "us" },
      },
      { id: "inst-b", extensionId: "built-in/ext-b", provider: "prov-b", config: {} },
    ],
  };

  assert.equal(
    await registry.isProviderInstanceConfigured(config, "built-in/ext-a", "prov-a"),
    false,
  );
  assert.equal(
    await registry.isProviderInstanceConfigured(config, "built-in/ext-b", "prov-b"),
    true,
  );

  store.setPassword(
    PROVIDER_KEYRING_SERVICE,
    providerUnifiedSlotAccount("inst-a", "apiKey"),
    "secret-a",
  );
  assert.equal(
    await registry.isProviderInstanceConfigured(config, "built-in/ext-a", "prov-a"),
    true,
  );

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
});

test("disposeInstance clears activationFailures and refreshCatalog applies each caller's throwOnError independently", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const extDir = path.join(srcDir, "flaky-demo");
  await writePreparedProviderExtension(extDir, {
    name: "flaky-demo",
    messages: baseMessages("Flaky Demo"),
    providers: [
      {
        id: "flaky-demo",
        capabilities: ["chat", "catalog"],
        models: { catalog: true, manual: false },
        credentialSlots: [{ key: "apiKey", required: true }],
      },
    ],
    entry: `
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
  });

  await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

  const { store } = createMemoryKeyringStore();
  store.setPassword(
    PROVIDER_KEYRING_SERVICE,
    providerUnifiedSlotAccount("flaky-1", "apiKey"),
    "broken",
  );

  const registry = createRegistry({ keyringStore: store });

  const config: ExtensionSpiritConfigCore = {
    schemaVersion: 1,
    providers: [
      {
        id: "flaky-1",
        extensionId: "built-in/flaky-demo",
        provider: "flaky-demo",
        config: {},
      },
    ],
  };

  await assert.rejects(() => registry.getInstance(config, "flaky-1"), /missing valid key/);
  const failedInspect = await registry.inspectInstances(config);
  assert.equal(failedInspect[0]?.status, "unavailable");
  assert.equal(failedInspect[0]?.unavailableReason, "activation-failed");
  assert.equal(failedInspect[0]?.credentialsConfigured, true);

  store.setPassword(
    PROVIDER_KEYRING_SERVICE,
    providerUnifiedSlotAccount("flaky-1", "apiKey"),
    "fail-catalog",
  );
  await registry.disposeInstance("flaky-1");
  const recoveredInspect = await registry.inspectInstances(config);
  assert.equal(recoveredInspect[0]?.status, "ready");
  assert.equal(recoveredInspect[0]?.credentialsConfigured, true);

  onTestFinished(() => {
    delete (globalThis as Record<string, unknown>)["spiritFlakyCatalogFetches"];
  });
  const silentPromise = registry.refreshCatalog(config, "flaky-1", {
    force: true,
    throwOnError: false,
  });
  const strictPromise = registry.refreshCatalog(config, "flaky-1", {
    force: true,
    throwOnError: true,
  });

  const [silentResult] = await Promise.all([
    silentPromise,
    assert.rejects(strictPromise, /upstream catalog down/),
  ]);
  assert.equal(silentResult, undefined);
  assert.equal((globalThis as Record<string, unknown>)["spiritFlakyCatalogFetches"], 1);
});

test("inspectInstances reports credentialsConfigured accurately without activating extensions", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const extDir = path.join(srcDir, "creds-ext");
  await writePreparedProviderExtension(extDir, {
    name: "creds-demo",
    messages: {
      "en-US": {
        metadata: { displayName: "Creds Demo", description: "Creds demo.", keyword: "provider" },
        provider: { displayName: "Creds Demo", optionalDisplayName: "Optional Creds" },
      },
    },
    providers: [
      {
        id: "required-cred",
        capabilities: ["chat"],
        models: { catalog: false, manual: true },
        credentialSlots: [
          { key: "apiKey", required: true },
          { key: "orgId", required: false },
        ],
      },
      {
        id: "optional-only",
        displayName: { message: "provider.optionalDisplayName" },
        capabilities: ["chat"],
        models: { catalog: false, manual: true },
        credentialSlots: [{ key: "apiKey", required: false }],
      },
    ],
    entry: `export function activate() { throw new Error("must not activate"); }`,
  });

  await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  const { store } = createMemoryKeyringStore();
  const registry = createRegistry({ keyringStore: store, env: {} });

  const config: ExtensionSpiritConfigCore = {
    schemaVersion: 1,
    providers: [
      {
        id: "missing-key",
        extensionId: "built-in/creds-demo",
        provider: "required-cred",
        config: {},
        manualModels: [{ name: "m1" }],
      },
      {
        id: "has-key",
        extensionId: "built-in/creds-demo",
        provider: "required-cred",
        config: {},
        credentials: { apiKey: { value: "secret" } },
        manualModels: [{ name: "m1" }],
      },
      {
        id: "optional-inst",
        extensionId: "built-in/creds-demo",
        provider: "optional-only",
        config: {},
        manualModels: [{ name: "m1" }],
      },
    ],
  };

  const inspected = await registry.inspectInstances(config);
  assert.equal(inspected.find((i) => i.id === "missing-key")?.credentialsConfigured, false);
  assert.equal(inspected.find((i) => i.id === "has-key")?.credentialsConfigured, true);
  assert.equal(inspected.find((i) => i.id === "optional-inst")?.credentialsConfigured, true);
});

test("refreshCatalog stamps post-rotation credentialFingerprint when catalog.list rotates a credential slot", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const stateKey = "__spiritRegCatalogRotateState";
  try {
    const tracker = {
      receivedKnobs: undefined as unknown,
    };
    (globalThis as Record<string, unknown>)[stateKey] = tracker;

    const extDir = path.join(srcDir, "rotating-catalog");
    await writePreparedProviderExtension(extDir, {
      name: "rotating-catalog",
      messages: baseMessages("Rotating Catalog"),
      providers: [
        {
          id: "rotating",
          capabilities: ["chat", "catalog"],
          models: { catalog: true, manual: false },
          credentialSlots: [{ key: "oauth", required: true }],
          catalogTtl: "1h",
        },
      ],
      entry: `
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
    });

    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("rot-inst", "oauth"),
      "token-v1",
    );

    const registry = createRegistry({ keyringStore: store, now: () => 2_000_000 });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "rot-inst",
          extensionId: "built-in/rotating-catalog",
          provider: "rotating",
          config: {},
          modelPreferences: { "model-alpha": { effort: "high" } },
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
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

test("credentials.update re-stamps archive on in-place rotation while wipe and external replacement still invalidate", async () => {
  const { spiritDataDir, srcDir, manager, createRegistry } = await providerWorkspace();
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
      messages: baseMessages("Turn Rotating"),
      providers: [
        {
          id: "turn-rot",
          capabilities: ["chat", "catalog"],
          models: { catalog: true, manual: false },
          credentialSlots: [{ key: "oauth", required: true }],
          catalogTtl: "1h",
        },
      ],
      entry: `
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
    });

    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("turn-inst", "oauth"),
      "token-v1",
    );

    let currentNow = 1_000_000;
    const registry = createRegistry({ keyringStore: store, now: () => currentNow });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "turn-inst",
          extensionId: "built-in/turn-rotating",
          provider: "turn-rot",
          config: {},
          modelPreferences: { "model-alpha": { effort: "high" } },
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

    const initialArchive = await registry.refreshCatalog(config, "turn-inst");
    assert.ok(initialArchive);
    assert.equal(initialArchive.fetchedAtUnixMs, 1_000_000);
    assert.equal(initialArchive.ttlMs, 3_600_000);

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

    tracker.mode = "noop";
    await runTurn();
    assert.deepEqual(tracker.receivedKnobs, [{ effort: "high" }, { effort: "high" }]);

    tracker.mode = "wipe";
    await runTurn();
    const afterWipeInspect = await registry.inspectInstances(config);
    assert.equal(afterWipeInspect[0]?.models.length, 0);

    // Writing a new token into a previously empty slot must NOT resurrect the wiped archive
    const credentialsAccessor = registry.createScopedCredentialsAccessor(config.providers[0]!, {
      id: "turn-rot",
      credentialSlots: [{ key: "oauth", required: true }],
    });
    await credentialsAccessor.update("oauth", () => "token-v3");
    const afterRecreateInspect = await registry.inspectInstances(config);
    assert.equal(afterRecreateInspect[0]?.models.length, 0);

    await registry.refreshCatalog(config, "turn-inst", { force: true });
    assert.equal((await registry.inspectInstances(config))[0]?.models[0]?.profileSource, "catalog");

    await setProviderCredentialSlotLocked(
      spiritDataDir,
      "turn-inst",
      "oauth",
      "token-reconnected",
      { store },
    );
    assert.equal((await registry.inspectInstances(config))[0]?.models.length, 0);

    // Subsequent in-place rotation after external replacement must NOT resurrect stale archive
    await credentialsAccessor.update("oauth", () => "token-reconnected-2");
    assert.equal((await registry.inspectInstances(config))[0]?.models.length, 0);
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

test("refreshCatalog serializes archive writes with concurrent credentials.update restamps", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();
  const stateKey = "__spiritRegArchiveRaceState";
  try {
    const { promise: catalogPaused, resolve: releaseCatalog } = deferred();
    const { promise: catalogEntered, resolve: catalogStarted } = deferred();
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
      messages: baseMessages("Race Ext"),
      providers: [
        {
          id: "race",
          capabilities: ["catalog"],
          models: { catalog: true, manual: false },
          credentialSlots: [{ key: "oauth", required: true }],
          catalogTtl: "1h",
        },
      ],
      entry: `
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
    });

    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const { store } = createMemoryKeyringStore();
    store.setPassword(
      PROVIDER_KEYRING_SERVICE,
      providerUnifiedSlotAccount("race-inst", "oauth"),
      "token-v1",
    );

    const registry = createRegistry({ keyringStore: store, now: () => 4_000_000 });

    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "race-inst",
          extensionId: "built-in/race-ext",
          provider: "race",
          config: {},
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
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

test("disposeInstance with abortInFlight: false retires an active stream without aborting it and disposes on completion", async () => {
  const { spiritDataDir, srcDir, manager } = await providerWorkspace();
  const stateKey = "__spiritRegRetireState";
  try {
    const { promise: streamGate, resolve: releaseStream } = deferred();
    const { promise: streamEntered, resolve: streamEnteredResolve } = deferred();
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
      messages: baseMessages("Retire Ext"),
      providers: [
        {
          id: "retire",
          capabilities: ["chat"],
          models: { catalog: false, manual: true },
          credentialSlots: [],
        },
      ],
      entry: `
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
    });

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
          manualModels: [{ name: "m1" }],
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
          manualModels: [{ name: "m1" }],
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
  }
});

test("explicit disposeInstance and registry.dispose abort retired instances once and await async teardown", async () => {
  const { spiritDataDir, srcDir, manager } = await providerWorkspace();
  const stateKey = "__spiritRegRetireAbortState";
  try {
    const { promise: streamEntered, resolve: streamEnteredResolve } = deferred();
    const { promise: asyncDisposeGate, resolve: releaseAsyncDispose } = deferred();
    const disposeStarted = deferred();
    const state = {
      onDisposeStarted: disposeStarted.resolve,
      disposeCount: 0,
      abortedInStream: false,
      onStreamEntered: streamEnteredResolve,
      asyncDisposeGate,
    };
    (globalThis as Record<string, unknown>)[stateKey] = state;

    const extDir = path.join(srcDir, "retire-abort-ext");
    await writePreparedProviderExtension(extDir, {
      name: "retire-abort-ext",
      messages: baseMessages("Retire Abort Ext"),
      providers: [
        {
          id: "retire-abort",
          capabilities: ["chat"],
          models: { catalog: false, manual: true },
          credentialSlots: [],
        },
      ],
      entry: `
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
              state.onDisposeStarted();
              await state.asyncDisposeGate;
            },
          };
        },
      },
    },
  };
}
`,
    });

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
          manualModels: [{ name: "m1" }],
        },
      ],
    };

    const streamPromise = (async () => {
      for await (const event of registry.streamChatTurn(config, {
        instanceId: "inst-retire",
        modelName: "m1",
        purpose: "agent",
        system: [],
        messages: [],
        tools: [],
      })) {
        assert.notEqual(event.type, "error");
      }
    })();

    await streamEntered;
    await registry.disposeInstance("inst-retire", { abortInFlight: false });
    assert.equal(state.disposeCount, 0);

    const explicitDispose = registry.disposeInstance("inst-retire");
    await streamPromise;
    assert.equal(state.abortedInStream, true);
    await disposeStarted.promise;
    const regDispose = registry.dispose();
    const nextTurn = new Promise<"pending">((resolve) => setImmediate(resolve, "pending"));
    try {
      assert.equal(await Promise.race([explicitDispose, regDispose, nextTurn]), "pending");
    } finally {
      releaseAsyncDispose();
      await Promise.all([explicitDispose, regDispose]);
    }
    assert.equal(state.disposeCount, 1);
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

test("inspectInstance inspects a single instance, deduplicates keyring reads, and inspectInstances preserves order", async () => {
  const { srcDir, manager, createRegistry } = await providerWorkspace();

  for (const name of ["prov-a", "prov-b", "prov-c"]) {
    const extDir = path.join(srcDir, name);
    await writePreparedProviderExtension(extDir, {
      name,
      messages: {
        "en-US": {
          metadata: { displayName: `${name} Ext`, description: "Test", keyword: "provider" },
          provider: { displayName: `${name} Cloud`, keyLabel: "API Key" },
        },
        "zh-Hans-CN": {
          metadata: { displayName: `${name} 扩展`, description: "Test", keyword: "提供商" },
          provider: { displayName: `${name} 云`, keyLabel: "API 密钥" },
        },
      },
      providers: [
        {
          id: name,
          capabilities: ["chat"],
          models: { catalog: false, manual: true },
          credentialSlots: [{ key: "apiKey", required: true }],
        },
      ],
    });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  }

  const { store } = createMemoryKeyringStore();
  store.setPassword(
    PROVIDER_KEYRING_SERVICE,
    providerUnifiedSlotAccount("inst-a", "apiKey"),
    "secret-a",
  );
  store.setPassword(
    PROVIDER_KEYRING_SERVICE,
    providerUnifiedSlotAccount("inst-b", "apiKey"),
    "secret-b",
  );

  let keyringReads = 0;
  const countingStore = {
    getPassword(service: string, account: string) {
      keyringReads += 1;
      return store.getPassword(service, account);
    },
    setPassword: store.setPassword.bind(store),
    deletePassword: store.deletePassword.bind(store),
  };

  const registry = createRegistry({ keyringStore: countingStore });
  const config: ExtensionSpiritConfigCore = {
    schemaVersion: 1,
    providers: [
      { id: "inst-c", extensionId: "built-in/prov-c", provider: "prov-c", config: {} },
      { id: "inst-a", extensionId: "built-in/prov-a", provider: "prov-a", config: {} },
      { id: "inst-b", extensionId: "built-in/prov-b", provider: "prov-b", config: {} },
    ],
  };

  keyringReads = 0;
  const all = await registry.inspectInstances(config);
  assert.deepEqual(
    all.map((item) => item.id),
    ["inst-c", "inst-a", "inst-b"],
  );
  assert.deepEqual(
    all.map((item) => item.credentialsConfigured),
    [false, true, true],
  );
  // Exactly 1 keyring probe per provider slot (reused between fingerprint and credentialsConfigured)
  assert.equal(keyringReads, 3);

  keyringReads = 0;
  const single = await registry.inspectInstance(config, "inst-b", "zh-Hans-CN");
  assert.ok(single);
  assert.equal(single.id, "inst-b");
  assert.equal(single.credentialsConfigured, true);
  assert.equal(single.contribution?.displayName, "prov-b 云");
  assert.equal(single.contribution?.defaultDisplayName, "prov-b Cloud");
  assert.equal(keyringReads, 1);

  assert.equal(await registry.inspectInstance(config, "does-not-exist"), undefined);
});

test("getInstance fast-path reuses live instance and invalidates on config change, disable, reinstall, or uninstall", async () => {
  const { spiritDataDir, srcDir, manager, createRegistry } = await providerWorkspace();
  const stateKey = "__spiritFastPathTest";
  try {
    const state = { createCount: 0, disposeCount: 0 };
    (globalThis as Record<string, unknown>)[stateKey] = state;

    const extDir = path.join(srcDir, "fast-ext");
    await writePreparedProviderExtension(extDir, {
      name: "fast-ext",
      messages: baseMessages("Fast Provider"),
      providers: [
        {
          id: "fast",
          capabilities: ["chat"],
          models: { catalog: false, manual: true },
          credentialSlots: [],
        },
      ],
      entry: `
export function activate() {
  return {
    providers: {
      fast: {
        createInstance() {
          globalThis.${stateKey}.createCount += 1;
          return {
            chat: { async *streamTurn() {} },
            dispose() {
              globalThis.${stateKey}.disposeCount += 1;
            },
          };
        },
      },
    },
  };
}
`,
    });
    await manager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    const registry = createRegistry();
    const externalManager = createHostExtensionManager({ spiritDataDir });

    const configObj: Record<string, string> = { endpoint: "http://127.0.0.1:8080" };
    const config: ExtensionSpiritConfigCore = {
      schemaVersion: 1,
      providers: [
        {
          id: "fast-1",
          extensionId: "built-in/fast-ext",
          provider: "fast",
          config: configObj,
          manualModels: [{ name: "m1" }],
        },
      ],
    };

    // Resolve both lookups together so the callers share the pending activation.
    const installed = await manager.get("built-in/fast-ext");
    const lookup = vi.spyOn(manager, "get").mockResolvedValue(installed);
    const alternate = structuredClone(config);
    alternate.providers[0]!.manualModels = [{ name: "m1", protocol: "alternate" }];
    const [h1, concurrent] = await Promise.all([
      registry.getInstance(config, "fast-1"),
      registry.getInstance(alternate, "fast-1"),
    ]);
    lookup.mockRestore();
    assert.equal(concurrent.instance, h1.instance);
    assert.equal(h1.entry.manualModels?.[0]?.protocol, undefined);
    assert.equal(concurrent.entry.manualModels?.[0]?.protocol, "alternate");
    assert.equal(state.createCount, 1);

    // Hot cache hit reuses the live instance without re-activation
    const h2 = await registry.getInstance(config, "fast-1");
    assert.equal(h2.instance, h1.instance);
    assert.equal(state.createCount, 1);

    // In-place mutation of config object invalidates fast-path and recreates instance
    configObj.endpoint = "http://127.0.0.1:9090";
    const h3 = await registry.getInstance(config, "fast-1");
    assert.notEqual(h3.instance, h1.instance);
    assert.equal(state.createCount, 2);

    // In-place mutation of provider identity invalidates fast-path and triggers re-resolution
    config.providers[0]!.provider = "other-provider";
    await assert.rejects(
      () => registry.getInstance(config, "fast-1"),
      (error) =>
        error instanceof ProviderInstanceUnavailableError &&
        error.reason === "contribution-missing",
    );
    config.providers[0]!.provider = "fast";

    // External disable (without aborting in-memory lifecycleSignal) invalidates fast-path and retires stale instance
    const disposeCountBeforeDisable = state.disposeCount;
    await externalManager.setEnabled("built-in/fast-ext", false);
    await assert.rejects(
      () => registry.getInstance(config, "fast-1"),
      (error) =>
        error instanceof ProviderInstanceUnavailableError && error.reason === "extension-disabled",
    );
    assert.equal(state.disposeCount, disposeCountBeforeDisable + 1);

    // Re-enabling externally allows fresh activation
    await externalManager.setEnabled("built-in/fast-ext", true);
    const h4 = await registry.getInstance(config, "fast-1");
    assert.equal(state.createCount, 3);

    // External reinstall updates installedAtUnixMs and invalidates fast-path even without lifecycleSignal abort
    await new Promise((resolve) => setTimeout(resolve, 15));
    await externalManager.installPreparedDirectory({
      preparedDirectoryPath: extDir,
      replaceExisting: true,
    });
    const h5 = await registry.getInstance(config, "fast-1");
    assert.notEqual(h5.instance, h4.instance);
    assert.equal(state.createCount, 4);

    // External uninstall invalidates fast-path and reports extension-missing
    await externalManager.remove("built-in/fast-ext");
    await assert.rejects(
      () => registry.getInstance(config, "fast-1"),
      (error) =>
        error instanceof ProviderInstanceUnavailableError && error.reason === "extension-missing",
    );
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});
