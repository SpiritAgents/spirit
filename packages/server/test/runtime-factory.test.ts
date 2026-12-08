import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  deriveSessionPromptCacheKey,
  McpService,
  SPIRIT_PROVIDER_KEY,
} from "@spiritagent/agent-core";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";

import { ExtensionMcpHub } from "../src/extension-mcp-hub.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { createExtensionMcpExtraConfigs } from "../src/mcp-registry.js";
import { DaemonProviderRuntime } from "../src/provider-runtime.js";
import { createServerRuntime } from "../src/runtime-factory.js";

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

test("server export uses the provider contribution display name and derives session prompt cache key", async () => {
  const root = mkdtempSync(join(tmpdir(), "rf-"));
  const spiritDataDir = join(root, "data");
  const workspaceRoot = join(root, "ws");
  mkdirSync(spiritDataDir, { recursive: true });
  mkdirSync(workspaceRoot, { recursive: true });
  const { emptyBuiltInRoot, extDir } = installFakeProviderExtension(root);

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
          credentials: { apiKey: { value: "test-key" } },
          models: [{ name: "studio-chat-1" }],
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
  await extensionRuntime.manager.installPreparedDirectory({ preparedDirectoryPath: extDir });
  const providerRuntime = new DaemonProviderRuntime({
    spiritDataDir,
    extensionRuntime,
  });

  let result: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
  try {
    const sessionId = randomUUID();
    result = await createServerRuntime({
      workspaceRoot,
      spiritDataDir,
      sessionId,
      hostKind: "desktop",
      approvalLevel: "default",
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });
    assert.equal(result.transportConfig.promptCacheKey, deriveSessionPromptCacheKey(sessionId));
    const exported = (await result.exportState()) as {
      systemPrompts: Record<string, unknown>;
    };
    const prompt = exported.systemPrompts.tool_agent;
    assert.ok(typeof prompt === "string");
    assert.match(prompt, /The user's model is studio-chat-1 from Studio Engine\./);
  } finally {
    setKeyringStoreForTests(undefined);
    await result?.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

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

test("server runtime isolates spirit/provider MCP servers and extension prompts per active provider", async () => {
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
          models: [{ name: "studio-chat-1" }],
        },
        {
          id: "alpha-primary",
          extensionId: "built-in/alpha-provider",
          provider: "alpha",
          config: {},
          credentials: { apiKey: { value: "alpha-key-1" } },
          models: [{ name: "alpha-chat-1" }],
        },
        {
          id: "alpha-secondary",
          extensionId: "built-in/alpha-provider",
          provider: "alpha",
          config: {},
          credentials: { apiKey: { value: "alpha-key-2" } },
          models: [{ name: "alpha-chat-1" }],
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
  const extensionMcpHub = new ExtensionMcpHub();
  extensionMcpHub.setLocalTargets(
    [{ extensionId: "built-in/alpha-provider", server: "alpha-search" }],
    async (target) =>
      (await extensionRuntime.manager.createMcpServer({
        extensionId: target.extensionId,
        server: target.server,
        host: {},
      })) as never,
  );
  const sharedMcpService = new McpService(workspaceRoot, false, {
    extraConfigs: createExtensionMcpExtraConfigs({
      manager: extensionRuntime.manager,
      stateStore: extensionRuntime.stateStore,
      providerRuntime,
    }),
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
    const studioExport = (await studioRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    assert.equal(studioExport.systemPrompts.mcpCatalog?.includes("alpha-search") ?? false, false);
    assert.equal(
      studioExport.systemPrompts.extensions?.includes("built-in/alpha-provider") ?? false,
      false,
    );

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
    const alphaExport = (await alphaRuntime.exportState()) as {
      systemPrompts: Record<string, string | undefined>;
    };
    assert.match(alphaExport.systemPrompts.mcpCatalog ?? "", /alpha-search/);
    assert.match(alphaExport.systemPrompts.extensions ?? "", /built-in\/alpha-provider/);

    const toolRequest = await alphaRuntime.toolExecutor.requestFromCodeModeInnerCall(
      "mcp:alpha-search/web_search",
      JSON.stringify({ query: "latest" }),
    );
    const output = await alphaRuntime.toolExecutor.execute(toolRequest);
    assert.match(output.summaryText, /alpha-secondary/);
  } finally {
    setKeyringStoreForTests(undefined);
    await studioRuntime?.dispose();
    await alphaRuntime?.dispose();
    await sharedMcpService.dispose();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("server runtime recomputes extension prompts dynamically after refreshExtensions background discovery settles", async () => {
  const root = mkdtempSync(join(tmpdir(), "rf-d-"));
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
          models: [{ name: "studio-chat-1" }],
        },
        {
          id: "alpha-primary",
          extensionId: "built-in/alpha-provider",
          provider: "alpha",
          config: {},
          credentials: { apiKey: { value: "alpha-key-1" } },
          models: [{ name: "alpha-chat-1" }],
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
      modelRef: { providerId: "alpha-primary", name: "alpha-chat-1" },
      mcpService: sharedMcpService,
      extensionRuntime,
      providerRuntime,
      onEvent: () => {},
    });

    // Enable the extension MCP contribution and trigger refreshExtensions() while background
    // discovery is still suspended on discoveryGate.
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

    // Let background discovery finish; without another refreshExtensions() call, matching
    // providers pick up the extension while unrelated providers stay isolated.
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
          models: [{ name: "studio-chat-1" }],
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
