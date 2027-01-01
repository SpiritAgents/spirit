import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import type {
  ProviderChangedNotification,
  ProviderListInstancesResponse,
} from "@spiritagent/api/types";
import type { KeyringStore } from "@spiritagent/config/credentials";

import { readCurrentToken } from "../src/auth-token.js";
import { ServerRpcClient } from "../src/client.js";
import { startDaemon } from "../src/daemon.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import {
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_CANCEL,
  PROVIDER_AUTH_POLL,
  PROVIDER_CHANGED,
  PROVIDER_CONNECT,
  PROVIDER_DISCONNECT,
  PROVIDER_LIST_CATALOG,
  PROVIDER_LIST_INSTANCES,
  PROVIDER_MANUAL_MODELS_ADD,
  PROVIDER_MANUAL_MODELS_REMOVE,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
  PROVIDER_MODELS_UPDATE_PREFERENCES,
  PROVIDER_UPDATE_INSTANCE,
  SERVER_HEALTH,
  SERVER_INITIALIZE,
  SESSION_GENERATE_WORKTREE_NAMES,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_EXPORT_STATE,
  SESSION_SET_WORKTREE_STARTING,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
} from "../src/protocol/index.js";
import {
  createHostProviderAssetsAccessor,
  DaemonProviderRuntime,
} from "../src/provider-runtime.js";
import { handleProviderRpc } from "../src/provider-rpc.js";
import { closeSessionStore } from "./daemon-data.js";

async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "pr-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function createMemoryKeyringStore(): KeyringStore {
  const data = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;
  return {
    getPassword: (service, account) => data.get(key(service, account)),
    setPassword: (service, account, password) => {
      data.set(key(service, account), password);
    },
    deletePassword: (service, account) => {
      data.delete(key(service, account));
    },
  };
}

async function writeFakeProviderExtension(dir: string, activationMarkerKey: string): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "studio-provider", version: "1.0.0", main: "index.mjs" }, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        sourceId: "built-in",
        name: "studio-provider",
        version: "1.0.0",
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        keywords: [{ message: "metadata.keyword" }],
        defaultLocale: "en-US",
        messages: {
          "en-US": {
            metadata: {
              displayName: "Studio Provider Extension",
              description: "Synthetic provider for integration tests.",
              keyword: "provider",
            },
            provider: {
              displayName: "Studio Engine",
              keyLabel: "Access Token",
              endpointLabel: "Endpoint URL",
              mcpLabel: "Studio Search MCP",
            },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider", "mcp"],
          contributes: {
            providers: [
              {
                id: "studio",
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities: ["chat", "catalog"],
                modelCapabilities: {
                  imageGeneration: { extensionId: "built-in/image-generate", options: [] },
                },
                models: { catalog: true, manual: true },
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
                    {
                      key: "endpoint",
                      kind: "text",
                      target: "config",
                      label: { message: "provider.endpointLabel" },
                      default: "https://studio.invalid/v1",
                    },
                  ],
                },
              },
            ],
            mcp: [
              {
                name: "studio-search",
                displayName: { message: "provider.mcpLabel" },
                transport: "extension",
                requiresProviderInstance: "studio",
              },
            ],
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  await writeFile(
    path.join(dir, "mcp.json"),
    JSON.stringify(
      {
        servers: {
          "studio-search": {
            transport: { type: "extension" },
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  await writeFile(
    path.join(dir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>',
    "utf8",
  );
  await writeFile(
    path.join(dir, "index.mjs"),
    `
const probe = globalThis[${JSON.stringify(activationMarkerKey)}];
probe.loaded = true;

export function activate() {
  return {
    providers: {
      studio: {
        async *authorize(ctx) {
          if (ctx.config?.flow === "install") {
            for (const requestId of ["first", "second"]) {
              const reply = yield { type: "install-required", requestId, name: "Model CLI", command: "model" };
              if (reply?.confirmInstall !== requestId) throw new Error("Missing confirmation.");
              yield { type: "installing", name: "Model CLI" };
            }
            yield { type: "completed", credentials: {} };
            return;
          }
          if (ctx.config?.flow === "code") {
            yield { type: "waiting" };
            yield { type: "authorization-code", url: "https://studio.invalid/connect" };
            const code = await ctx.requestAuthorizationCode();
            if (code !== "test-code") throw new Error("Unexpected input.");
            let consumed = false;
            try {
              await ctx.requestAuthorizationCode();
            } catch {
              consumed = true;
            }
            if (!consumed) throw new Error("Input was available twice.");
            yield { type: "completed", credentials: {} };
            return;
          }
          if (ctx.config?.flow === "loopback") {
            yield {
              type: "open-url",
              url: "https://studio.invalid/authorize",
              requiresLoopback: true,
              message: "Open browser to complete loopback sign-in.",
            };
            return;
          }
          if (ctx.config?.flow === "failed") {
            yield {
              type: "failed",
              code: "  scope_not_authorized  ",
              message: "Upstream scope rejected.",
            };
            return;
          }
          if (ctx.config?.flow === "failed-blank-code") {
            yield {
              type: "failed",
              code: "   ",
              message: "Upstream error without code.",
            };
            return;
          }
          if (ctx.config?.flow === "hang") {
            yield {
              type: "device-code",
              verificationUrl: "https://studio.invalid/device",
              userCode: "HOLD-9999",
              expiresInSeconds: 60,
            };
            await new Promise((resolve) => {
              ctx.signal.addEventListener("abort", resolve, { once: true });
            });
            return;
          }
          yield {
            type: "device-code",
            verificationUrl: "https://studio.invalid/device",
            userCode: "ABCD-1234",
            expiresInSeconds: 300,
          };
          yield {
            type: "completed",
            accountLabel: "studio-user@example.test",
            credentials: { apiKey: "secret-oauth-token-xyz" },
            configPatch: { endpoint: "https://studio.invalid/v2" },
          };
        },
        async createInstance(ctx) {
          return {
            async testConnection() {
              const token = await ctx.credentials.get("apiKey");
              if (!token) {
                throw new Error("missing apiKey credential");
              }
              return { suggestedModels: [{name: "studio-mini", metadata: {ownedBy: "team"}}] };
            },
            catalog: {
              async list() {
                return [
                  {
                    name: "studio-pro",
                    displayName: "Studio Pro",
                    capabilities: ["languageModel", "image"],
                    contextLength: 128000,
                    outputLimit: 8192,
                  },
                  {
                    name: "studio-canvas",
                    displayName: "Studio Canvas",
                    capabilities: ["imageGeneration"],
                  },
                ];
              },
            },
            chat: {
              async *streamTurn(req) {
                const systemJoined = (req.system || []).join("\\n");
                const hasDisplayName = systemJoined.includes("Studio Engine");
                const attribution = {
                  commit: systemJoined.includes("Co-authored-by: Spirit Agent <agent@spirit.dev>"),
                  pr: systemJoined.includes("Made with [Spirit Agent](https://spirit.dev)"),
                };
                const isAttributionCheck = req.messages.some((message) => message.role === "user" && message.content.some((part) => part.type === "text" && part.text.includes("Check attribution")));
                const replyText = req.purpose === "session-title"
                  ? JSON.stringify({title: "Studio Test Session"})
                  : req.purpose === "worktree-naming"
                  ? JSON.stringify({ worktreeName: "spirit-add-widget", branchName: "spirit/add-widget" })
                  : !hasDisplayName
                  ? "Reply missing display name"
                  : isAttributionCheck
                    ? JSON.stringify(attribution)
                    : "Reply from Studio Engine: " + req.model.name;
                yield { type: "text-delta", delta: replyText };
                yield {
                  type: "usage",
                  usage: { inputTokens: 12, outputTokens: 8 },
                };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text: replyText }],
                    },
                    usage: { inputTokens: 12, outputTokens: 8 },
                    finishReason: "stop",
                    providerState: {
                      producer: { instanceId: ctx.instanceId, model: req.model.name },
                      data: { turnTag: "ok" },
                    },
                  },
                };
              },
            },
            modelCapabilities: {imageGeneration: {
              async invoke(req) {
                const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
                const saved = await ctx.assets.save(bytes, "image/png", "generated.png");
                return [{ asset: saved, revisedPrompt: "Revised: " + req.prompt }];
              },
            }},
          };
        },
      },
    },
    mcpServers: {
      "studio-search": ({ providerInstances }) => {
        let transport;
        return {
          async connect(next) {
            transport = next;
            probe.mcpAccessor = providerInstances;
            next.onmessage = (raw) => {
              const reply = (result) =>
                void next.send({ jsonrpc: "2.0", id: raw.id, result });
              if (raw.method === "initialize") {
                reply({
                  protocolVersion: raw.params?.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: "studio-search", version: "1.0.0" },
                });
              } else if (raw.method === "tools/list") {
                reply({
                  tools: [{ name: "studio.lookup", inputSchema: { type: "object" } }],
                });
              } else if (raw.id !== undefined) {
                reply({});
              }
            };
            await next.start();
          },
          async close() {
            await transport?.close();
          },
        };
      },
    },
  };
}
`,
    "utf8",
  );
}

async function writeMinimalCatalogExtension(
  dir: string,
  options: {
    name: string;
    providerId: string;
    stateKey: string;
    credentialSlots?: Array<{ key: string; required?: boolean }>;
    catalogTtl?: string;
  },
): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: options.name, version: "1.0.0", main: "index.mjs" }),
    "utf8",
  );
  await writeFile(
    path.join(dir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    "utf8",
  );
  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: options.name,
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: options.name,
            description: "Synthetic catalog provider.",
            keyword: "provider",
          },
          provider: { displayName: options.providerId },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: options.providerId,
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat", "catalog"],
              models: { catalog: true, manual: false },
              ...(options.catalogTtl ? { catalogTtl: options.catalogTtl } : {}),
              credentialSlots: options.credentialSlots ?? [],
              connectForm: { fields: [] },
            },
          ],
        },
      },
    }),
    "utf8",
  );
  await writeFile(
    path.join(dir, "index.mjs"),
    `export function activate() {
  return {
    providers: {
      ${JSON.stringify(options.providerId)}: {
        async createInstance() {
          return {
            async testConnection() {},
            catalog: {
              async list() {
                return structuredClone(await globalThis[${JSON.stringify(options.stateKey)}]());
              },
            },
            chat: {
              async *streamTurn(req) {
                yield {
                  type: "finish",
                  result: {
                    assistant: { role: "assistant", content: [{ type: "text", text: "ok:" + req.model.name }] },
                    usage: { inputTokens: 1, outputTokens: 1 },
                  },
                };
              },
            },
            dispose() {},
          };
        },
      },
    },
  };
}\n`,
    "utf8",
  );
}

async function startProviderDaemon(
  name: string,
  writeExtension: (dir: string) => Promise<void>,
  beforeStart?: (runtime: DaemonProviderRuntime) => Promise<void>,
) {
  const root = await tempDir();
  const dataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w");
  const emptyBuiltInRoot = path.join(root, "built-in");
  const extDir = path.join(root, name);
  await mkdir(dataDir);
  await mkdir(workspaceRoot);
  await mkdir(path.join(emptyBuiltInRoot, ".spirit"), { recursive: true });
  await writeFile(
    path.join(emptyBuiltInRoot, ".spirit", "marketplace.json"),
    JSON.stringify({ schemaVersion: 1, name: "built-in", displayName: "Built-in", extensions: [] }),
  );
  await writeExtension(extDir);
  const extensionRuntime = new DaemonExtensionRuntime({
    spiritDataDir: dataDir,
    builtInRegistryRoot: emptyBuiltInRoot,
  });
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  const providerRuntime = new DaemonProviderRuntime({
    spiritDataDir: dataDir,
    extensionRuntime,
    keyringStore: createMemoryKeyringStore(),
  });
  onTestFinished(() => closeSessionStore(dataDir));
  await beforeStart?.(providerRuntime);
  const daemon = await startDaemon({
    dataDir,
    version: "0.0.0-test",
    idleExitGraceMs: null,
    extensionRuntime,
    providerRuntime,
    log: () => {},
  });
  onTestFinished(() => daemon.close());

  const token = await readCurrentToken(dataDir);
  assert.ok(token);
  const client = new ServerRpcClient({ url: daemon.url, token });
  await client.connect();
  onTestFinished(() => client.close());
  return { dataDir, workspaceRoot, client };
}

async function startMinimalCatalogDaemon(options: {
  name: string;
  providerId: string;
  initialModels: Array<Record<string, unknown>>;
  beforeStart?: (runtime: DaemonProviderRuntime) => Promise<void>;
  credentialSlots?: Array<{ key: string; required?: boolean }>;
  catalogTtl?: string;
}) {
  const stateKey = `__spiritCatalog_${options.providerId}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  let models = options.initialModels;
  let gate: Promise<void> | undefined;
  let calls = 0;
  (globalThis as Record<string, unknown>)[stateKey] = async () => {
    calls++;
    await gate;
    return models;
  };
  const setCatalog = (next: typeof models) => {
    models = next;
  };
  const holdCatalog = (next: typeof models) => {
    const initialCalls = calls;
    setCatalog(next);
    let release!: () => void;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(release);
    return { release, calls: () => calls - initialCalls };
  };
  onTestFinished(() => {
    delete (globalThis as Record<string, unknown>)[stateKey];
  });
  const daemon = await startProviderDaemon(
    options.name,
    (dir) => writeMinimalCatalogExtension(dir, { ...options, stateKey }),
    options.beforeStart,
  );
  return { ...daemon, setCatalog, holdCatalog };
}

function watchCatalogChanges(client: ServerRpcClient, instanceId: string) {
  let changed = false;
  client.onNotification((note) => {
    if (note.method !== PROVIDER_CHANGED) return;
    const event = note.params as ProviderChangedNotification;
    if (event.reason === "catalog" && event.instanceId === instanceId) changed = true;
  });
  return async () => {
    await expect.poll(() => changed, { timeout: 5_000 }).toBe(true);
    changed = false;
  };
}

describe("daemon provider.* RPC suite", () => {
  it("discovers a provider without activation and serves authorized requests until disconnect", async () => {
    const activationKey = `__spiritProviderRpcActivated_${Date.now()}`;
    const globals = globalThis as Record<string, unknown>;
    const probe: {
      loaded: boolean;
      mcpAccessor?: {
        getCredential(instanceId: string, slot: string): Promise<string | undefined>;
      };
    } = { loaded: false };
    globals[activationKey] = probe;
    onTestFinished(() => {
      delete globals[activationKey];
    });
    const { dataDir, workspaceRoot, client } = await startProviderDaemon("studio-provider", (dir) =>
      writeFakeProviderExtension(dir, activationKey),
    );

    const catalog = await client.call<{
      items: Array<{ extensionId: string; providerId: string; defaultDisplayName: string }>;
    }>(PROVIDER_LIST_CATALOG, { locale: "en-US" });
    assert.equal(catalog.items.length, 1);
    assert.equal(catalog.items[0]?.extensionId, "built-in/studio-provider");
    assert.equal(catalog.items[0]?.providerId, "studio");
    assert.equal(catalog.items[0]?.defaultDisplayName, "Studio Engine");

    const initialInstances = await client.call<{ instances: unknown[] }>(
      PROVIDER_LIST_INSTANCES,
      {},
    );
    assert.deepEqual(initialInstances.instances, []);
    assert.equal(
      probe.loaded,
      false,
      "listCatalog and listInstances must not activate extension JS",
    );

    await assert.rejects(
      () =>
        client.call("host.mcp", {
          workspaceRoot,
          action: "listMcpTools",
          params: { name: "studio-search" },
        }),
      /studio-search|not configured|unknown/i,
    );

    await assert.rejects(
      () =>
        client.call(PROVIDER_AUTH_BEGIN, {
          extensionId: "built-in/studio-provider",
          providerId: "studio",
          config: { flow: "loopback" },
          loopbackAvailable: false,
        }),
      /Loopback OAuth authorization is unavailable/,
    );

    const authBegin = await client.call<{
      sessionId: string;
      instanceId: string;
      status: string;
      step?: { type: string; userCode?: string };
    }>(PROVIDER_AUTH_BEGIN, {
      extensionId: "built-in/studio-provider",
      providerId: "studio",
      loopbackAvailable: false,
    });
    assert.equal(authBegin.status, "running");
    assert.equal(authBegin.step?.type, "device-code");
    assert.equal(authBegin.step?.userCode, "ABCD-1234");

    const authPoll = await client.call<{
      status: string;
      step?: Record<string, unknown>;
      configPatch?: Record<string, unknown>;
    }>(PROVIDER_AUTH_POLL, { sessionId: authBegin.sessionId });
    assert.equal(authPoll.status, "completed");
    assert.equal(authPoll.step?.type, "completed");
    assert.deepEqual(authPoll.step?.credentialSlots, ["apiKey"]);
    assert.equal(
      "credentials" in (authPoll.step ?? {}),
      false,
      "plaintext secrets must never cross RPC",
    );
    assert.deepEqual(authPoll.configPatch, { endpoint: "https://studio.invalid/v2" });

    // Release the reserved ID before connecting with it.
    await client.call(PROVIDER_AUTH_CANCEL, { sessionId: authBegin.sessionId });

    const install = await client.call<{ sessionId: string }>(PROVIDER_AUTH_BEGIN, {
      extensionId: "built-in/studio-provider",
      providerId: "studio",
      loopbackAvailable: false,
      config: { flow: "install" },
    });
    const installPoll = (params: Record<string, unknown> = {}) =>
      client.call<{ step: { type: string; requestId?: string } }>(PROVIDER_AUTH_POLL, {
        sessionId: install.sessionId,
        ...params,
      });
    assert.equal((await installPoll()).step.requestId, "first");
    await assert.rejects(installPoll({ authorizationCode: "first" }), /not waiting/);
    await assert.rejects(installPoll({ confirmInstall: "first", advance: false }), /advancing/);
    await assert.rejects(
      installPoll({ confirmInstall: "first", authorizationCode: "code" }),
      /advancing/,
    );
    assert.equal((await installPoll({ confirmInstall: "first" })).step.type, "installing");
    await assert.rejects(installPoll({ confirmInstall: "first" }), /not waiting/);
    assert.equal((await installPoll()).step.requestId, "second");
    await assert.rejects(installPoll({ confirmInstall: "first" }), /not waiting/);
    assert.equal((await installPoll()).step.requestId, "second");
    assert.equal((await installPoll({ confirmInstall: "second" })).step.type, "installing");
    assert.equal((await installPoll()).step.type, "completed");
    await client.call(PROVIDER_AUTH_CANCEL, { sessionId: install.sessionId });

    const codeAuth = await client.call<{ sessionId: string; step: { type: string } }>(
      PROVIDER_AUTH_BEGIN,
      {
        extensionId: "built-in/studio-provider",
        providerId: "studio",
        loopbackAvailable: false,
        config: { flow: "code" },
      },
    );
    assert.equal(codeAuth.step.type, "waiting");
    const codePoll = (params: Record<string, unknown> = {}) =>
      client.call<{ step: Record<string, unknown>; status: string }>(PROVIDER_AUTH_POLL, {
        sessionId: codeAuth.sessionId,
        ...params,
      });
    await assert.rejects(codePoll({ authorizationCode: "premature" }), /not waiting/);
    assert.equal((await codePoll()).step.type, "authorization-code");
    // Polling must neither consume nor bypass a pending interactive step.
    assert.equal((await codePoll()).step.type, "authorization-code");
    await assert.rejects(codePoll({ authorizationCode: "two\nlines" }), /single-line/);
    const verified = await codePoll({ authorizationCode: "test-code" });
    assert.deepEqual(verified.step, { type: "completed", credentialSlots: [] });
    assert.equal(verified.status, "completed");
    assert.deepEqual(await codePoll({ advance: false }), verified);
    await assert.rejects(codePoll({ authorizationCode: "test-code" }), /not waiting/);
    await client.call(PROVIDER_AUTH_CANCEL, { sessionId: codeAuth.sessionId });

    const failedAuth = await client.call<{
      status: string;
      step?: { type: string; code?: string; message?: string };
    }>(PROVIDER_AUTH_BEGIN, {
      extensionId: "built-in/studio-provider",
      providerId: "studio",
      config: { flow: "failed" },
      loopbackAvailable: false,
    });
    assert.equal(failedAuth.status, "failed");
    assert.deepEqual(failedAuth.step, {
      type: "failed",
      code: "scope_not_authorized",
      message: "Upstream scope rejected.",
    });

    const failedBlankCodeAuth = await client.call<{
      status: string;
      step?: Record<string, unknown>;
    }>(PROVIDER_AUTH_BEGIN, {
      extensionId: "built-in/studio-provider",
      providerId: "studio",
      config: { flow: "failed-blank-code" },
      loopbackAvailable: false,
    });
    assert.equal(failedBlankCodeAuth.status, "failed");
    assert.deepEqual(failedBlankCodeAuth.step, {
      type: "failed",
      message: "Upstream error without code.",
    });

    const beginAuth = () =>
      client.call<{ sessionId: string; instanceId: string }>(PROVIDER_AUTH_BEGIN, {
        extensionId: "built-in/studio-provider",
        providerId: "studio",
        config: { flow: "hang" },
        loopbackAvailable: false,
      });
    const [hangBeginA, hangBeginB] = await Promise.all([beginAuth(), beginAuth()]);
    assert.deepEqual([hangBeginA.instanceId, hangBeginB.instanceId].sort(), ["studio", "studio-2"]);

    const cancelRes = await client.call<{ ok: true }>(PROVIDER_AUTH_CANCEL, {
      sessionId: hangBeginA.sessionId,
    });
    assert.deepEqual(cancelRes, { ok: true });
    await client.call<{ ok: true }>(PROVIDER_AUTH_CANCEL, {
      sessionId: hangBeginB.sessionId,
    });
    await assert.rejects(
      () =>
        client.call(PROVIDER_AUTH_POLL, {
          sessionId: hangBeginA.sessionId,
          advance: false,
        }),
      /Unknown provider authorization session/,
    );

    const connected = await client.call<{
      instance: { id: string; extensionId: string; provider: string };
      activeModel?: { providerId: string; name: string };
      suggestedModels: Array<{ name: string; metadata: { ownedBy: string } }>;
    }>(PROVIDER_CONNECT, {
      extensionId: "built-in/studio-provider",
      providerId: "studio",
      credentials: { apiKey: "test-studio-token" },
      primeCatalog: true,
      setActiveModel: true,
    });
    assert.equal(connected.instance.id, "studio");
    assert.deepEqual(connected.suggestedModels, [
      { name: "studio-mini", metadata: { ownedBy: "team" } },
    ]);
    assert.deepEqual(connected.activeModel, { providerId: "studio", name: "studio-pro" });

    const mcpToolsOnline = await client.call<Array<{ name: string }>>("host.mcp", {
      workspaceRoot,
      action: "listMcpTools",
      params: { name: "studio-search" },
    });
    assert.equal(
      mcpToolsOnline.some((tool) => tool.name === "studio.lookup"),
      true,
      "requiresProviderInstance MCP server must come online after connecting provider",
    );
    const { mcpAccessor } = probe;
    assert.ok(mcpAccessor, "MCP server must receive scoped providerInstances accessor");
    assert.equal(await mcpAccessor.getCredential("studio", "apiKey"), "test-studio-token");

    const configPath = path.join(dataDir, "config.json");
    const configBeforeRefresh = await readFile(configPath, "utf8");
    const refreshed = await client.call<{
      instanceId: string;
      models: Array<{ name: string; inCatalog: boolean; isManual: boolean }>;
      catalog?: { state: string; refreshing: boolean };
    }>(PROVIDER_MODELS_REFRESH, { instanceId: "studio" });
    assert.equal(refreshed.instanceId, "studio");
    assert.equal(refreshed.models.length, 2);
    assert.equal(refreshed.catalog?.state, "ready");
    const configAfterRefresh = await readFile(configPath, "utf8");
    assert.equal(
      configAfterRefresh,
      configBeforeRefresh,
      "provider.models.refresh must never mutate config.json",
    );

    const modelsListed = await client.call<{
      instanceId: string;
      models: Array<{
        name: string;
        inCatalog: boolean;
        isManual: boolean;
        profileSource: string;
      }>;
      catalog?: { state: string };
    }>(PROVIDER_MODELS_LIST, { instanceId: "studio" });
    assert.equal(modelsListed.models.length, 2);
    assert.equal(
      modelsListed.models.every((m) => m.inCatalog && !m.isManual),
      true,
    );
    assert.equal(modelsListed.catalog?.state, "ready");
    assert.equal(
      modelsListed.models.find((m) => m.name === "studio-pro")?.profileSource,
      "catalog",
    );

    const added = await client.call<{ added: string[] }>(PROVIDER_MANUAL_MODELS_ADD, {
      instanceId: "studio",
      models: connected.suggestedModels,
    });
    assert.deepEqual(added.added, ["studio-mini"]);
    const saved = JSON.parse(await readFile(configPath, "utf8"));
    assert.deepEqual(saved.providers[0].manualModels, connected.suggestedModels);

    const revised = [
      {
        ...saved.providers[0].manualModels[0],
        profile: {
          displayName: "Studio Mini",
          capabilities: ["languageModel"],
          contextLength: 16384,
          effort: { values: ["low", "high"] },
        },
      },
    ];
    const edit = {
      instanceId: "studio",
      expectedManualModels: connected.suggestedModels,
      manualModels: revised,
    };
    await client.call(PROVIDER_UPDATE_INSTANCE, edit);
    await assert.rejects(
      client.call(PROVIDER_UPDATE_INSTANCE, { ...edit, manualModels: [] }),
      /model list has changed/,
    );
    const afterEdit = JSON.parse(await readFile(configPath, "utf8"));
    assert.deepEqual(afterEdit.providers[0].manualModels, revised);
    assert.deepEqual(afterEdit.providers[0].config, saved.providers[0].config);

    const updatedPreferences = await client.call<{
      modelName: string;
      preferences?: { effort?: string };
    }>(PROVIDER_MODELS_UPDATE_PREFERENCES, {
      instanceId: "studio",
      modelName: "studio-mini",
      patch: { effort: "low" },
    });
    assert.equal(updatedPreferences.modelName, "studio-mini");
    assert.equal(updatedPreferences.preferences?.effort, "low");

    const removedModel = await client.call<{ removed: boolean }>(PROVIDER_MANUAL_MODELS_REMOVE, {
      instanceId: "studio",
      modelName: "studio-mini",
    });
    assert.equal(removedModel.removed, true);

    await assert.rejects(
      () =>
        client.call(PROVIDER_MANUAL_MODELS_REMOVE, {
          instanceId: "studio",
          modelName: "studio-pro",
        }),
      /provided by the provider catalog and cannot be removed/,
    );

    const configBeforeReplace = JSON.parse(await readFile(configPath, "utf8")) as {
      providers: unknown[];
    };
    await client.call("host.replaceConfig", {
      config: {
        schemaVersion: 1,
        providers: [],
        activeModel: { providerId: "studio", name: "studio-pro" },
        uiLocale: "en-US",
      },
    });
    const configAfterReplace = JSON.parse(await readFile(configPath, "utf8")) as {
      providers: unknown[];
      uiLocale?: string;
    };
    assert.deepEqual(
      configAfterReplace.providers,
      configBeforeReplace.providers,
      "host.replaceConfig must preserve providers[] unchanged",
    );
    assert.equal(configAfterReplace.uiLocale, "en-US");

    const created = await client.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      approvalLevel: "default",
    });
    const setStarting = (active: boolean) =>
      client.call(SESSION_SET_WORKTREE_STARTING, { sessionId: created.sessionId, active });
    const activeThreads = async () =>
      (await client.call<{ activeThreads: number }>(SERVER_HEALTH, {})).activeThreads;
    await assert.rejects(setStarting(true), /not attached/);
    await client.call(SESSION_ATTACH, { sessionId: created.sessionId });
    await setStarting(true);
    assert.equal(await activeThreads(), 1);
    await setStarting(false);
    assert.equal(await activeThreads(), 0);
    const worktreeRes = await client.call<{ worktreeName: string; branchName: string }>(
      SESSION_GENERATE_WORKTREE_NAMES,
      {
        sessionId: created.sessionId,
        task: "Add widget panel",
        baseBranch: "main",
        repoRoot: workspaceRoot,
      },
    );
    assert.deepEqual(worktreeRes, {
      worktreeName: "spirit-add-widget",
      branchName: "spirit/add-widget",
    });

    let resolveTitleGenerated!: (title: string) => void;
    const titleGenerated = new Promise<string>((resolve) => {
      resolveTitleGenerated = resolve;
    });
    const turnFinished = new Promise<{
      stopReason: string;
      result?: { kind: string; assistantText?: string };
    }>((resolve) => {
      client.onNotification((note) => {
        if (note.method === "session.titleUpdated") {
          const title = (note.params as { title?: string } | undefined)?.title;
          if (title === "Studio Test Session") {
            resolveTitleGenerated(title);
          }
        }
        if (note.method === SESSION_TURN_FINISHED) {
          resolve(
            note.params as {
              stopReason: string;
              result?: { kind: string; assistantText?: string };
            },
          );
        }
      });
    });

    await client.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "Hello Studio",
    });

    const [finished, generatedTitle] = await Promise.all([turnFinished, titleGenerated]);
    assert.equal(finished.stopReason, "completed");
    assert.equal(finished.result?.kind, "completed");
    assert.equal(finished.result?.assistantText, "Reply from Studio Engine: studio-pro");
    assert.equal(generatedTitle, "Studio Test Session");

    const exported = await client.call<{
      apiMessages: Array<{ role: string; providerState?: { producer?: { instanceId: string } } }>;
      systemPrompts: { tool_agent: string };
    }>(SESSION_EXPORT_STATE, { sessionId: created.sessionId });
    assert.match(exported.systemPrompts.tool_agent, /Studio Engine/);
    assert.equal(
      exported.apiMessages.some(
        (m) => m.role === "assistant" && m.providerState?.producer?.instanceId === "studio",
      ),
      true,
    );

    await client.call(SERVER_INITIALIZE, { clientKind: "desktop" });
    const saveAttribution = (commit: boolean, pr: boolean) =>
      client.call("host.updateConfig", {
        workspaceRoot,
        request: {
          activeModel: { providerId: "studio", name: "studio-pro" },
          agents: { attribution: { commit: { enabled: commit }, pr: { enabled: pr } } },
        },
      });
    await saveAttribution(true, true);
    const attributionSession = await client.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      title: "Attribution check",
    });
    await client.call(SESSION_ATTACH, attributionSession);
    const checkAttribution = async () => {
      const finished = new Promise<{ kind: string; assistantText: string }>((resolve) => {
        const unsubscribe = client.onNotification((note) => {
          if (note.method !== SESSION_TURN_FINISHED) return;
          const params = note.params as {
            sessionId: string;
            result: { kind: string; assistantText: string };
          };
          if (params.sessionId !== attributionSession.sessionId) return;
          unsubscribe();
          resolve(params.result);
        });
      });
      await client.call(SESSION_SUBMIT_USER_TURN, {
        ...attributionSession,
        text: "Check attribution",
      });
      const result = await finished;
      assert.equal(result.kind, "completed");
      return JSON.parse(result.assistantText) as { commit: boolean; pr: boolean };
    };

    assert.deepEqual(await checkAttribution(), { commit: true, pr: true });
    await saveAttribution(false, true);
    assert.deepEqual(await checkAttribution(), { commit: false, pr: true });
    await saveAttribution(true, false);
    assert.deepEqual(await checkAttribution(), { commit: true, pr: false });
    await saveAttribution(false, false);
    assert.deepEqual(await checkAttribution(), { commit: false, pr: false });

    await client.call("host.setExtensionEnabled", {
      id: "built-in/studio-provider",
      enabled: false,
    });
    const disabledSession = await client.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      approvalLevel: "default",
    });
    await client.call(SESSION_ATTACH, { sessionId: disabledSession.sessionId });
    await assert.rejects(
      () =>
        client.call(SESSION_SUBMIT_USER_TURN, {
          sessionId: disabledSession.sessionId,
          text: "Should fail with named unavailable error",
        }),
      /Provider instance "studio" is unavailable \(extension-disabled\)/,
    );

    await client.call("host.setExtensionEnabled", {
      id: "built-in/studio-provider",
      enabled: true,
    });
    await client.call(PROVIDER_DISCONNECT, { instanceId: "studio" });
    await assert.rejects(
      () =>
        client.call("host.mcp", {
          workspaceRoot,
          action: "listMcpTools",
          params: { name: "studio-search" },
        }),
      /studio-search|not configured|unknown/i,
    );
  });

  it("confines host provider assets.read to managed roots and per-request handles", async () => {
    const dataDir = await tempDir();
    const outsideDir = await tempDir();

    const assets = createHostProviderAssetsAccessor(dataDir);
    const savedImage = await assets.save(new Uint8Array([1, 2, 3]), "image/png", "sample.png");
    assert.ok(savedImage.id.startsWith(path.join(dataDir, "generated-images")));
    const savedVideo = await assets.save(new Uint8Array([4, 5, 6]), "video/mp4", "clip.mp4");
    assert.ok(savedVideo.id.startsWith(path.join(dataDir, "generated-videos")));

    const readImg = await assets.read(savedImage);
    assert.deepEqual([...readImg.bytes], [1, 2, 3]);
    const readVideo = await assets.read(savedVideo);
    assert.deepEqual([...readVideo.bytes], [4, 5, 6]);

    const secretFile = path.join(outsideDir, "secret.txt");
    await writeFile(secretFile, "top-secret", "utf8");
    await assert.rejects(() => assets.read({ id: secretFile }), /outside allowed host asset/);
    await assert.rejects(() => assets.read({ id: "../config.json" }), /outside allowed host asset/);
    await assert.rejects(
      () => assets.resolveGeneratedAsset(secretFile, "image"),
      /outside allowed host asset/,
    );

    const escapeLink = path.join(dataDir, "generated-images", "escape.png");
    await symlink(secretFile, escapeLink);
    await assert.rejects(() => assets.read({ id: escapeLink }), /escapes allowed host asset/);

    const handle = assets.allowRequestAsset({ filePath: secretFile, mimeType: "text/plain" });
    await assert.rejects(
      () => assets.resolveGeneratedAsset(handle.id, "image"),
      /Invalid generated asset ID/,
    );
    const readViaHandle = await assets.read({ id: handle.id });
    assert.equal(Buffer.from(readViaHandle.bytes).toString("utf8"), "top-secret");
    handle.release();
    await assert.rejects(() => assets.read({ id: handle.id }), /invalid or expired/);
  });

  it("notifies onProvidersChanged on model mutations and handles emptyModelRef", async () => {
    const dataDir = await tempDir();
    const configPath = path.join(dataDir, "config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        schemaVersion: 1,
        providers: [
          {
            id: "alpha",
            extensionId: "built-in/custom",
            provider: "custom",
            config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
          },
        ],
        activeModel: { providerId: "", name: "" },
      }),
      "utf8",
    );

    const extensionRuntime = new DaemonExtensionRuntime({ spiritDataDir: dataDir });
    const providerRuntime = new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime,
      keyringStore: createMemoryKeyringStore(),
    });
    onTestFinished(async () => {
      await providerRuntime.dispose();
      await extensionRuntime.dispose();
    });
    // Auto-selection resolves the installed provider's available operations.
    await extensionRuntime.ensureSeeded();

    let changedCount = 0;
    const ctx = {
      providerRuntime,
      onProvidersChanged: async () => {
        changedCount += 1;
      },
    };

    await handleProviderRpc(
      PROVIDER_MANUAL_MODELS_ADD,
      {
        instanceId: "alpha",
        models: [{ name: "model-1" }],
        setActiveModel: true,
      },
      ctx,
    );
    assert.equal(changedCount, 1);
    const afterAdd = JSON.parse(await readFile(configPath, "utf8")) as {
      activeModel?: { providerId: string; name: string };
    };
    assert.deepEqual(afterAdd.activeModel, { providerId: "alpha", name: "model-1" });

    await handleProviderRpc(
      PROVIDER_MODELS_UPDATE_PREFERENCES,
      {
        instanceId: "alpha",
        modelName: "model-1",
        patch: { effort: "low" },
      },
      ctx,
    );
    assert.equal(changedCount, 2);

    await handleProviderRpc(
      PROVIDER_MANUAL_MODELS_REMOVE,
      {
        instanceId: "alpha",
        modelName: "model-1",
      },
      ctx,
    );
    assert.equal(changedCount, 3);
  });

  it("refreshes a fresh archive on daemon startup and again on a new app launch without blocking reads", async () => {
    const entry = {
      id: "launch",
      extensionId: "built-in/launch-provider",
      provider: "launch",
      config: {},
    };
    const config = { schemaVersion: 1 as const, providers: [entry] };
    const profile = (name: string) => ({ name, capabilities: ["languageModel"] });
    const { client, holdCatalog } = await startMinimalCatalogDaemon({
      name: "launch-provider",
      providerId: "launch",
      initialModels: [profile("first-launch")],
      beforeStart: async (runtime) => {
        await writeFile(path.join(runtime.spiritDataDir, "config.json"), JSON.stringify(config));
        const archive = await runtime.registry.refreshCatalog(config, entry.id, {
          throwOnError: true,
        });
        assert.ok(archive);
        await runtime.registry.archive.write({
          ...archive,
          models: [{ name: "cached", capabilities: ["languageModel"] }],
        });
      },
    });
    const list = async () => {
      const { instances } = await client.call<ProviderListInstancesResponse>(
        PROVIDER_LIST_INSTANCES,
        {},
      );
      const [instance] = instances;
      assert.ok(instance);
      assert.equal(instance.catalog?.refreshing, false);
      return instance.models.map((model) => model.name);
    };
    await expect.poll(list).toEqual(["first-launch"]);
    const waitForCatalogChange = watchCatalogChanges(client, entry.id);
    const pending = holdCatalog([profile("first-launch"), profile("new-model")]);
    const launch = { refreshCatalogsSinceUnixMs: Date.now() };
    try {
      await client.call(SERVER_INITIALIZE, launch);
      await expect.poll(pending.calls).toBe(1);
      assert.deepEqual(await list(), ["first-launch"]);
    } finally {
      pending.release();
    }
    await waitForCatalogChange();
    assert.deepEqual(await list(), ["first-launch", "new-model"]);
    assert.equal(pending.calls(), 1);
  });

  it("opens a draft with no archive before discovery completes and binds it on notification", async () => {
    const { client, workspaceRoot, holdCatalog } = await startMinimalCatalogDaemon({
      name: "draft-provider",
      providerId: "draft",
      initialModels: [],
    });
    const modelRef = { providerId: "draft", name: "draft-model" };
    await client.call(PROVIDER_CONNECT, {
      extensionId: "built-in/draft-provider",
      providerId: "draft",
      config: {},
      primeCatalog: false,
      setActiveModel: modelRef,
    });
    const waitForCatalogChange = watchCatalogChanges(client, "draft");
    const pending = holdCatalog([{ name: "draft-model", capabilities: ["languageModel"] }]);
    const created = await client.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      modelRef,
      deferCatalogRefresh: true,
    });
    try {
      await client.call(SESSION_ATTACH, { sessionId: created.sessionId });
      await expect.poll(pending.calls).toBe(1);
    } finally {
      pending.release();
    }
    await waitForCatalogChange();
    const result = await client.call<{ accepted: boolean }>(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "Use the newly discovered model",
    });
    assert.equal(result.accepted, true);
  });

  it("broadcasts catalog changes without persisting models and stores only explicit preferences", async () => {
    const { dataDir, client, setCatalog } = await startMinimalCatalogDaemon({
      name: "catalog-only-ext",
      providerId: "catalog-only",
      credentialSlots: [{ key: "apiKey", required: true }],
      initialModels: [
        {
          name: "cat-alpha",
          capabilities: ["languageModel"],
          effort: { values: ["low", "medium", "high"], default: "medium" },
        },
        { name: "cat-beta", capabilities: ["languageModel"] },
      ],
    });

    const waitForCatalogChange = watchCatalogChanges(client, "catalog-only");

    const connected = await client.call<{
      instance: { id: string };
      activeModel?: { providerId: string; name: string };
    }>(PROVIDER_CONNECT, {
      extensionId: "built-in/catalog-only-ext",
      providerId: "catalog-only",
      credentials: { apiKey: "cat-secret" },
      primeCatalog: true,
      setActiveModel: true,
    });
    assert.equal(connected.instance.id, "catalog-only");
    assert.deepEqual(connected.activeModel, { providerId: "catalog-only", name: "cat-alpha" });
    await waitForCatalogChange();

    await assert.rejects(
      () =>
        client.call(PROVIDER_MANUAL_MODELS_ADD, {
          instanceId: "catalog-only",
          models: [{ name: "custom-model" }],
        }),
      /does not support manual models/,
    );
    await assert.rejects(
      () =>
        client.call(PROVIDER_MANUAL_MODELS_REMOVE, {
          instanceId: "catalog-only",
          modelName: "cat-alpha",
        }),
      /provided by the provider catalog and cannot be removed/,
    );

    const configPath = path.join(dataDir, "config.json");
    const configBeforeRefresh = await readFile(configPath, "utf8");

    setCatalog([
      {
        name: "cat-alpha",
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high"], default: "medium" },
      },
      {
        name: "cat-gamma",
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high"], default: "medium" },
      },
    ]);

    const refreshed = await client.call<{
      instanceId: string;
      models: Array<{ name: string; inCatalog: boolean; isManual: boolean }>;
      catalog?: { state: string; refreshing: boolean };
    }>(PROVIDER_MODELS_REFRESH, { instanceId: "catalog-only" });

    assert.deepEqual(
      refreshed.models.map((m) => m.name),
      ["cat-alpha", "cat-gamma"],
    );
    assert.equal(
      refreshed.models.every((m) => m.inCatalog && !m.isManual),
      true,
    );
    assert.equal(refreshed.catalog?.state, "ready");
    assert.equal(
      await readFile(configPath, "utf8"),
      configBeforeRefresh,
      "catalog refresh with added/removed models must never mutate config.json",
    );

    await waitForCatalogChange();

    const firstPref = await client.call<{
      instance: Record<string, unknown>;
      modelName: string;
      preferences?: { effort?: string };
    }>(PROVIDER_MODELS_UPDATE_PREFERENCES, {
      instanceId: "catalog-only",
      modelName: "cat-gamma",
      patch: { effort: "high" },
    });
    assert.equal(firstPref.modelName, "cat-gamma");
    assert.deepEqual(firstPref.preferences, { effort: "high" });
    assert.equal("manualModels" in firstPref.instance, false);

    const listedAfterPref = await client.call<{
      models: Array<{
        name: string;
        inCatalog: boolean;
        isManual: boolean;
        preferences?: { effort?: string };
      }>;
    }>(PROVIDER_MODELS_LIST, { instanceId: "catalog-only" });
    const gammaEntry = listedAfterPref.models.find((m) => m.name === "cat-gamma");
    assert.ok(gammaEntry);
    assert.equal(gammaEntry.inCatalog, true);
    assert.equal(gammaEntry.isManual, false);
    assert.deepEqual(gammaEntry.preferences, { effort: "high" });

    const clearedPref = await client.call<{
      instance: Record<string, unknown>;
      modelName: string;
      preferences?: Record<string, unknown>;
    }>(PROVIDER_MODELS_UPDATE_PREFERENCES, {
      instanceId: "catalog-only",
      modelName: "cat-gamma",
      patch: { effort: null },
    });
    assert.equal(clearedPref.modelName, "cat-gamma");
    assert.equal("preferences" in clearedPref, false);
    assert.equal("modelPreferences" in clearedPref.instance, false);
    const finalConfig = JSON.parse(await readFile(configPath, "utf8")) as {
      providers: Array<Record<string, unknown>>;
    };
    assert.equal("modelPreferences" in (finalConfig.providers[0] ?? {}), false);
    assert.equal("manualModels" in (finalConfig.providers[0] ?? {}), false);
  });

  it("rebinds an existing unconfigured session automatically when its historical catalog model returns", async () => {
    const { client, workspaceRoot, setCatalog } = await startMinimalCatalogDaemon({
      name: "rebind-provider",
      providerId: "rebind",
      catalogTtl: "1h",
      initialModels: [{ name: "other-model", capabilities: ["languageModel"] }],
    });
    await client.call(SERVER_INITIALIZE, { clientKind: "cli", clientVersion: "0.0.0-test" });

    const waitForCatalogChange = watchCatalogChanges(client, "rebind");
    await client.call(PROVIDER_CONNECT, {
      extensionId: "built-in/rebind-provider",
      providerId: "rebind",
      instanceId: "rebind",
      config: {},
      setActiveModel: { providerId: "rebind", name: "returning-model" },
    });
    await waitForCatalogChange();

    const created = await client.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      title: "Catalog Rebinding",
      approvalLevel: "default",
    });
    await client.call(SESSION_ATTACH, { sessionId: created.sessionId });
    await assert.rejects(
      () =>
        client.call(SESSION_SUBMIT_USER_TURN, {
          sessionId: created.sessionId,
          text: "First attempt while absent",
        }),
      /returning-model/,
    );

    setCatalog([
      { name: "other-model", capabilities: ["languageModel"] },
      { name: "returning-model", capabilities: ["languageModel"] },
    ]);
    await client.call(PROVIDER_MODELS_REFRESH, { instanceId: "rebind", force: true });
    await waitForCatalogChange();

    const turnFinished = new Promise<{ kind: string; assistantText: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for turn finish")), 5_000);
      const off = client.onNotification((note) => {
        if (note.method === SESSION_TURN_FINISHED) {
          clearTimeout(timer);
          off();
          const params = note.params as {
            sessionId?: string;
            result?: { kind: string; assistantText: string };
          };
          if (params.sessionId === created.sessionId && params.result) {
            resolve(params.result);
          }
        }
      });
    });
    await client.call(SESSION_SUBMIT_USER_TURN, {
      sessionId: created.sessionId,
      text: "Second attempt after re-list",
    });
    const turnResult = await turnFinished;
    assert.equal(turnResult.kind, "completed");
    assert.equal(turnResult.assistantText, "ok:returning-model");
  });
});
