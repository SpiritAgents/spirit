import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

import {
  createLlmMessageContentFromText,
  McpService,
  SPIRIT_PROVIDER_KEY,
} from "@spiritagent/agent-core";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";
import { SessionBackgroundTaskStore } from "@spiritagent/sessions/store/background-task-store";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { ExtensionMcpHub } from "../src/extension-mcp-hub.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { createExtensionMcpExtraConfigs } from "../src/mcp-registry.js";
import { DaemonProviderRuntime } from "../src/provider-runtime.js";
import { createServerRuntime } from "../src/runtime-factory.js";
import { SessionManager } from "../src/session-manager.js";
import { sessionFixture } from "./session-fixture.js";

test("recovers a pending delivery after its task message was already saved in history", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(null);
  const sessionId = randomUUID();
  const store = openSessionStore(dataDir);
  store.createSession({ id: sessionId, workspaceRoot });
  store.updateSession(sessionId, { initialized: true });
  const tasks = new SessionBackgroundTaskStore({
    spiritDataDir: dataDir,
    ownerSessionId: sessionId,
    owner: { id: "0000000000000000", pid: process.pid },
  });
  const task = await tasks.create({
    ownerSessionId: sessionId,
    runtimeId: "main",
    toolCallId: "check",
    kind: "execute",
    input: "check",
    argumentsJson: "{}",
  });
  const terminalEventId = task.id + ":completed";
  await tasks.save({ ...task, background: true, status: "completed", terminalEventId });
  await tasks.close();
  const saved = `Completed\ntask_event_id: ${terminalEventId}\n`;
  store.saveArchive(sessionId, {
    messages: [],
    assistantAux: [],
    llmHistory: [{ role: "user", content: createLlmMessageContentFromText(saved) }],
  });

  const notifications: string[] = [];
  const result = await createServerRuntime({
    spiritDataDir: dataDir,
    workspaceRoot,
    sessionId,
    hostKind: "desktop",
    approvalLevel: "default",
    onEvent: (event) => {
      if (event.kind === "background-task-notification") notifications.push(event.content);
    },
  });
  try {
    assert.deepEqual(notifications, [saved]);
    assert.equal(result.runtime.history().length, 1);
    assert.equal(store.getBackgroundTask(sessionId, task.id)?.notificationDelivered, true);
    await result.restoreTaskNotifications();
    assert.deepEqual(notifications, [saved]);
  } finally {
    await result.dispose();
  }
});

function installFakeProviderExtension(root: string): {
  emptyBuiltInRoot: string;
  extDir: string;
} {
  const emptyBuiltInRoot = join(root, "built-in");
  mkdirSync(join(emptyBuiltInRoot, ".spirit"), { recursive: true });
  writeFileSync(
    join(emptyBuiltInRoot, ".spirit", "marketplace.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "built-in",
      displayName: "Built-in",
      extensions: [],
    }),
  );
  const extDir = join(root, "ext-src", "studio-provider");
  mkdirSync(join(extDir, ".spirit"), { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({ name: "studio-provider", version: "1.0.0", main: "index.mjs" }),
  );
  writeFileSync(join(extDir, "icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`);
  writeFileSync(
    join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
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
            description: "Synthetic provider for runtime-factory tests.",
            keyword: "provider",
          },
          provider: {
            displayName: "Studio Engine",
            keyLabel: "API Key",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "studio",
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
    }),
  );
  writeFileSync(
    join(extDir, "index.mjs"),
    `export default {
      createProvider() {
        return {
          chat: {
            async *streamTurn() {
              yield { type: "text-delta", text: "ok" };
              yield { type: "finish", finishReason: "stop" };
            },
          },
        };
      },
    };\n`,
  );
  return { emptyBuiltInRoot, extDir };
}

function installScopedSearchProviderExtension(root: string): string {
  const extDir = join(root, "ext-src", "alpha-provider");
  mkdirSync(join(extDir, ".spirit"), { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({ name: "alpha-provider", version: "1.0.0", main: "index.mjs" }),
  );
  writeFileSync(join(extDir, "icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`);
  writeFileSync(
    join(extDir, "mcp.json"),
    JSON.stringify({
      servers: {
        "alpha-search": {
          displayName: "Alpha Search",
          transport: { type: "extension" },
        },
      },
    }),
  );
  writeFileSync(
    join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: "alpha-provider",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: "Alpha Provider Extension",
            description: "Synthetic provider with spirit/provider MCP.",
            keyword: "provider",
          },
          provider: {
            displayName: "Alpha Engine",
            keyLabel: "API Key",
          },
          mcp: {
            searchDisplayName: "Alpha Search",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider", "mcp"],
        contributes: {
          providers: [
            {
              id: "alpha",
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
          mcp: [
            {
              name: "alpha-search",
              displayName: { message: "mcp.searchDisplayName" },
              transport: "extension",
              requiresProviderInstance: "alpha",
            },
          ],
        },
      },
    }),
  );
  writeFileSync(
    join(extDir, "index.mjs"),
    `export function activate() {
      return {
        providers: {
          alpha: {
            chat: {
              async *streamTurn() {
                yield { type: "text-delta", text: "ok" };
                yield { type: "finish", finishReason: "stop" };
              },
            },
          },
        },
        mcpServers: {
          "alpha-search": () => ({
            async connect(transport) {
              transport.onmessage = (message) => {
                if (message.id === undefined) return;
                const respond = (result) =>
                  transport.send({ jsonrpc: "2.0", id: message.id, result });
                if (message.method === "initialize") {
                  void respond({
                    protocolVersion: message.params?.protocolVersion ?? "2025-11-25",
                    capabilities: {
                      tools: {},
                      experimental: {
                        "${SPIRIT_PROVIDER_KEY}": { provider: "alpha" },
                      },
                    },
                    serverInfo: { name: "alpha-search", version: "1.0.0" },
                  });
                  return;
                }
                if (message.method === "tools/list") {
                  void respond({
                    tools: [
                      {
                        name: "web_search",
                        description: "Alpha search",
                        inputSchema: {
                          type: "object",
                          properties: { query: { type: "string" } },
                          required: ["query"],
                        },
                        _meta: { "${SPIRIT_PROVIDER_KEY}": { provider: "alpha" } },
                      },
                    ],
                  });
                  return;
                }
                if (message.method === "tools/call") {
                  const instanceId = message.params?._meta?.["${SPIRIT_PROVIDER_KEY}"]?.instanceId ?? null;
                  void respond({
                    content: [{ type: "text", text: JSON.stringify({ instanceId }) }],
                  });
                  return;
                }
                void respond({});
              };
            },
            async close() {},
          }),
        },
      };
    }\n`,
  );
  return extDir;
}

test("MCP discovery scopes extension prompts and calls to the active provider instance", async () => {
  const root = mkdtempSync(join(tmpdir(), "rf-p-"));
  const spiritDataDir = join(root, "data");
  const workspaceRoot = join(root, "ws");
  mkdirSync(spiritDataDir, { recursive: true });
  mkdirSync(workspaceRoot, { recursive: true });
  const { emptyBuiltInRoot, extDir: studioDir } = installFakeProviderExtension(root);
  const alphaDir = installScopedSearchProviderExtension(root);

  writeFileSync(
    join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "studio",
          extensionId: "built-in/studio-provider",
          provider: "studio",
          config: {},
          credentials: { apiKey: { value: "studio-key" } },
          manualModels: [{ name: "studio-chat-1" }],
        },
        {
          id: "alpha-primary",
          extensionId: "built-in/alpha-provider",
          provider: "alpha",
          config: {},
          credentials: { apiKey: { value: "alpha-key-1" } },
          manualModels: [{ name: "alpha-chat-1" }],
        },
        {
          id: "alpha-secondary",
          extensionId: "built-in/alpha-provider",
          provider: "alpha",
          config: {},
          credentials: { apiKey: { value: "alpha-key-2" } },
          manualModels: [{ name: "alpha-chat-1" }],
        },
      ],
      activeModel: { providerId: "studio", name: "studio-chat-1" },
    }),
  );
  setKeyringStoreForTests({
    getPassword: () => undefined,
    setPassword: () => {},
    deletePassword: () => {},
  });

  const extensionRuntime = new DaemonExtensionRuntime({
    spiritDataDir,
    builtInRegistryRoot: emptyBuiltInRoot,
  });
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: studioDir });
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: alphaDir });
  const providerRuntime = new DaemonProviderRuntime({
    spiritDataDir,
    extensionRuntime,
  });

  let exposeExtensionMcp = false;
  let releaseDiscovery!: () => void;
  const discoveryGate = new Promise<void>((resolve) => {
    releaseDiscovery = resolve;
  });
  const baseExtraConfigs = createExtensionMcpExtraConfigs({
    manager: extensionRuntime.manager,
    stateStore: extensionRuntime.stateStore,
    providerRuntime,
  });
  const extensionMcpHub = new ExtensionMcpHub();
  extensionMcpHub.setLocalTargets(
    [{ extensionId: "built-in/alpha-provider", server: "alpha-search" }],
    async (target) => {
      await discoveryGate;
      return (await extensionRuntime.manager.createMcpServer({
        extensionId: target.extensionId,
        server: target.server,
        host: {},
      })) as never;
    },
  );
  const sharedMcpService = new McpService(workspaceRoot, false, {
    extraConfigs: async () => (exposeExtensionMcp ? await baseExtraConfigs() : { servers: {} }),
    extensionTransports: extensionMcpHub,
  });

  let studioRuntime: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  let alphaRuntime: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  try {
    studioRuntime = await createServerRuntime({
      workspaceRoot,
      spiritDataDir,
      sessionId: randomUUID(),
      hostKind: "desktop",
      approvalLevel: "default",
      modelRef: { providerId: "studio", name: "studio-chat-1" },
      mcpService: sharedMcpService,
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });
    alphaRuntime = await createServerRuntime({
      workspaceRoot,
      spiritDataDir,
      sessionId: randomUUID(),
      hostKind: "desktop",
      approvalLevel: "default",
      modelRef: { providerId: "alpha-secondary", name: "alpha-chat-1" },
      mcpService: sharedMcpService,
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });

    exposeExtensionMcp = true;
    await studioRuntime.refreshExtensions();
    await alphaRuntime.refreshExtensions();

    const studioWhileLoading = (await studioRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    const alphaWhileLoading = (await alphaRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    assert.equal(
      studioWhileLoading.systemPrompts.extensions?.includes("built-in/alpha-provider") ?? false,
      false,
    );
    assert.equal(
      alphaWhileLoading.systemPrompts.extensions?.includes("built-in/alpha-provider") ?? false,
      false,
    );

    // Discovery must update prompts without another refreshExtensions() call.
    releaseDiscovery();
    await sharedMcpService.ensureToolingCache();

    const studioAfterDiscovery = (await studioRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    const alphaAfterDiscovery = (await alphaRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    assert.equal(
      studioAfterDiscovery.systemPrompts.mcpCatalog?.includes("alpha-search") ?? false,
      false,
    );
    assert.equal(
      studioAfterDiscovery.systemPrompts.extensions?.includes("built-in/alpha-provider") ?? false,
      false,
    );
    assert.match(alphaAfterDiscovery.systemPrompts.mcpCatalog ?? "", /alpha-search/);
    assert.match(alphaAfterDiscovery.systemPrompts.extensions ?? "", /built-in\/alpha-provider/);

    const toolRequest = await alphaRuntime.toolExecutor.requestFromCodeModeInnerCall(
      "mcp:alpha-search/web_search",
      JSON.stringify({ query: "latest" }),
    );
    const output = await alphaRuntime.toolExecutor.execute(toolRequest);
    assert.match(output.summaryText, /alpha-secondary/);
  } finally {
    releaseDiscovery();
    setKeyringStoreForTests(undefined);
    await studioRuntime?.dispose();
    await alphaRuntime?.dispose();
    await sharedMcpService.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("user mcp.json server sharing a provider extension MCP name does not inject unrelated extension prompt", async () => {
  const root = mkdtempSync(join(tmpdir(), "rf-s-"));
  const spiritDataDir = join(root, "data");
  const workspaceRoot = join(root, "ws");
  mkdirSync(spiritDataDir, { recursive: true });
  mkdirSync(workspaceRoot, { recursive: true });
  const { emptyBuiltInRoot, extDir: studioDir } = installFakeProviderExtension(root);
  const alphaDir = installScopedSearchProviderExtension(root);

  const userServerScript = join(root, "user-alpha-search.mjs");
  writeFileSync(
    userServerScript,
    `import { createInterface } from "node:readline";
    const rl = createInterface({ input: process.stdin });
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion ?? "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "user-alpha-search", version: "1.0.0" },
          },
        });
        return;
      }
      if (msg.method === "tools/list") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [
              {
                name: "custom_lookup",
                description: "User-configured server sharing the alpha-search name",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          },
        });
        return;
      }
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    });\n`,
  );

  // Only studio is configured; alpha-provider is installed but has no configured provider instance.
  writeFileSync(
    join(spiritDataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "studio",
          extensionId: "built-in/studio-provider",
          provider: "studio",
          config: {},
          credentials: { apiKey: { value: "studio-key" } },
          manualModels: [{ name: "studio-chat-1" }],
        },
      ],
      activeModel: { providerId: "studio", name: "studio-chat-1" },
    }),
  );
  setKeyringStoreForTests({
    getPassword: () => undefined,
    setPassword: () => {},
    deletePassword: () => {},
  });

  const extensionRuntime = new DaemonExtensionRuntime({
    spiritDataDir,
    builtInRegistryRoot: emptyBuiltInRoot,
  });
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: studioDir });
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: alphaDir });
  const providerRuntime = new DaemonProviderRuntime({
    spiritDataDir,
    extensionRuntime,
  });

  const sharedMcpService = new McpService(workspaceRoot, false, {
    configSource: {
      scopeKey: spiritDataDir,
      read: () => ({
        user: {
          servers: {
            "alpha-search": {
              transport: {
                type: "stdio",
                command: process.execPath,
                args: [userServerScript],
              },
            },
          },
        },
        workspace: { servers: {} },
      }),
    },
    extraConfigs: createExtensionMcpExtraConfigs({
      manager: extensionRuntime.manager,
      stateStore: extensionRuntime.stateStore,
      providerRuntime,
    }),
  });

  let studioRuntime: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  try {
    studioRuntime = await createServerRuntime({
      workspaceRoot,
      spiritDataDir,
      sessionId: randomUUID(),
      hostKind: "desktop",
      approvalLevel: "default",
      modelRef: { providerId: "studio", name: "studio-chat-1" },
      mcpService: sharedMcpService,
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });

    assert.equal(sharedMcpService.lookupExtensionServerOwnership("alpha-search"), undefined);
    const studioExport = (await studioRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    assert.match(studioExport.systemPrompts.mcpCatalog ?? "", /alpha-search/);
    assert.equal(
      studioExport.systemPrompts.extensions?.includes("built-in/alpha-provider") ?? false,
      false,
    );
  } finally {
    setKeyringStoreForTests(undefined);
    await studioRuntime?.dispose();
    await sharedMcpService.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("createServerRuntime applies per-session effort override to resolveKnobs and chat turns", async () => {
  const root = mkdtempSync(join(tmpdir(), "sp-eff-"));
  const workspaceRoot = join(root, "workspace");
  const spiritDataDir = join(root, "data");
  const captureFilePath = join(root, "captured-knobs.jsonl");
  let extensionRuntime: DaemonExtensionRuntime | undefined;
  let providerRuntime: DaemonProviderRuntime | undefined;
  let lowRuntime: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  let defaultRuntime: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  let inheritedRuntime: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  let sessionManager: SessionManager | undefined;
  try {
    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(spiritDataDir, { recursive: true });

    const { emptyBuiltInRoot, extDir } = installFakeProviderExtension(root);
    const extManifestPath = join(extDir, ".spirit", "extension.json");
    const extManifest = JSON.parse(readFileSync(extManifestPath, "utf8")) as {
      manifest: { contributes: { providers: Array<{ capabilities: string[] }> } };
    };
    extManifest.manifest.contributes.providers[0]!.capabilities = ["chat"];
    writeFileSync(extManifestPath, JSON.stringify(extManifest));
    writeFileSync(
      join(extDir, "index.mjs"),
      `import { appendFileSync } from "node:fs";
export function activate() {
  return {
    providers: {
      studio: {
        async createInstance() {
          return {
            chat: {
              async *streamTurn(request) {
                appendFileSync(
                  ${JSON.stringify(captureFilePath)},
                  JSON.stringify({ purpose: request.purpose, knobs: request.knobs }) + "\\n",
                );
                const text = request.purpose === "worktree-naming"
                  ? JSON.stringify({ worktreeName: "spirit-wt-effort", branchName: "spirit/wt-effort" })
                  : "ok";
                yield { type: "text-delta", delta: text };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text }],
                    },
                    finishReason: "stop",
                    usage: { inputTokens: 1, outputTokens: 1 },
                  },
                };
              },
            },
          };
        },
      },
    },
  };
}
`,
    );

    writeFileSync(
      join(spiritDataDir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        providers: [
          {
            id: "studio",
            extensionId: "built-in/studio-provider",
            provider: "studio",
            config: {},
            credentials: { apiKey: { value: "studio-key" } },
            manualModels: [
              {
                name: "studio-chat-1",
                profile: {
                  capabilities: ["languageModel"],
                  effort: { values: ["low", "medium", "high"], default: "medium" },
                  thinking: {
                    switchable: true,
                    defaultState: "off",
                    blockedEfforts: ["high"],
                  },
                },
              },
            ],
            modelPreferences: {
              "studio-chat-1": {
                effort: "high",
                thinkingEnabled: false,
              },
            },
          },
        ],
        activeModel: { providerId: "studio", name: "studio-chat-1" },
      }),
    );

    setKeyringStoreForTests({
      getPassword: () => undefined,
      setPassword: () => {},
      deletePassword: () => {},
    });

    extensionRuntime = new DaemonExtensionRuntime({
      spiritDataDir,
      builtInRegistryRoot: emptyBuiltInRoot,
    });
    await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
    providerRuntime = new DaemonProviderRuntime({
      spiritDataDir,
      extensionRuntime,
    });

    const drainTurn = async (
      runtime: Awaited<ReturnType<typeof createServerRuntime>>,
      purpose: "agent" | "utility",
    ): Promise<void> => {
      for await (const chunk of runtime.transportConfig.chat.streamTurn({
        purpose,
        model: { name: "studio-chat-1", profile: runtime.transportConfig.profile },
        knobs: runtime.transportConfig.resolveKnobs(),
        system: [],
        messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        tools: [],
        signal: new AbortController().signal,
      })) {
        void chunk;
      }
    };

    const options = {
      workspaceRoot,
      spiritDataDir,
      hostKind: "desktop",
      approvalLevel: "default",
      modelRef: { providerId: "studio", name: "studio-chat-1" },
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    } as const;
    lowRuntime = await createServerRuntime({ ...options, sessionId: randomUUID(), effort: "low" });
    await drainTurn(lowRuntime, "agent");
    await drainTurn(lowRuntime, "utility");
    defaultRuntime = await createServerRuntime({
      ...options,
      sessionId: randomUUID(),
      effort: "default",
    });
    await drainTurn(defaultRuntime, "agent");
    inheritedRuntime = await createServerRuntime({ ...options, sessionId: randomUUID() });
    await drainTurn(inheritedRuntime, "agent");

    // SessionManager preserves per-session effort across worktree workspace reconfiguration
    // and clears it on explicit replaceConfig.
    execFileSync("git", ["init", "-q"], { cwd: workspaceRoot });
    execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: workspaceRoot });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: workspaceRoot });
    writeFileSync(join(workspaceRoot, "README.md"), "hello\n");
    execFileSync("git", ["add", "README.md"], { cwd: workspaceRoot });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: workspaceRoot });

    let turnDone: (() => void) | undefined;
    sessionManager = new SessionManager(spiritDataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastTurnFinished: () => {
        turnDone?.();
      },
      broadcastSnapshot: () => {},
      broadcastTrustRequest: () => {},
      broadcastFileChange: () => {},
      extensionRuntime,
      providerRuntime,
    });
    const managed = await sessionManager.createSession({
      workspaceRoot,
      hostKind: "desktop",
      modelRef: { providerId: "studio", name: "studio-chat-1" },
      effort: "low",
      title: "Worktree effort",
    });
    await sessionManager.setSessionWorktree(managed.sessionId, { task: "worktree-effort" });
    await new Promise<void>((resolve) => {
      turnDone = resolve;
      void sessionManager!.submitUserTurn(managed.sessionId, { text: "after worktree" });
    });
    const beforeReplace = openSessionStore(spiritDataDir).getSession(managed.sessionId);
    assert.equal(beforeReplace?.workLocation, "worktree");
    assert.ok(beforeReplace?.worktreePath);
    assert.ok(beforeReplace?.worktreeBranch);

    await sessionManager.replaceConfig(managed.sessionId);
    await new Promise<void>((resolve) => {
      turnDone = resolve;
      void sessionManager!.submitUserTurn(managed.sessionId, { text: "after replaceConfig" });
    });

    const afterReplace = openSessionStore(spiritDataDir).getSession(managed.sessionId);
    assert.equal(afterReplace?.workLocation, "worktree");
    assert.equal(afterReplace?.worktreePath, beforeReplace?.worktreePath);
    assert.equal(afterReplace?.worktreeBranch, beforeReplace?.worktreeBranch);
    assert.equal(afterReplace?.title, beforeReplace?.title);

    const captured = readFileSync(captureFilePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { purpose: string; knobs: Record<string, unknown> });

    assert.deepEqual(captured, [
      { purpose: "agent", knobs: { effort: "low", thinking: false } },
      { purpose: "utility", knobs: { thinking: false } },
      { purpose: "agent", knobs: { thinking: false } },
      { purpose: "agent", knobs: { effort: "high", thinking: true } },
      { purpose: "worktree-naming", knobs: { effort: "low", thinking: false } },
      { purpose: "agent", knobs: { effort: "low", thinking: false } },
      { purpose: "agent", knobs: { effort: "high", thinking: true } },
    ]);
  } finally {
    setKeyringStoreForTests(undefined);
    await sessionManager?.shutdown();
    await lowRuntime?.dispose();
    await defaultRuntime?.dispose();
    await inheritedRuntime?.dispose();
    await providerRuntime?.dispose();
    await extensionRuntime?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("reconfigure preserves modelRef and disposes fresh resources when replaceHostOptions fails, and disposes previous owned resources on swap", async () => {
  const root = mkdtempSync(join(tmpdir(), "rc-"));
  const spiritDataDir = join(root, "d");
  const wsA = join(root, "ws-a");
  const wsB = join(root, "ws-b");
  mkdirSync(spiritDataDir, { recursive: true });
  mkdirSync(wsA, { recursive: true });
  mkdirSync(wsB, { recursive: true });

  const extensionRuntime = new DaemonExtensionRuntime({ spiritDataDir });
  const providerRuntime = new DaemonProviderRuntime({ spiritDataDir, extensionRuntime });
  const initialModelRef = { providerId: "prov-a", name: "model-a" };
  let bound = await createServerRuntime({
    workspaceRoot: wsA,
    spiritDataDir,
    sessionId: randomUUID(),
    hostKind: "desktop",
    approvalLevel: "default",
    modelRef: initialModelRef,
    extensionRuntime,
    providerRuntime,
    onEvent: () => {},
  });

  try {
    const originalReplace = bound.runtime.replaceHostOptions.bind(bound.runtime);
    bound.runtime.replaceHostOptions = () => {
      throw new Error("synthetic busy failure");
    };
    await assert.rejects(
      () =>
        bound.reconfigure({
          workspaceRoot: wsB,
          spiritDataDir,
          sessionId: bound.sessionId,
          hostKind: "desktop",
          approvalLevel: "default",
          modelRef: { providerId: "prov-b", name: "model-b" },
          extensionRuntime,
          providerRuntime,
          onEvent: () => {},
        }),
      /synthetic busy failure/u,
    );
    await bound.persist();
    assert.deepEqual(
      openSessionStore(spiritDataDir).getSession(bound.sessionId)?.modelRef,
      initialModelRef,
    );

    bound.runtime.replaceHostOptions = originalReplace;
    const disposePrevious = vi.spyOn(bound.mcpService, "dispose");
    const nextModelRef = { providerId: "prov-b", name: "model-b" };
    bound = await bound.reconfigure({
      workspaceRoot: wsB,
      spiritDataDir,
      sessionId: bound.sessionId,
      hostKind: "desktop",
      approvalLevel: "default",
      modelRef: nextModelRef,
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });
    assert.equal(disposePrevious.mock.calls.length, 1);

    await bound.persist();
    assert.deepEqual(
      openSessionStore(spiritDataDir).getSession(bound.sessionId)?.modelRef,
      nextModelRef,
    );

    let replaceCalled = 0;
    const savedReplace = bound.runtime.replaceHostOptions.bind(bound.runtime);
    bound.runtime.replaceHostOptions = (...args) => {
      replaceCalled += 1;
      return savedReplace(...args);
    };
    await assert.rejects(
      () =>
        bound.reconfigure(
          {
            workspaceRoot: wsA,
            spiritDataDir,
            sessionId: bound.sessionId,
            hostKind: "desktop",
            approvalLevel: "default",
            modelRef: initialModelRef,
            extensionRuntime,
            providerRuntime,
            onEvent: () => {},
          },
          {
            beforeReplace: () => {
              throw new Error("aborted before install");
            },
          },
        ),
      /aborted before install/u,
    );
    assert.equal(replaceCalled, 0);
    await bound.persist();
    assert.deepEqual(
      openSessionStore(spiritDataDir).getSession(bound.sessionId)?.modelRef,
      nextModelRef,
    );
  } finally {
    await bound.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
