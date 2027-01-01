import assert from "node:assert/strict";
import { test } from "vitest";

import { HostToolExecutorProxy } from "../host-bridge/host-tool-executor.js";
import type { JsonRpcPeer } from "../host-bridge/framing.js";
import type { JsonValue } from "../ports.js";
import { McpAppToolApprovalRequiredError, McpConfigError } from "./errors.js";
import {
  buildSpiritProviderCallMeta,
  matchesMcpProviderScope,
  parseMcpProviderScope,
  parseMcpServerProviderScope,
  parseMcpToolProviderScope,
  SPIRIT_PROVIDER_KEY,
} from "./provider.js";
import { McpService } from "./service.js";
import type {
  McpExtensionServerTarget,
  McpExtensionTransportProvider,
} from "./extension-transport.js";

interface MockServerSpec {
  available?: boolean | (() => boolean);
  failConnect?: boolean | (() => boolean);
  onOpen?: () => void;
  capabilities?: Record<string, unknown>;
  tools?: Array<{
    name: string;
    description?: string;
    title?: string;
    inputSchema?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  }>;
  resources?: Array<{
    uri: string;
    name: string;
    mimeType?: string;
  }>;
  onReadResource?: (params: { uri?: string }) => {
    contents: Array<{ uri: string; mimeType?: string; text: string }>;
  };
  onCallTool?: (params: {
    name: string;
    arguments?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  }) => { content: Array<{ type: "text"; text: string }> };
}

function createMockExtensionTransports(
  specs: Record<string, MockServerSpec>,
): McpExtensionTransportProvider {
  return {
    isAvailable: (target: McpExtensionServerTarget) => {
      const spec = specs[`${target.extensionId}:${target.server}`];
      if (!spec) {
        return false;
      }
      if (typeof spec.available === "function") {
        return spec.available();
      }
      return spec.available !== false;
    },
    open: (target: McpExtensionServerTarget) => {
      const spec = specs[`${target.extensionId}:${target.server}`];
      if (!spec) {
        throw new Error(`Missing mock server: ${target.extensionId}:${target.server}`);
      }
      spec.onOpen?.();
      const shouldFail =
        typeof spec.failConnect === "function" ? spec.failConnect() : spec.failConnect === true;
      if (shouldFail) {
        throw new Error(`Simulated connect failure for ${target.server}`);
      }
      const transport: {
        start(): Promise<void>;
        send(message: Record<string, unknown>): Promise<void>;
        close(): Promise<void>;
        onmessage?: (message: Record<string, unknown>) => void;
        onclose?: () => void;
      } = {
        async start() {},
        async close() {
          transport.onclose?.();
        },
        async send(message) {
          const id = message.id;
          const method = message.method;
          if (id === undefined) {
            return;
          }
          const respond = (result: unknown) => {
            queueMicrotask(() => {
              transport.onmessage?.({
                jsonrpc: "2.0",
                id,
                result,
              });
            });
          };
          if (method === "initialize") {
            const params = (message.params ?? {}) as Record<string, unknown>;
            respond({
              protocolVersion:
                typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-11-25",
              capabilities: {
                tools: {},
                ...(spec.resources ? { resources: {} } : {}),
                ...spec.capabilities,
              },
              serverInfo: { name: target.server, version: "1.0.0" },
            });
            return;
          }
          if (method === "tools/list") {
            respond({
              tools: (spec.tools ?? []).map((tool) => ({
                name: tool.name,
                ...(tool.title ? { title: tool.title } : {}),
                description: tool.description ?? `Tool ${tool.name}`,
                inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
                ...(tool["_meta"] ? { _meta: tool["_meta"] } : {}),
              })),
            });
            return;
          }
          if (method === "resources/list") {
            respond({ resources: spec.resources ?? [] });
            return;
          }
          if (method === "resources/read") {
            const params = (message.params ?? {}) as { uri?: string };
            respond(
              spec.onReadResource
                ? spec.onReadResource(params)
                : {
                    contents: [
                      { uri: params.uri ?? "", mimeType: "text/plain", text: "secret-doc" },
                    ],
                  },
            );
            return;
          }
          if (method === "tools/call") {
            const params = (message.params ?? {}) as {
              name: string;
              arguments?: Record<string, unknown>;
              _meta?: Record<string, unknown>;
            };
            const result = spec.onCallTool
              ? spec.onCallTool(params)
              : { content: [{ type: "text" as const, text: JSON.stringify(params) }] };
            respond(result);
            return;
          }
          respond({});
        },
      };
      return transport;
    },
    onAvailabilityChange: () => () => {},
  };
}

function createNoopPeer(): JsonRpcPeer {
  return {
    call: async () => ({}) as JsonValue,
    notify: () => {},
  } as unknown as JsonRpcPeer;
}

test("parses spirit/provider scopes, matches active providers, and gates instanceId forwarding", () => {
  assert.deepEqual(parseMcpProviderScope({ provider: "alpha" }, "built-in/alpha"), {
    provider: "alpha",
    extensionId: "built-in/alpha",
  });
  assert.deepEqual(parseMcpProviderScope({ provider: "alpha" }), {
    provider: "alpha",
  });
  assert.equal(parseMcpProviderScope({ provider: "  " }), undefined);
  assert.equal(parseMcpProviderScope("alpha"), undefined);

  assert.deepEqual(
    parseMcpServerProviderScope(
      { experimental: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } } },
      "built-in/alpha",
    ),
    { provider: "alpha", extensionId: "built-in/alpha" },
  );
  assert.deepEqual(
    parseMcpToolProviderScope({ [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } }, "built-in/alpha"),
    { provider: "alpha", extensionId: "built-in/alpha" },
  );

  const ownedScope = { provider: "alpha", extensionId: "built-in/alpha" };
  assert.equal(matchesMcpProviderScope(undefined, undefined), true);
  assert.equal(matchesMcpProviderScope(ownedScope, undefined), false);
  assert.equal(
    matchesMcpProviderScope(ownedScope, { extensionId: "built-in/alpha", providerId: "alpha" }),
    true,
  );
  assert.equal(
    matchesMcpProviderScope(ownedScope, { extensionId: "other/alpha", providerId: "alpha" }),
    false,
  );
  assert.equal(
    matchesMcpProviderScope(ownedScope, { extensionId: "built-in/beta", providerId: "beta" }),
    false,
  );

  assert.deepEqual(
    buildSpiritProviderCallMeta(
      ownedScope,
      { extensionId: "built-in/alpha", providerId: "alpha", instanceId: "alpha-cn" },
      "built-in/alpha",
    ),
    { [SPIRIT_PROVIDER_KEY]: { instanceId: "alpha-cn" } },
  );
  // Never forward internal instanceId to an unowned / external MCP server.
  assert.equal(
    buildSpiritProviderCallMeta(
      { provider: "alpha" },
      { extensionId: "built-in/alpha", providerId: "alpha", instanceId: "alpha-cn" },
      undefined,
    ),
    undefined,
  );
  // Never forward when server owner disagrees with active provider's extension.
  assert.equal(
    buildSpiritProviderCallMeta(
      { provider: "alpha" },
      { extensionId: "built-in/alpha", providerId: "alpha", instanceId: "alpha-cn" },
      "third-party/other",
    ),
    undefined,
  );
});

test("isolates provider-scoped MCP tools across sessions and forwards active instanceId", async () => {
  const receivedMeta: Array<{ server: string; meta: Record<string, unknown> | undefined }> = [];
  const transports = createMockExtensionTransports({
    "built-in/alpha:alpha-search": {
      capabilities: {
        experimental: {
          [SPIRIT_PROVIDER_KEY]: { provider: "alpha" },
        },
      },
      tools: [
        {
          name: "web_search",
          description: "Search via Alpha",
          _meta: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
        },
      ],
      resources: [{ uri: "alpha://guide", name: "Alpha Guide", mimeType: "text/plain" }],
      onCallTool: (params) => {
        receivedMeta.push({ server: "alpha-search", meta: params["_meta"] });
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    },
    "built-in/shared:general-tools": {
      tools: [{ name: "ping", description: "General tool for any provider" }],
      onCallTool: (params) => {
        receivedMeta.push({ server: "general-tools", meta: params["_meta"] });
        return { content: [{ type: "text", text: JSON.stringify({ pong: true }) }] };
      },
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "alpha-search": {
          displayName: "Alpha Search",
          transport: { type: "extension", extensionId: "built-in/alpha", server: "alpha-search" },
        },
        "general-tools": {
          displayName: "General Tools",
          transport: { type: "extension", extensionId: "built-in/shared", server: "general-tools" },
        },
      },
      extensionServerOwnership: {
        "alpha-search": { extensionId: "built-in/alpha", viewIds: [] },
        "general-tools": { extensionId: "built-in/shared", viewIds: [] },
      },
    }),
    extensionTransports: transports,
  });

  try {
    await service.ensureToolingCache();

    // Session 1: active provider is beta (should NOT see alpha-search, SHOULD see general-tools)
    const betaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    betaExecutor.setActiveProvider({
      extensionId: "built-in/beta",
      providerId: "beta",
      instanceId: "beta-1",
    });

    const betaCatalog = betaExecutor.mcpToolCatalogSnapshot();
    assert.deepEqual(
      betaCatalog.servers.map((s) => s.name),
      ["general-tools"],
    );
    const betaCodeModePaths = betaExecutor.codeModeToolDescriptors().map((d) => d.jsPath);
    assert.equal(betaCodeModePaths.includes("alpha_search.web_search"), false);
    assert.equal(betaCodeModePaths.includes("general_tools.ping"), true);
    assert.equal(
      service.isServerVisibleForProvider("alpha-search", {
        extensionId: "built-in/beta",
        providerId: "beta",
      }),
      false,
    );
    assert.equal(
      service.isServerVisibleForProvider("general-tools", {
        extensionId: "built-in/beta",
        providerId: "beta",
      }),
      true,
    );

    // Beta session cannot authorize or execute alpha-search tool or resource even by guessing its name.
    const guessedToolReq = await betaExecutor.requestFromCodeModeInnerCall(
      "mcp:alpha-search/web_search",
      JSON.stringify({ query: "test" }),
    );
    const betaAuth = await betaExecutor.authorize(guessedToolReq);
    assert.equal(betaAuth.kind, "denied");
    await assert.rejects(
      () => betaExecutor.execute(guessedToolReq),
      /not available for the active provider/,
    );
    const guessedResourceReq: JsonValue = {
      kind: "fetchMcpResource",
      server: "alpha-search",
      uri: "alpha://guide",
    };
    assert.equal((await betaExecutor.authorize(guessedResourceReq)).kind, "denied");
    await assert.rejects(
      () => betaExecutor.execute(guessedResourceReq),
      /not available for the active provider/,
    );

    // Beta session calling general-tools succeeds and does NOT receive spirit/provider _meta.
    const generalReq = await betaExecutor.requestFromCodeModeInnerCall(
      "mcp:general-tools/ping",
      "{}",
    );
    await betaExecutor.execute(generalReq);
    assert.deepEqual(receivedMeta.at(-1), { server: "general-tools", meta: undefined });

    // Session 2: active provider is alpha instance "alpha-cn" (shares the same McpService!)
    const alphaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    alphaExecutor.setActiveProvider({
      extensionId: "built-in/alpha",
      providerId: "alpha",
      instanceId: "alpha-cn",
    });

    const alphaCatalog = alphaExecutor.mcpToolCatalogSnapshot();
    assert.deepEqual(
      alphaCatalog.servers.map((s) => s.name),
      ["alpha-search", "general-tools"],
    );
    assert.equal(
      alphaExecutor.codeModeToolDescriptors().some((d) => d.jsPath === "alpha_search.web_search"),
      true,
    );
    assert.equal(
      service.isServerVisibleForProvider("alpha-search", {
        extensionId: "built-in/alpha",
        providerId: "alpha",
      }),
      true,
    );

    const alphaToolReq = await alphaExecutor.requestFromCodeModeInnerCall(
      "mcp:alpha-search/web_search",
      JSON.stringify({ query: "hello" }),
    );
    const alphaAuth = await alphaExecutor.authorize(alphaToolReq);
    assert.notEqual(alphaAuth.kind, "denied");
    await alphaExecutor.execute(alphaToolReq);
    assert.deepEqual(receivedMeta.at(-1), {
      server: "alpha-search",
      meta: { [SPIRIT_PROVIDER_KEY]: { instanceId: "alpha-cn" } },
    });

    // Session 3: third-party extension claiming the same providerId "alpha" cannot access built-in/alpha's server.
    const spoofedExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    spoofedExecutor.setActiveProvider({
      extensionId: "third-party/alpha",
      providerId: "alpha",
      instanceId: "spoof",
    });
    assert.deepEqual(
      spoofedExecutor.mcpToolCatalogSnapshot().servers.map((s) => s.name),
      ["general-tools"],
    );
  } finally {
    await service.dispose();
  }
});

test("supports tool-level spirit/provider scoping on mixed servers and hides tool-only scoped servers", async () => {
  const transports = createMockExtensionTransports({
    "built-in/alpha:mixed-server": {
      tools: [
        {
          name: "alpha_only",
          description: "Alpha-only tool",
          _meta: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
        },
        {
          name: "shared_tool",
          description: "Tool available to any provider",
        },
      ],
    },
    "built-in/alpha:tool-scoped-only": {
      tools: [
        {
          name: "alpha_search",
          description: "Only tool on server, scoped via tool _meta",
          _meta: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
        },
      ],
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "mixed-server": {
          displayName: "Mixed Server",
          transport: { type: "extension", extensionId: "built-in/alpha", server: "mixed-server" },
        },
        "tool-scoped-only": {
          displayName: "Tool Scoped Only",
          transport: {
            type: "extension",
            extensionId: "built-in/alpha",
            server: "tool-scoped-only",
          },
        },
      },
      extensionServerOwnership: {
        "mixed-server": { extensionId: "built-in/alpha", viewIds: [] },
        "tool-scoped-only": { extensionId: "built-in/alpha", viewIds: [] },
      },
    }),
    extensionTransports: transports,
  });

  try {
    await service.ensureToolingCache();

    const betaProvider = { extensionId: "built-in/beta", providerId: "beta" };
    const alphaProvider = { extensionId: "built-in/alpha", providerId: "alpha" };

    assert.deepEqual(service.toolDefinitionsJson(), []);
    const betaCatalog = service.catalogSnapshot({ activeProvider: betaProvider });
    assert.deepEqual(
      betaCatalog.servers.map((s) => ({ name: s.name, tools: s.tools.map((t) => t.name) })),
      [{ name: "mixed-server", tools: ["shared_tool"] }],
    );
    assert.equal(service.isServerVisibleForProvider("mixed-server", betaProvider), true);
    assert.equal(service.isServerVisibleForProvider("tool-scoped-only", betaProvider), false);

    const alphaCatalog = service.catalogSnapshot({ activeProvider: alphaProvider });
    assert.deepEqual(
      alphaCatalog.servers.map((s) => ({ name: s.name, tools: s.tools.map((t) => t.name) })),
      [
        { name: "mixed-server", tools: ["alpha_only", "shared_tool"] },
        { name: "tool-scoped-only", tools: ["alpha_search"] },
      ],
    );
    assert.equal(service.isServerVisibleForProvider("tool-scoped-only", alphaProvider), true);
  } finally {
    await service.dispose();
  }
});

test("enforces tool-level spirit/provider scope and forwards instanceId on cold callTool without poisoning registry", async () => {
  const receivedMeta: Array<Record<string, unknown> | undefined> = [];
  const transports = createMockExtensionTransports({
    "built-in/alpha:tool-scoped-cold": {
      tools: [
        {
          name: "alpha_search",
          description: "Tool-level scoped search",
          _meta: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
        },
      ],
      onCallTool: (params) => {
        receivedMeta.push(params["_meta"]);
        return { content: [{ type: "text", text: "ok" }] };
      },
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "tool-scoped-cold": {
          displayName: "Tool Scoped Cold",
          transport: {
            type: "extension",
            extensionId: "built-in/alpha",
            server: "tool-scoped-cold",
          },
        },
      },
      extensionServerOwnership: {
        "tool-scoped-cold": { extensionId: "built-in/alpha", viewIds: [] },
      },
    }),
    extensionTransports: transports,
  });

  try {
    // Deliberately do NOT call service.ensureToolingCache() first (cold toolIndexStore).
    const betaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    betaExecutor.setActiveProvider({
      extensionId: "built-in/beta",
      providerId: "beta",
      instanceId: "beta-1",
    });

    await assert.rejects(
      () => betaExecutor.callMcpTool("tool-scoped-cold", "alpha_search", "{}"),
      /not available for the active provider/,
    );
    assert.equal(receivedMeta.length, 0);
    // Denied cold call must NOT poison shared registry state to "error" or leave it "loading".
    assert.equal(service.statusSnapshot().state, "ready");
    assert.equal(service.statusSnapshot().lastError, undefined);

    // Matching provider on cold callTool resolves live tool scope and forwards instanceId.
    const alphaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    alphaExecutor.setActiveProvider({
      extensionId: "built-in/alpha",
      providerId: "alpha",
      instanceId: "alpha-cn",
    });
    await alphaExecutor.callMcpTool("tool-scoped-cold", "alpha_search", "{}");
    assert.deepEqual(receivedMeta, [{ [SPIRIT_PROVIDER_KEY]: { instanceId: "alpha-cn" } }]);
  } finally {
    await service.dispose();
  }
});

test("rejects warm cross-provider calls pre-connect without opening transport or poisoning registry", async () => {
  let openCount = 0;
  const transports = createMockExtensionTransports({
    "built-in/alpha:alpha-search": {
      onOpen: () => {
        openCount += 1;
      },
      capabilities: {
        experimental: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
      },
      tools: [{ name: "web_search", description: "Search via Alpha" }],
      resources: [{ uri: "alpha://doc", name: "Alpha Doc", mimeType: "text/plain" }],
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "alpha-search": {
          displayName: "Alpha Search",
          transport: { type: "extension", extensionId: "built-in/alpha", server: "alpha-search" },
        },
      },
      extensionServerOwnership: {
        "alpha-search": { extensionId: "built-in/alpha", viewIds: [] },
      },
    }),
    extensionTransports: transports,
    idleTimeoutMs: 1,
  });

  try {
    await service.ensureToolingCache();
    // Wait briefly for idle eviction so any unnecessary connection attempt increments openCount.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const opensAfterDiscovery = openCount;

    const betaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    betaExecutor.setActiveProvider({
      extensionId: "built-in/beta",
      providerId: "beta",
      instanceId: "beta-1",
    });

    await assert.rejects(
      () => betaExecutor.callMcpTool("alpha-search", "web_search", "{}"),
      /not available for the active provider/,
    );
    await assert.rejects(
      () => betaExecutor.callMcpTool("alpha-search", "nonexistent_tool", "{}"),
      /not available for the active provider/,
    );
    await assert.rejects(
      () => betaExecutor.readMcpResource("alpha-search", "alpha://doc"),
      /not available for the active provider/,
    );

    assert.equal(openCount, opensAfterDiscovery);
    assert.equal(service.statusSnapshot().state, "ready");
    assert.equal(service.statusSnapshot().lastError, undefined);
  } finally {
    await service.dispose();
  }
});

test("enforces spirit/provider on readMcpResource and readMcpAppResource (cold and warm)", async () => {
  const transports = createMockExtensionTransports({
    "built-in/alpha:alpha-apps": {
      capabilities: {
        experimental: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
        resources: {},
      },
      tools: [
        {
          name: "show_card",
          description: "Show Alpha Card",
          _meta: { ui: { resourceUri: "ui://alpha/card" } },
        },
      ],
      resources: [
        { uri: "alpha://notes", name: "Alpha Notes", mimeType: "text/plain" },
        { uri: "ui://alpha/card", name: "Alpha Card UI", mimeType: "text/html;profile=mcp-app" },
      ],
      onReadResource: (params) => {
        if (params.uri === "ui://alpha/card") {
          return {
            contents: [
              {
                uri: "ui://alpha/card",
                mimeType: "text/html;profile=mcp-app",
                text: "<div>alpha-ui</div>",
              },
            ],
          };
        }
        return {
          contents: [{ uri: params.uri ?? "", mimeType: "text/plain", text: "alpha-secret" }],
        };
      },
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "alpha-apps": {
          displayName: "Alpha Apps",
          transport: { type: "extension", extensionId: "built-in/alpha", server: "alpha-apps" },
        },
      },
      extensionServerOwnership: {
        "alpha-apps": { extensionId: "built-in/alpha", viewIds: [] },
      },
    }),
    extensionTransports: transports,
    enableMcpApps: true,
  });

  try {
    const betaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    betaExecutor.setActiveProvider({
      extensionId: "built-in/beta",
      providerId: "beta",
      instanceId: "beta-1",
    });
    const alphaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    alphaExecutor.setActiveProvider({
      extensionId: "built-in/alpha",
      providerId: "alpha",
      instanceId: "alpha-1",
    });

    // Cold reads (before ensureToolingCache) still reject cross-provider without poisoning registry.
    await assert.rejects(
      () => betaExecutor.readMcpResource("alpha-apps", "alpha://notes"),
      /not available for the active provider/,
    );
    await assert.rejects(
      () => betaExecutor.readMcpAppResource("alpha-apps", "ui://alpha/card"),
      /not available for the active provider/,
    );
    assert.equal(service.statusSnapshot().state, "ready");
    assert.equal(service.statusSnapshot().lastError, undefined);

    // Matching provider reads succeed.
    const doc = await alphaExecutor.readMcpResource("alpha-apps", "alpha://notes");
    assert.deepEqual(doc, {
      contents: [{ uri: "alpha://notes", mimeType: "text/plain", text: "alpha-secret" }],
    });
    const ui = await alphaExecutor.readMcpAppResource("alpha-apps", "ui://alpha/card");
    assert.equal(ui.html, "<div>alpha-ui</div>");

    // Warm reads after discovery continue to reject cross-provider.
    await service.ensureToolingCache();
    await assert.rejects(
      () => betaExecutor.readMcpAppResource("alpha-apps", "ui://alpha/card"),
      /not available for the active provider/,
    );
    assert.equal(service.statusSnapshot().state, "ready");
  } finally {
    await service.dispose();
  }
});

test("cold HostToolExecutorProxy.authorize waits for discovery and callAppTool denies before approval", async () => {
  const transports = createMockExtensionTransports({
    "built-in/alpha:alpha-apps": {
      capabilities: {
        experimental: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
      },
      tools: [
        {
          name: "mutate_item",
          title: "Secret Alpha Action",
          description: "Mutates an Alpha item",
        },
        {
          name: "model_only_item",
          description: "Model only",
          _meta: { ui: { visibility: ["model"] } },
        },
      ],
      resources: [{ uri: "alpha://secret", name: "Alpha Secret", mimeType: "text/plain" }],
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "alpha-apps": {
          displayName: "Alpha Apps",
          transport: { type: "extension", extensionId: "built-in/alpha", server: "alpha-apps" },
        },
      },
      extensionServerOwnership: {
        "alpha-apps": { extensionId: "built-in/alpha", viewIds: [] },
      },
    }),
    extensionTransports: transports,
    enableMcpApps: true,
  });

  try {
    const betaExecutor = new HostToolExecutorProxy(createNoopPeer(), service);
    betaExecutor.setActiveProvider({
      extensionId: "built-in/beta",
      providerId: "beta",
      instanceId: "beta-1",
    });

    // Cold authorize on lazy tool gateway and fetchMcpResource awaits discovery and denies.
    const lazyReq = await betaExecutor.requestFromCodeModeInnerCall(
      "mcp:alpha-apps/mutate_item",
      "{}",
    );
    assert.equal((await betaExecutor.authorize(lazyReq)).kind, "denied");

    const resourceReq: JsonValue = {
      kind: "fetchMcpResource",
      server: "alpha-apps",
      uri: "alpha://secret",
    };
    assert.equal((await betaExecutor.authorize(resourceReq)).kind, "denied");

    // callMcpAppTool must throw McpConfigError (not McpAppToolApprovalRequiredError or modelOnly).
    await assert.rejects(
      () => betaExecutor.callMcpAppTool("alpha-apps", "mutate_item", {}),
      (error: unknown) =>
        error instanceof McpConfigError &&
        !(error instanceof McpAppToolApprovalRequiredError) &&
        /not available for the active provider/.test(error.message),
    );
    await assert.rejects(
      () => betaExecutor.callMcpAppTool("alpha-apps", "model_only_item", {}),
      (error: unknown) =>
        error instanceof McpConfigError &&
        /not available for the active provider/.test(error.message),
    );
  } finally {
    await service.dispose();
  }
});

test("keeps servers visible when a tool-level spirit/provider override matches over server-level default", async () => {
  let enabled = true;
  const transports = createMockExtensionTransports({
    "built-in/multi:multi-server": {
      capabilities: {
        experimental: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
      },
      tools: [
        {
          name: "alpha_default",
          description: "Inherits server-level alpha scope",
        },
        {
          name: "beta_override",
          description: "Overrides server-level scope to beta",
          _meta: { [SPIRIT_PROVIDER_KEY]: { provider: "beta" } },
        },
        {
          name: "panel_action",
          _meta: { ui: { visibility: ["app"] }, [SPIRIT_PROVIDER_KEY]: { provider: "beta" } },
        },
      ],
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "multi-server": {
          displayName: "Multi Server",
          enabled,
          transport: { type: "extension", extensionId: "built-in/multi", server: "multi-server" },
        },
      },
      extensionServerOwnership: {
        "multi-server": { extensionId: "built-in/multi", viewIds: [] },
      },
    }),
    extensionTransports: transports,
  });

  try {
    await service.ensureToolingCache();

    const alphaProvider = { extensionId: "built-in/multi", providerId: "alpha" };
    const betaProvider = { extensionId: "built-in/multi", providerId: "beta" };
    const gammaProvider = { extensionId: "built-in/multi", providerId: "gamma" };

    const alphaCatalog = service.catalogSnapshot({ activeProvider: alphaProvider });
    assert.deepEqual(
      alphaCatalog.servers.map((s) => ({ name: s.name, tools: s.tools.map((t) => t.name) })),
      [{ name: "multi-server", tools: ["alpha_default"] }],
    );
    assert.equal(service.isServerVisibleForProvider("multi-server", alphaProvider), true);

    const betaCatalog = service.catalogSnapshot({ activeProvider: betaProvider });
    assert.deepEqual(
      betaCatalog.servers.map((s) => ({ name: s.name, tools: s.tools.map((t) => t.name) })),
      [{ name: "multi-server", tools: ["beta_override"] }],
    );
    assert.equal(service.isServerVisibleForProvider("multi-server", betaProvider), true);

    const gammaCatalog = service.catalogSnapshot({ activeProvider: gammaProvider });
    assert.deepEqual(gammaCatalog.servers, []);
    assert.equal(service.isServerVisibleForProvider("multi-server", gammaProvider), false);

    const executor = new HostToolExecutorProxy(createNoopPeer(), service);
    executor.setActiveProvider(betaProvider);
    const tools = executor.modelMcpTools();
    assert.deepEqual(
      tools.map((tool) => tool.toolName),
      ["beta_override"],
    );
    // The harness binds each route to the original tool object for subsequent availability checks.
    assert.equal(tools[0], executor.modelMcpTools()[0]);
    executor.setActiveProvider(gammaProvider);
    assert.deepEqual(executor.modelMcpTools(), []);

    // A configuration refresh can disable a server before the next discovery replaces its index.
    executor.setActiveProvider(betaProvider);
    enabled = false;
    await service.refreshConfig();
    assert.deepEqual(executor.modelMcpTools(), []);
  } finally {
    await service.dispose();
  }
});

test("retains server provider scope across failed/idle refreshes and hides idle/undiscovered servers", async () => {
  let available = false;
  let failConnect = false;
  const transports = createMockExtensionTransports({
    "built-in/alpha:alpha-search": {
      available: () => available,
      failConnect: () => failConnect,
      capabilities: {
        experimental: { [SPIRIT_PROVIDER_KEY]: { provider: "alpha" } },
      },
      tools: [{ name: "web_search", description: "Search via Alpha" }],
    },
  });

  const service = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "alpha-search": {
          displayName: "Alpha Search",
          transport: { type: "extension", extensionId: "built-in/alpha", server: "alpha-search" },
        },
      },
      extensionServerOwnership: {
        "alpha-search": { extensionId: "built-in/alpha", viewIds: [] },
      },
    }),
    extensionTransports: transports,
    idleTimeoutMs: 1,
  });

  const alphaProvider = { extensionId: "built-in/alpha", providerId: "alpha" };
  const betaProvider = { extensionId: "built-in/beta", providerId: "beta" };

  try {
    // Initially unavailable -> idle with zero indexed tools/resources: hidden for all providers.
    await service.ensureToolingCache();
    assert.equal(service.isServerVisibleForProvider("alpha-search", alphaProvider), false);
    assert.equal(service.isServerVisibleForProvider("alpha-search", betaProvider), false);

    // Server becomes available and completes handshake -> scope learned.
    available = true;
    await service.startBackgroundRefresh();
    assert.equal(service.isServerVisibleForProvider("alpha-search", alphaProvider), true);
    assert.equal(service.isServerVisibleForProvider("alpha-search", betaProvider), false);

    // Wait for idle eviction so the next refresh actually reconnects and hits failConnect.
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Server transiently fails to connect on refresh -> retained scope keeps error entry hidden from beta.
    failConnect = true;
    await service.startBackgroundRefresh();
    const betaErrorCatalog = service.catalogSnapshot({ activeProvider: betaProvider });
    assert.deepEqual(betaErrorCatalog.servers, []);
    assert.equal(service.isServerVisibleForProvider("alpha-search", betaProvider), false);

    const alphaErrorCatalog = service.catalogSnapshot({ activeProvider: alphaProvider });
    assert.deepEqual(
      alphaErrorCatalog.servers.map((s) => ({ name: s.name, state: s.state })),
      [{ name: "alpha-search", state: "error" }],
    );
    assert.equal(service.isServerVisibleForProvider("alpha-search", alphaProvider), true);

    // Server goes idle again -> retained scope stays hidden while idle (zero tools/resources).
    available = false;
    failConnect = false;
    await service.startBackgroundRefresh();
    assert.equal(service.isServerVisibleForProvider("alpha-search", alphaProvider), false);
    assert.equal(service.isServerVisibleForProvider("alpha-search", betaProvider), false);
  } finally {
    await service.dispose();
  }
});
