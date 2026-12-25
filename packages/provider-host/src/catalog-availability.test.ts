import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import { createHostExtensionManager } from "@spiritagent/extensions";
import { ProviderContractError, type ModelProfile } from "@spiritagent/provider";

import {
  addManualModelsToInstance,
  connectProviderInstance,
  disconnectProviderInstance,
  readExtensionSpiritConfig,
  removeManualModelFromInstance,
  updateModelPreferencesOnInstance,
} from "./connect.js";
import { ProviderCapabilityUnsupportedError, ProviderModelNotFoundError } from "./errors.js";
import { ProviderHostRegistry, type ProviderCatalogChangedEvent } from "./registry.js";
import {
  createMemoryKeyringStore,
  deferred,
  writePreparedProviderExtension,
} from "./test-helpers.js";

type RegCfg = Parameters<ProviderHostRegistry["refreshCatalog"]>[0];
type InstallOpts = {
  capabilities?: string[];
  modelCapabilities?: Record<
    string,
    import("@spiritagent/provider").ProviderModelCapabilityBinding
  >;
  manual?: boolean;
  configFields?: string[];
  catalogTtl?: string;
  onCatalogChanged?: (ev: ProviderCatalogChangedEvent) => void;
};

const lm = (name: string, extra?: Partial<ModelProfile>) =>
  ({ name, capabilities: ["languageModel"], ...extra }) as ModelProfile;

async function firstChat(
  reg: ProviderHostRegistry,
  cfg: RegCfg,
  instanceId: string,
  modelName: string,
  signal?: AbortSignal,
) {
  const base = {
    instanceId,
    modelName,
    purpose: "agent" as const,
    system: [],
    messages: [],
    tools: [],
  };
  for await (const ev of reg.streamChatTurn(cfg, signal ? { ...base, signal } : base)) return ev;
  return undefined;
}

async function installCatalogProvider<S>(
  id: string,
  state: S,
  body: string,
  opts: InstallOpts,
  fn: (ctx: {
    spiritDataDir: string;
    extensionId: string;
    registry: ProviderHostRegistry;
  }) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), `spirit-ph-${id}-`));
  const [spiritDataDir, extDir] = [path.join(root, "data"), path.join(root, "src", id)];
  const key = `__spiritCat_${id}_${Math.random().toString(36).slice(2)}`;
  (globalThis as Record<string, unknown>)[key] = state;
  const label = { message: "provider.displayName" };
  const msg = { displayName: id, description: id, keyword: "provider" };
  const field = (k: string) => ({ key: k, kind: "string", target: "config", label });
  const provider = {
    id,
    displayName: label,
    icon: { type: "file", path: "icon.svg" },
    capabilities: opts.capabilities ?? ["chat", "catalog"],
    modelCapabilities: opts.modelCapabilities,
    models: { catalog: true, manual: opts.manual ?? false },
    credentialSlots: [],
    connectForm: { fields: (opts.configFields ?? []).map(field) },
    ...(opts.catalogTtl ? { catalogTtl: opts.catalogTtl } : {}),
  };
  await writePreparedProviderExtension(extDir, {
    name: id,
    messages: { "en-US": { metadata: msg, provider: msg } },
    providers: [provider],
    entry: `export function activate(){const state=globalThis[${JSON.stringify(key)}];return{providers:{${JSON.stringify(id)}:{${body}}}};}`,
  });
  const extensionManager = createHostExtensionManager({ spiritDataDir });
  await extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  const onChanged = opts.onCatalogChanged;
  const registry = new ProviderHostRegistry({
    spiritDataDir,
    extensionManager,
    keyringStore: createMemoryKeyringStore().store,
    ...(onChanged ? { onCatalogChanged: onChanged } : {}),
  });
  try {
    await fn({ spiritDataDir, extensionId: `built-in/${id}`, registry });
  } finally {
    await registry.dispose();
    delete (globalThis as Record<string, unknown>)[key];
    await rm(root, { recursive: true, force: true });
  }
}

test("disabling an operation owner blocks generation without breaking chat or erasing the catalog", async () => {
  const state = { generated: 0, chats: 0 };
  const body = `createInstance(){return {
    catalog: {async list(){return [
      {name:"canvas",capabilities:["illustration"]},
      {name:"chat",capabilities:["languageModel","illustration"]},
      {name:"unknown-task",capabilities:[]}
    ];}},
    chat: {async *streamTurn(){state.chats++;}},
    jsonSchema: {async generate(){throw new Error("Unexpected structured request");}},
    modelCapabilities: {illustration:{async invoke(){state.generated++;return [];}}}
  };}`;
  const ownerExtensionId = "built-in/illustrator";
  await installCatalogProvider(
    "studio",
    state,
    body,
    {
      capabilities: ["chat", "catalog", "jsonSchema"],
      modelCapabilities: {
        illustration: { extensionId: ownerExtensionId, options: ["copies"], maxReferenceImages: 1 },
      },
    },
    async ({ registry, spiritDataDir, extensionId }) => {
      const ownerDir = path.join(spiritDataDir, "..", "src", "illustrator");
      await mkdir(path.join(ownerDir, ".spirit"), { recursive: true });
      const pkg = { name: "illustrator", version: "1.0.0" };
      const displayName = { message: "name" };
      const description = { message: "description" };
      const owner = {
        ...pkg,
        schemaVersion: 1,
        sourceId: "built-in",
        displayName,
        description,
        keywords: [displayName],
        defaultLocale: "en-US",
        messages: {
          "en-US": { name: "Draw Illustration", description: "Draw an illustration" },
          fr: { name: "Dessiner", description: "Dessiner une illustration" },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["models", "sessions", "mcp"],
          contributes: {
            mcp: [{ name: "art", displayName, transport: "extension" }],
            modelCapabilities: [
              {
                id: "illustration",
                displayName,
                description,
                output: "image",
                tool: { server: "art", name: "draw" },
                optionsSchema: {
                  type: "object",
                  properties: {
                    copies: {
                      type: "integer",
                      minimum: 1,
                      maximum: 3,
                      description: "Number of drafts",
                    },
                    style: { type: "string" },
                  },
                },
                referenceImages: { argument: "sources", maxItems: 3 },
                headline: { default: displayName },
              },
            ],
          },
        },
      };
      await writeFile(path.join(ownerDir, "package.json"), JSON.stringify(pkg));
      await writeFile(
        path.join(ownerDir, "mcp.json"),
        JSON.stringify({
          servers: { art: { displayName: "Draw Illustration", transport: { type: "extension" } } },
        }),
      );
      await writeFile(path.join(ownerDir, ".spirit", "extension.json"), JSON.stringify(owner));
      await registry.extensionManager.installPreparedDirectory({ preparedDirectoryPath: ownerDir });
      const { config } = await connectProviderInstance(registry, {
        extensionId,
        providerId: "studio",
        primeCatalog: true,
      });
      const inspect = async () => (await registry.inspectInstances(config, "fr"))[0]!;
      const request = {
        instanceId: "studio",
        capability: "illustration",
        ownerExtensionId,
        model: "canvas",
        prompt: "A tree",
        options: {},
        references: [],
      };
      const operation = (await inspect()).modelCapabilities?.[0];
      assert.equal(operation?.displayName, "Dessiner");
      assert.deepEqual(operation?.optionsSchema?.properties, {
        copies: { type: "integer", minimum: 1, maximum: 3, description: "Number of drafts" },
      });
      assert.deepEqual(operation?.referenceImages, { argument: "sources", maxItems: 1 });
      await assert.rejects(
        registry.invokeModelCapability(config, { ...request, ownerExtensionId: "sample/other" }),
        ProviderCapabilityUnsupportedError,
      );
      await assert.rejects(
        registry.invokeModelCapability(config, { ...request, options: { style: "flat" } }),
        /style/u,
      );
      await assert.rejects(
        registry.invokeModelCapability(config, { ...request, options: { copies: 4 } }),
        /copies/u,
      );
      await assert.rejects(
        registry.invokeModelCapability(config, {
          ...request,
          references: [{ id: "one" }, { id: "two" }],
        }),
        /reference images/u,
      );
      assert.equal(state.generated, 0);
      await registry.invokeModelCapability(config, request);
      await registry.extensionManager.setEnabled(ownerExtensionId, false);
      const disabled = await inspect();
      assert.deepEqual(
        disabled.models.map((model) => model.profile?.capabilities),
        [[], ["languageModel"], []],
      );
      await assert.rejects(
        registry.invokeModelCapability(config, request),
        ProviderCapabilityUnsupportedError,
      );
      for (const modelName of ["canvas", "unknown-task"]) {
        await assert.rejects(
          firstChat(registry, config, "studio", modelName),
          ProviderCapabilityUnsupportedError,
        );
        await assert.rejects(
          registry.generateJsonSchema(config, {
            instanceId: "studio",
            modelName,
            purpose: "agent",
            messages: [],
            schemaName: "output",
            schema: { type: "object" },
          }),
          ProviderCapabilityUnsupportedError,
        );
      }
      await firstChat(registry, config, "studio", "chat");
      assert.deepEqual(state, { generated: 1, chats: 1 });
      await registry.extensionManager.setEnabled(ownerExtensionId, true);
      assert.deepEqual((await inspect()).models[0]?.profile?.capabilities, ["illustration"]);
      await registry.invokeModelCapability(config, request);
      assert.equal(state.generated, 2);
    },
  );
});

test("catalog lifecycle: A,B -> B,C exposes C for direct execution, drops A, preserves preferences & re-add restore, and never writes config.json", async () => {
  const eff: NonNullable<ModelProfile["effort"]> = { values: ["low", "high"], default: "low" };
  const [a, c] = [lm("model-a", { effort: eff }), lm("model-c", { effort: eff })];
  const b = lm("model-b", {
    effort: { values: ["low", "medium", "high"], default: "medium" },
    serviceTiers: [{ id: "default" }, { id: "priority" }],
  });
  const state = { catalog: [a, b], calls: [] as Array<{ model: string; knobs: unknown }> };
  const changed: ProviderCatalogChangedEvent[] = [];
  const body = `createInstance(){return{catalog:{async list(){return structuredClone(state.catalog);}},chat:{async *streamTurn(req){state.calls.push({model:req.model.name,knobs:req.knobs});yield{type:"finish",result:{assistant:{role:"assistant",content:[{type:"text",text:req.model.name}]},finishReason:"stop",usage:{inputTokens:1,outputTokens:1}}};}}};}`;

  await installCatalogProvider(
    "cat-life",
    state,
    body,
    { catalogTtl: "1h", onCatalogChanged: (ev) => changed.push(ev) },
    async ({ registry, spiritDataDir, extensionId }) => {
      const conn = await connectProviderInstance(registry, {
        extensionId,
        providerId: "cat-life",
        setActiveModel: true,
      });
      assert.deepEqual(conn.config.activeModel, { providerId: "cat-life", name: "model-a" });
      assert.equal(changed.length, 1);

      await updateModelPreferencesOnInstance(registry, {
        instanceId: "cat-life",
        modelName: "model-a",
        patch: { effort: "high" },
      });
      await updateModelPreferencesOnInstance(registry, {
        instanceId: "cat-life",
        modelName: "model-b",
        patch: { effort: "medium", serviceTier: "priority" },
      });

      const cfgPath = path.join(spiritDataDir, "config.json");
      const cfgBefore = await readFile(cfgPath, "utf8");
      let cfg = await readExtensionSpiritConfig(spiritDataDir);
      const refresh = () => registry.refreshCatalog(cfg, "cat-life", { force: true });
      const models = async () => (await registry.inspectInstances(cfg))[0]?.models ?? [];

      await refresh();
      assert.equal(changed.length, 1);
      assert.equal(await readFile(cfgPath, "utf8"), cfgBefore);

      // A,B -> B,C: activeModel stays model-a, B keeps prefs, C executes directly, A rejects.
      state.catalog = [b, c];
      await refresh();
      assert.equal(changed.length, 2);
      assert.equal(await readFile(cfgPath, "utf8"), cfgBefore);

      cfg = await readExtensionSpiritConfig(spiritDataDir);
      assert.deepEqual(cfg.activeModel, { providerId: "cat-life", name: "model-a" });
      const modelsBC = await models();
      assert.deepEqual(
        modelsBC.map((m) => m.name),
        ["model-b", "model-c"],
      );
      assert.deepEqual(modelsBC[0]?.preferences, { effort: "medium", serviceTier: "priority" });

      assert.equal((await firstChat(registry, cfg, "cat-life", "model-c"))?.type, "finish");
      assert.deepEqual(state.calls.at(-1), { model: "model-c", knobs: {} });
      await assert.rejects(
        () => firstChat(registry, cfg, "cat-life", "model-a"),
        ProviderModelNotFoundError,
      );

      // Re-add A -> restores { effort: "high" }; 500-model bulk refresh never mutates config.json.
      state.catalog = [a, b, c];
      await refresh();
      assert.equal(changed.length, 3);
      assert.deepEqual((await models()).find((m) => m.name === "model-a")?.preferences, {
        effort: "high",
      });

      state.catalog = Array.from({ length: 500 }, (_, i) => lm(`bulk-${i}`));
      await refresh();
      assert.equal((await models()).length, 500);
      assert.equal(await readFile(cfgPath, "utf8"), cfgBefore);
    },
  );
});

test("hybrid provider preserves manual models across valid empty catalog, resolves overlap cleanly, and isolates cross-instance models", async () => {
  const state: { byBucket: Record<string, ModelProfile[]> } = {
    byBucket: {
      one: [
        lm("shared-model", { contextLength: 128_000 }),
        lm("catalog-only", { contextLength: 64_000 }),
      ],
      two: [lm("shared-model", { contextLength: 32_000 })],
    },
  };
  const body = `createInstance(ctx){const b=String(ctx.config.bucket??"one");return{catalog:{async list(){return structuredClone(state.byBucket[b]??[]);}},chat:{async *streamTurn(){}}};}`;

  await installCatalogProvider(
    "hybrid",
    state,
    body,
    { manual: true, configFields: ["bucket"] },
    async ({ registry, spiritDataDir, extensionId }) => {
      const connect = (bucket: string, setActiveModel = false) =>
        connectProviderInstance(registry, {
          extensionId,
          providerId: "hybrid",
          config: { bucket },
          setActiveModel,
        });
      const [id1, id2] = [
        (await connect("one", true)).instance.id,
        (await connect("two")).instance.id,
      ];
      const manual = (name: string, contextLength: number) => ({
        name,
        profile: { capabilities: ["languageModel" as const], contextLength },
      });

      await addManualModelsToInstance(registry, {
        instanceId: id1,
        models: [manual("shared-model", 16_000), manual("manual-only", 8_000)],
      });
      await updateModelPreferencesOnInstance(registry, {
        instanceId: id1,
        modelName: "shared-model",
        patch: { effort: "high" },
      });

      const cfg = await readExtensionSpiritConfig(spiritDataDir);
      const inspect = async (id: string) =>
        (await registry.inspectInstances(cfg)).find((i) => i.id === id)!;
      const [m1, m2] = [(await inspect(id1)).models[0], (await inspect(id2)).models[0]];
      assert.equal(m1?.profile?.contextLength, 128_000);
      assert.equal(m1?.preferences?.effort, "high");
      assert.equal(m2?.profile?.contextLength, 32_000);
      assert.equal(m2?.preferences, undefined);

      state.byBucket["one"] = [];
      await registry.refreshCatalog(cfg, id1, { force: true });
      const i1Empty = await inspect(id1);
      assert.equal(i1Empty.catalog?.state, "empty");
      assert.deepEqual(
        i1Empty.models.map((m) => m.name),
        ["shared-model", "manual-only"],
      );
      assert.equal(i1Empty.models[0]?.profile?.contextLength, 16_000);
      assert.equal(i1Empty.models[0]?.preferences?.effort, "high");

      state.byBucket["one"] = [lm("shared-model", { contextLength: 128_000 })];
      await registry.refreshCatalog(cfg, id1, { force: true });
      const rmManual = (modelName: string) =>
        removeManualModelFromInstance(registry, { instanceId: id1, modelName });
      const overlap = await rmManual("shared-model");
      assert.equal(overlap.activeModelCleared, false);
      assert.deepEqual(overlap.config.activeModel, { providerId: id1, name: "shared-model" });

      await addManualModelsToInstance(registry, {
        instanceId: id1,
        models: [],
        setActiveModel: { providerId: id1, name: "manual-only" },
      });
      const manualOnly = await rmManual("manual-only");
      assert.equal(manualOnly.removed, true);
      assert.equal(manualOnly.activeModelCleared, true);
    },
  );
});

test("cold-cache refresh failures propagate ProviderContractError and disconnect during archive.read/createInstance never resurrects archive", async () => {
  const state = {
    mode: "auth" as "auth" | "malformed" | "offline" | "abort" | "ok",
    authError: new ProviderContractError({
      kind: "auth",
      retryable: false,
      message: "HTTP 401",
      detail: { status: 401 },
    }),
    blockCreate: false,
    onCreateEntered: () => {},
    createGate: Promise.resolve(),
    disposeCalls: 0,
    listCalls: 0,
  };
  const body = `async createInstance(){if(state.blockCreate){state.onCreateEntered();await state.createGate;}return{catalog:{async list(s){state.listCalls+=1;if(state.mode==="auth")throw state.authError;if(state.mode==="malformed")return{notAnArray:true};if(state.mode==="offline")throw new Error("ECONNREFUSED upstream offline");if(state.mode==="abort")await new Promise((_,rej)=>s.addEventListener("abort",()=>rej(new Error("aborted")),{once:true}));return[{name:"recovered",capabilities:["languageModel"]}];}},chat:{async *streamTurn(){}},jsonSchema:{async generate(){return{data:{}};}},modelCapabilities:{illustration:{async invoke(){return[];}}},async dispose(){state.disposeCalls+=1;}};}`;
  const operationOwner = "built-in/illustrator";

  await installCatalogProvider(
    "cold-err",
    state,
    body,
    {
      capabilities: ["chat", "jsonSchema", "catalog"],
      modelCapabilities: { illustration: { extensionId: operationOwner, options: [] } },
    },
    async ({ registry, extensionId }) => {
      const connect = () =>
        connectProviderInstance(registry, {
          extensionId,
          providerId: "cold-err",
          skipTestConnection: true,
          primeCatalog: false,
        });
      const conn1 = await connect();
      const cfg = conn1.config;
      const chat = (signal?: AbortSignal) => firstChat(registry, cfg, "cold-err", "any", signal);

      const isAuth = (e: unknown) =>
        e instanceof ProviderContractError &&
        e.kind === "auth" &&
        !(e instanceof ProviderModelNotFoundError);
      const schemaReq = {
        instanceId: "cold-err",
        modelName: "any",
        purpose: "agent" as const,
        messages: [],
        schemaName: "t",
        schema: { type: "object" },
      };
      for (const run of [
        () => chat(),
        () => registry.generateJsonSchema(cfg, schemaReq),
        () =>
          registry.invokeModelCapability(cfg, {
            instanceId: "cold-err",
            capability: "illustration",
            ownerExtensionId: operationOwner,
            model: "any",
            prompt: "cat",
            options: {},
            references: [],
          }),
      ]) {
        await assert.rejects(run, isAuth);
      }

      const ac = new AbortController();
      ac.abort(new Error("caller cancelled"));
      const cases: Array<[typeof state.mode, (e: unknown) => boolean, AbortSignal?]> = [
        ["malformed", (e) => e instanceof ProviderContractError && e.kind === "server"],
        ["offline", (e) => e instanceof ProviderContractError && /ECONNREFUSED/.test(e.message)],
        ["abort", (e) => e instanceof ProviderContractError && e.kind === "aborted", ac.signal],
      ];
      for (const [mode, pred, signal] of cases) {
        state.mode = mode;
        await assert.rejects(() => chat(signal), pred);
      }

      // Disconnect during archive.read or createInstance aborts refresh and never resurrects archive.
      const disconnectWhileBlocked = async (
        c: typeof conn1,
        entered: ReturnType<typeof deferred>,
        gate: ReturnType<typeof deferred>,
      ) => {
        const pending = registry.refreshCatalog(c.config, c.instance.id, { force: true });
        await entered.promise;
        await disconnectProviderInstance(registry, { instanceId: c.instance.id });
        gate.resolve();
        assert.equal(await pending, undefined);
        assert.equal(state.listCalls, 0);
        assert.equal(await registry.archive.read(c.instance.id), undefined);
      };

      state.mode = "ok";
      state.listCalls = 0;
      const [readEntered, readGate] = [deferred(), deferred()];
      const origRead = registry.archive.read.bind(registry.archive);
      const readSpy = vi.spyOn(registry.archive, "read").mockImplementationOnce(async (...args) => {
        readEntered.resolve();
        await readGate.promise;
        return origRead(...args);
      });
      await disconnectWhileBlocked(conn1, readEntered, readGate);
      readSpy.mockRestore();

      const conn2 = await connect();
      const [createEntered, createGate] = [deferred(), deferred()];
      Object.assign(state, {
        onCreateEntered: createEntered.resolve,
        createGate: createGate.promise,
        blockCreate: true,
      });
      const disposesBefore = state.disposeCalls;
      await disconnectWhileBlocked(conn2, createEntered, createGate);
      state.blockCreate = false;
      assert.equal(state.disposeCalls, disposesBefore + 1);
    },
  );
});

test("inspections see progress and settlement only for visible refreshes", async () => {
  const state = { shouldFail: false, gate: Promise.resolve(), onEntered: () => {} };
  const notified: string[] = [];
  const body = `createInstance(){return{catalog:{async list(){state.onEntered();await state.gate;if(state.shouldFail)throw new Error("upstream unavailable");return[{name:"stable-model",capabilities:["languageModel"]}];}},chat:{async *streamTurn(){}}};}`;
  await installCatalogProvider(
    "settle-cat",
    state,
    body,
    { catalogTtl: "1h", onCatalogChanged: (event) => notified.push(event.instanceId) },
    async ({ registry, extensionId }) => {
      const cfg: RegCfg = {
        schemaVersion: 1,
        providers: [{ id: "settle-cat", extensionId, provider: "settle-cat", config: {} }],
      };
      await registry.refreshCatalog(cfg, "settle-cat", { force: true, throwOnError: true });
      assert.deepEqual(notified, ["settle-cat"]);

      const initial = (await registry.inspectInstances(cfg))[0];
      const write = vi.spyOn(registry.archive, "write");
      for (const silent of [true, false]) {
        for (const shouldFail of [false, true]) {
          const [entered, gate] = [deferred(), deferred()];
          notified.length = 0;
          Object.assign(state, { onEntered: entered.resolve, gate: gate.promise, shouldFail });
          const refresh = registry.refreshCatalog(cfg, "settle-cat", { force: true, silent });
          await entered.promise;
          const pending = (await registry.inspectInstances(cfg))[0];
          assert.equal(pending?.catalog?.refreshing, !silent);
          assert.deepEqual(pending?.models, initial?.models);
          gate.resolve();
          await refresh;
          assert.deepEqual(notified, silent ? [] : ["settle-cat"]);
          if (silent) {
            assert.equal(write.mock.calls.length, 0);
            assert.deepEqual((await registry.inspectInstances(cfg))[0], initial);
          }
          assert.equal((await registry.inspectInstances(cfg))[0]?.catalog?.refreshing, false);
        }
      }
    },
  );
});
