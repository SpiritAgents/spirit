import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import type { KeyringStore } from "@spiritagent/config/credentials";

import { readCurrentToken } from "../src/auth-token.js";
import { ServerRpcClient } from "../src/client.js";
import { startDaemon, type RunningDaemon } from "../src/daemon.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import {
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_CANCEL,
  PROVIDER_AUTH_POLL,
  PROVIDER_CODE_COMPLETION_ABORT,
  PROVIDER_CODE_COMPLETION_REQUEST,
  PROVIDER_CONNECT,
  PROVIDER_DISCONNECT,
  PROVIDER_LIST_CATALOG,
  PROVIDER_LIST_INSTANCES,
  PROVIDER_MEDIA_GENERATE_IMAGE,
  PROVIDER_MODELS_ADD,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
  PROVIDER_MODELS_REMOVE,
  PROVIDER_MODELS_UPDATE,
  PROVIDER_WORKTREE_GENERATE_NAMES,
  SERVER_INITIALIZE,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_EXPORT_STATE,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
} from "../src/protocol/index.js";
import {
  createHostProviderAssetsAccessor,
  DaemonProviderRuntime,
} from "../src/provider-runtime.js";
import { handleProviderRpc } from "../src/provider-rpc.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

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
                capabilities: ["chat", "jsonSchema", "imageGeneration", "catalog"],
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
globalThis[${JSON.stringify(activationMarkerKey)}] = (globalThis[${JSON.stringify(activationMarkerKey)}] || 0) + 1;

export function activate() {
  return {
    providers: {
      studio: {
        async *authorize(ctx) {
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
                const replyText = !hasDisplayName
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
                    providerState: {
                      producer: { instanceId: ctx.instanceId, model: req.model.name },
                      data: { turnTag: "ok" },
                    },
                  },
                };
              },
            },
            jsonSchema: {
              async generate(req) {
                if (req.schemaName === "worktree_names") {
                  return {
                    value: {
                      worktreeName: "spirit-add-widget",
                      branchName: "spirit/add-widget",
                    },
                  };
                }
                if (req.schemaName === "session_title") {
                  return { value: { title: "Studio Test Session" } };
                }
                if (req.schemaName === "code_completion") {
                  return {
                    value: {
                      operations: [
                        {
                          kind: "insert",
                          startLine: 1,
                          startColumn: 1,
                          endLine: 1,
                          endColumn: 1,
                          text: "const answer = 42;",
                        },
                      ],
                    },
                  };
                }
                return { value: {} };
              },
            },
            imageGeneration: {
              async generate(req) {
                const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
                const saved = await ctx.assets.save(bytes, "image/png", "generated.png");
                return {
                  images: [{ asset: saved, revisedPrompt: "Revised: " + req.prompt }],
                };
              },
            },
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
            globalThis.__spiritLastMcpAccessor = providerInstances;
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

describe("daemon provider.* RPC suite", () => {
  it("supports zero-activation catalog, connect, auth, models, MCP gating, replaceConfig protection, media/completion/worktree, and live turns", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "sp-rpc-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "sp-ws-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "sp-ext-"));
    const emptyBuiltInRoot = await mkdtemp(path.join(tmpdir(), "sp-bi-"));
    cleanups.push(
      () => rm(dataDir, { recursive: true, force: true }),
      () => rm(workspaceRoot, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
      () => rm(emptyBuiltInRoot, { recursive: true, force: true }),
    );

    const activationKey = `__spiritProviderRpcActivated_${Date.now()}`;
    (globalThis as Record<string, unknown>)[activationKey] = 0;

    await mkdir(path.join(emptyBuiltInRoot, ".spirit"), { recursive: true });
    await writeFile(
      path.join(emptyBuiltInRoot, ".spirit", "marketplace.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "built-in",
        displayName: "Built-in",
        extensions: [],
      }),
      "utf8",
    );

    const fakeExtDir = path.join(extSrcDir, "studio-provider");
    await writeFakeProviderExtension(fakeExtDir, activationKey);

    const extensionRuntime = new DaemonExtensionRuntime({
      spiritDataDir: dataDir,
      builtInRegistryRoot: emptyBuiltInRoot,
    });
    await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const keyringStore = createMemoryKeyringStore();
    const providerRuntime = new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime,
      keyringStore,
    });

    const daemon: RunningDaemon = await startDaemon({
      dataDir,
      version: "0.0.0-test",
      idleExitGraceMs: null,
      extensionRuntime,
      providerRuntime,
      log: () => {},
    });
    cleanups.push(() => daemon.close());

    const token = await readCurrentToken(dataDir);
    assert.ok(token);
    const client = new ServerRpcClient({
      url: daemon.url,
      token,
    });
    await client.connect();
    cleanups.push(() => client.close());

    // 1. listCatalog + listInstances must perform ZERO extension JS activation.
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
      (globalThis as Record<string, unknown>)[activationKey],
      0,
      "listCatalog and listInstances must not activate extension JS",
    );

    // 2. Before connecting, requiresProviderInstance MCP server is gated OFF.
    await assert.rejects(
      () =>
        client.call("host.mcp", {
          workspaceRoot,
          action: "listMcpTools",
          params: { name: "studio-search" },
        }),
      /studio-search|not configured|unknown/i,
    );

    // 3. provider.auth.begin rejects loopback-only OAuth when loopbackAvailable is false.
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

    // 4. provider.auth.begin + poll (device-code -> completed) saves secret without leaking plaintext.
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

    // Cancel the uncommitted auth session so its reserved "studio" ID is released for step 6.
    await client.call(PROVIDER_AUTH_CANCEL, { sessionId: authBegin.sessionId });

    // 4b. provider.auth.begin forwards trimmed neutral code on failed steps and omits blank codes.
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
    assert.equal("code" in (failedBlankCodeAuth.step ?? {}), false);

    // 5. Concurrent provider.auth.begin reserves distinct IDs; provider.auth.cancel aborts and releases them.
    const [hangBeginA, hangBeginB] = await Promise.all([
      client.call<{ sessionId: string; instanceId: string }>(PROVIDER_AUTH_BEGIN, {
        extensionId: "built-in/studio-provider",
        providerId: "studio",
        config: { flow: "hang" },
        loopbackAvailable: false,
      }),
      client.call<{ sessionId: string; instanceId: string }>(PROVIDER_AUTH_BEGIN, {
        extensionId: "built-in/studio-provider",
        providerId: "studio",
        config: { flow: "hang" },
        loopbackAvailable: false,
      }),
    ]);
    assert.notEqual(hangBeginA.instanceId, hangBeginB.instanceId);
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

    // 6. provider.connect persists instance + tests connection + brings requiresProviderInstance MCP online!
    const connected = await client.call<{
      instance: { id: string; extensionId: string; provider: string };
      activeModel?: { providerId: string; name: string };
    }>(PROVIDER_CONNECT, {
      extensionId: "built-in/studio-provider",
      providerId: "studio",
      credentials: { apiKey: "test-studio-token" },
      models: [{ name: "studio-pro" }, { name: "studio-canvas" }],
      setActiveModel: true,
    });
    assert.equal(connected.instance.id, "studio");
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
    const mcpAccessor = (globalThis as Record<string, unknown>)["__spiritLastMcpAccessor"] as
      | {
          listInstances: (providerId?: string) => Promise<Array<{ instanceId: string }>>;
          getCredential: (instanceId: string, slot: string) => Promise<string | undefined>;
        }
      | undefined;
    assert.ok(mcpAccessor, "MCP server must receive scoped providerInstances accessor");
    assert.equal(await mcpAccessor.getCredential("studio", "apiKey"), "test-studio-token");

    // 7. provider.models.refresh populates model archive WITHOUT mutating config.json!
    const configPath = path.join(dataDir, "config.json");
    const configBeforeRefresh = await readFile(configPath, "utf8");
    const refreshed = await client.call<{ instanceId: string; models: Array<{ name: string }> }>(
      PROVIDER_MODELS_REFRESH,
      { instanceId: "studio" },
    );
    assert.equal(refreshed.instanceId, "studio");
    assert.equal(refreshed.models.length, 2);
    const configAfterRefresh = await readFile(configPath, "utf8");
    assert.equal(
      configAfterRefresh,
      configBeforeRefresh,
      "provider.models.refresh must never mutate config.json",
    );

    const modelsListed = await client.call<{
      models: Array<{ name: string; profileSource: string }>;
      catalogModels: Array<{ name: string }>;
    }>(PROVIDER_MODELS_LIST, { instanceId: "studio" });
    assert.equal(modelsListed.catalogModels.length, 2);
    assert.equal(
      modelsListed.models.find((m) => m.name === "studio-pro")?.profileSource,
      "catalog",
    );

    // 8. provider.models.add / update / remove
    const added = await client.call<{ added: string[] }>(PROVIDER_MODELS_ADD, {
      instanceId: "studio",
      models: [{ name: "studio-mini" }],
    });
    assert.deepEqual(added.added, ["studio-mini"]);

    const updatedModel = await client.call<{ model: { name: string; effort?: string } }>(
      PROVIDER_MODELS_UPDATE,
      {
        instanceId: "studio",
        modelName: "studio-mini",
        patch: { effort: "low" },
      },
    );
    assert.equal(updatedModel.model.effort, "low");

    const removedModel = await client.call<{ removed: boolean }>(PROVIDER_MODELS_REMOVE, {
      instanceId: "studio",
      modelName: "studio-mini",
    });
    assert.equal(removedModel.removed, true);

    // 9. host.replaceConfig must NEVER overwrite providers[]!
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

    // 10. provider.media.generateImage persists under <dataDir>/generated-images/ and rejects arbitrary paths
    const imageRes = await client.call<{
      images: Array<{ asset: { id: string; mimeType?: string }; revisedPrompt?: string }>;
    }>(PROVIDER_MEDIA_GENERATE_IMAGE, {
      instanceId: "studio",
      model: "studio-canvas",
      prompt: "draw a geometric prism",
    });
    assert.equal(imageRes.images.length, 1);
    const savedImagePath = imageRes.images[0]!.asset.id;
    assert.ok(
      savedImagePath.startsWith(path.join(dataDir, "generated-images")),
      `expected generated image under generated-images/, got ${savedImagePath}`,
    );
    assert.equal(existsSync(savedImagePath), true);

    const outsideSecret = path.join(workspaceRoot, "secret.txt");
    await writeFile(outsideSecret, "do-not-leak", "utf8");
    await assert.rejects(
      () =>
        client.call(PROVIDER_MEDIA_GENERATE_IMAGE, {
          instanceId: "studio",
          model: "studio-canvas",
          prompt: "attempt exfil",
          referenceImages: [{ id: outsideSecret }],
        }),
      /outside allowed host asset directories/,
    );

    // 11. provider.codeCompletion.request & provider.worktree.generateNames
    const completionRes = await client.call<{ operations: Array<{ kind: string; text?: string }> }>(
      PROVIDER_CODE_COMPLETION_REQUEST,
      {
        workspaceRoot,
        relativePath: "src/index.ts",
        languageId: "typescript",
        documentText: "const x = 1;\n",
        cursorLine: 1,
        cursorColumn: 1,
      },
    );
    assert.equal(completionRes.operations.length, 1);
    assert.equal(completionRes.operations[0]?.text, "const answer = 42;");

    const worktreeRes = await client.call<{ worktreeName: string; branchName: string }>(
      PROVIDER_WORKTREE_GENERATE_NAMES,
      {
        task: "Add widget panel",
        baseBranch: "main",
        repoRoot: workspaceRoot,
      },
    );
    assert.deepEqual(worktreeRes, {
      worktreeName: "spirit-add-widget",
      branchName: "spirit/add-widget",
    });

    // 12. Live session turn via ProviderContractLlmTransport + neutral exportState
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

    const created = await client.call<{ sessionId: string }>(SESSION_CREATE, {
      workspaceRoot,
      approvalLevel: "default",
    });
    await client.call(SESSION_ATTACH, { sessionId: created.sessionId });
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

    // 13. Saved attribution settings reach a new Desktop session and its subsequent turns.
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

    // 14. Disabling the provider extension surfaces named ProviderInstanceUnavailableError (NOT "No active model configured").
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

    // 15. Re-enable extension, then disconnect provider and verify requiresProviderInstance MCP goes offline!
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

  it("confines host provider assets.read to managed roots and per-request handles (#10.2, #10.3)", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "spirit-assets-test-"));
    const outsideDir = await mkdtemp(path.join(tmpdir(), "spirit-assets-outside-"));
    cleanups.push(async () => {
      await rm(dataDir, { recursive: true, force: true });
      await rm(outsideDir, { recursive: true, force: true });
    });

    const assets = createHostProviderAssetsAccessor(dataDir);
    const savedImage = await assets.save(new Uint8Array([1, 2, 3]), "image/png", "sample.png");
    assert.ok(savedImage.id.startsWith(path.join(dataDir, "generated-images")));
    const savedVideo = await assets.save(new Uint8Array([4, 5, 6]), "video/mp4", "clip.mp4");
    assert.ok(savedVideo.id.startsWith(path.join(dataDir, "generated-videos")));

    // Managed refs and saved managed paths read cleanly
    const readImg = await assets.read(savedImage);
    assert.deepEqual([...readImg.bytes], [1, 2, 3]);
    const readViaManagedRef = await assets.read({
      id: `spirit://generated/video/${path.basename(savedVideo.id)}`,
    });
    assert.deepEqual([...readViaManagedRef.bytes], [4, 5, 6]);

    // Arbitrary absolute paths, parent traversal, and symlink escapes are rejected
    const secretFile = path.join(outsideDir, "secret.txt");
    await writeFile(secretFile, "top-secret", "utf8");
    await assert.rejects(() => assets.read({ id: secretFile }), /outside allowed host asset/);
    await assert.rejects(() => assets.read({ id: "../config.json" }), /outside allowed host asset/);
    await assert.rejects(
      () => assets.validateRpcAssetRef(secretFile),
      /outside allowed host asset/,
    );

    const escapeLink = path.join(dataDir, "generated-images", "escape.png");
    await symlink(secretFile, escapeLink);
    await assert.rejects(() => assets.read({ id: escapeLink }), /escapes allowed host asset/);

    // Explicit per-request opaque handle works until released, and cannot be forged via RPC
    const handle = assets.allowRequestAsset({ filePath: secretFile, mimeType: "text/plain" });
    await assert.rejects(
      () => assets.validateRpcAssetRef(handle.id),
      /cannot be supplied directly via RPC/,
    );
    const readViaHandle = await assets.read({ id: handle.id });
    assert.equal(Buffer.from(readViaHandle.bytes).toString("utf8"), "top-secret");
    handle.release();
    await assert.rejects(() => assets.read({ id: handle.id }), /invalid or expired/);
  });

  it("notifies onProvidersChanged on model mutations and handles emptyModelRef + completion abort (#10.7, #10.9)", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "spirit-provider-rpc-unit-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-provider-rpc-ws-"));
    cleanups.push(async () => {
      await rm(dataDir, { recursive: true, force: true });
      await rm(workspaceRoot, { recursive: true, force: true });
    });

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
            models: [],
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
    cleanups.push(() => providerRuntime.dispose());

    let changedCount = 0;
    const ctx = {
      providerRuntime,
      onProvidersChanged: async () => {
        changedCount += 1;
      },
    };

    // #10.9: setActiveModel: true must treat emptyModelRef as unset and call onProvidersChanged
    await handleProviderRpc(
      PROVIDER_MODELS_ADD,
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
      PROVIDER_MODELS_UPDATE,
      {
        instanceId: "alpha",
        modelName: "model-1",
        patch: { effort: "low" },
      },
      ctx,
    );
    assert.equal(changedCount, 2);

    await handleProviderRpc(
      PROVIDER_MODELS_REMOVE,
      {
        instanceId: "alpha",
        modelName: "model-1",
      },
      ctx,
    );
    assert.equal(changedCount, 3);

    // #10.7: provider.codeCompletion.abort aborts an in-flight generateJsonSchema signal
    await handleProviderRpc(
      PROVIDER_MODELS_ADD,
      {
        instanceId: "alpha",
        models: [{ name: "model-1" }],
        setActiveModel: true,
      },
      ctx,
    );
    let capturedSignal: AbortSignal | undefined;
    let capturedPromptText = "";
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    providerRuntime.registry.generateJsonSchema = (async (_cfg, req) => {
      capturedSignal = req.signal;
      const firstUser = req.messages[0];
      if (firstUser && firstUser.role === "user") {
        capturedPromptText = firstUser.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("\n");
      }
      startedResolve();
      await new Promise<void>((_resolve, reject) => {
        req.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
      return { value: { operations: [] } };
    }) as typeof providerRuntime.registry.generateJsonSchema;

    const reqPromise = handleProviderRpc(
      PROVIDER_CODE_COMPLETION_REQUEST,
      {
        workspaceRoot,
        relativePath: "src/app.ts",
        languageId: "typescript",
        documentText: "const a = 1;\n",
        cursorLine: 1,
        cursorColumn: 1,
        recentEditsText: "--- src/app.ts\n-old\n+new",
        recentEditsTruncated: true,
        requestId: "req-abort-1",
      },
      ctx,
    );
    await started;
    assert.match(capturedPromptText, /\+new/);
    assert.match(capturedPromptText, /truncated: true/);
    assert.equal(capturedSignal?.aborted, false);

    const abortRes = await handleProviderRpc(
      PROVIDER_CODE_COMPLETION_ABORT,
      { requestId: "req-abort-1" },
      ctx,
    );
    assert.deepEqual(abortRes, { aborted: true });
    assert.equal(capturedSignal?.aborted, true);
    assert.deepEqual(await reqPromise, { operations: [] });
  });

  it("merges field-level provider.models.update patches across concurrent writes, clears single fields, and preserves manual profile", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "spirit-provider-patch-"));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));

    const manualProfile = {
      displayName: "Custom Pro",
      contextLength: 256_000,
      applyPatch: true,
    };

    const configPath = path.join(dataDir, "config.json");
    await writeFile(
      configPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          providers: [
            {
              id: "alpha",
              extensionId: "test/alpha",
              provider: "alpha",
              enabled: true,
              config: {},
              models: [
                {
                  name: "model-1",
                  thinkingEnabled: true,
                  mode: "deep",
                  profile: manualProfile,
                },
              ],
            },
          ],
          activeModel: { providerId: "alpha", name: "model-1" },
        },
        null,
        2,
      ),
    );

    const extensionRuntime = new DaemonExtensionRuntime({ spiritDataDir: dataDir });
    const providerRuntime = new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime,
      keyringStore: createMemoryKeyringStore(),
    });
    cleanups.push(() => providerRuntime.dispose());

    const ctx = {
      providerRuntime,
      onProvidersChanged: async () => {},
    };

    // Order 1: serviceTier then effort (two independent patches from the same initial state)
    await handleProviderRpc(
      PROVIDER_MODELS_UPDATE,
      { instanceId: "alpha", modelName: "model-1", patch: { serviceTier: "priority" } },
      ctx,
    );
    const afterOrder1 = (await handleProviderRpc(
      PROVIDER_MODELS_UPDATE,
      { instanceId: "alpha", modelName: "model-1", patch: { effort: "high" } },
      ctx,
    )) as { model: Record<string, unknown> };
    assert.deepEqual(afterOrder1.model, {
      name: "model-1",
      effort: "high",
      thinkingEnabled: true,
      serviceTier: "priority",
      mode: "deep",
      profile: manualProfile,
    });

    // Clear both, then apply in reverse order (effort then serviceTier)
    await handleProviderRpc(
      PROVIDER_MODELS_UPDATE,
      {
        instanceId: "alpha",
        modelName: "model-1",
        patch: { serviceTier: null, effort: null },
      },
      ctx,
    );
    await handleProviderRpc(
      PROVIDER_MODELS_UPDATE,
      { instanceId: "alpha", modelName: "model-1", patch: { effort: "medium" } },
      ctx,
    );
    const afterOrder2 = (await handleProviderRpc(
      PROVIDER_MODELS_UPDATE,
      { instanceId: "alpha", modelName: "model-1", patch: { serviceTier: "flex" } },
      ctx,
    )) as { model: Record<string, unknown> };
    assert.deepEqual(afterOrder2.model, {
      name: "model-1",
      effort: "medium",
      thinkingEnabled: true,
      serviceTier: "flex",
      mode: "deep",
      profile: manualProfile,
    });

    // Concurrent interleaved writes under config write lock preserve both fields
    await Promise.all([
      handleProviderRpc(
        PROVIDER_MODELS_UPDATE,
        { instanceId: "alpha", modelName: "model-1", patch: { effort: "xhigh" } },
        ctx,
      ),
      handleProviderRpc(
        PROVIDER_MODELS_UPDATE,
        { instanceId: "alpha", modelName: "model-1", patch: { serviceTier: "priority" } },
        ctx,
      ),
    ]);
    const persistedAfterConcurrent = JSON.parse(await readFile(configPath, "utf8")) as {
      providers: Array<{ models: Array<Record<string, unknown>> }>;
    };
    assert.deepEqual(persistedAfterConcurrent.providers[0]?.models[0], {
      name: "model-1",
      effort: "xhigh",
      thinkingEnabled: true,
      serviceTier: "priority",
      mode: "deep",
      profile: manualProfile,
    });

    // Clearing a single field removes only that field and keeps everything else including manual profile
    const afterSingleClear = (await handleProviderRpc(
      PROVIDER_MODELS_UPDATE,
      { instanceId: "alpha", modelName: "model-1", patch: { serviceTier: null } },
      ctx,
    )) as { model: Record<string, unknown> };
    assert.deepEqual(afterSingleClear.model, {
      name: "model-1",
      effort: "xhigh",
      thinkingEnabled: true,
      mode: "deep",
      profile: manualProfile,
    });
    assert.equal("serviceTier" in afterSingleClear.model, false);

    // Invalid patch keys (including legacy name field) are rejected without corrupting config
    await assert.rejects(
      () =>
        handleProviderRpc(
          PROVIDER_MODELS_UPDATE,
          { instanceId: "alpha", modelName: "model-1", patch: { name: "other" } },
          ctx,
        ),
      /unknown key/,
    );
    await assert.rejects(
      () =>
        handleProviderRpc(
          PROVIDER_MODELS_UPDATE,
          { instanceId: "alpha", modelName: "model-1", patch: "not-an-object" },
          ctx,
        ),
      /missing patch/,
    );
  });
});
