import assert from "node:assert/strict";
import { test } from "vitest";

import { buildCodeModeToolDescriptors } from "../code-mode.js";
import { buildMcpCatalogSystemMessage } from "../tool-agent.js";
import {
  aggregateListedResourcesForServer,
  buildMcpToolCatalogSnapshot,
} from "./catalog-snapshot.js";
import { normalizeMcpConfigFile } from "./config.js";
import { McpServerStatusStore } from "./status-store.js";
import type { ResolvedMcpServerConfig } from "./types.js";

test("eager MCP tools reserve their Code Mode paths without appearing in lazy discovery", () => {
  const transport = { type: "stdio", command: "docs" } as const;
  const config = { servers: { docs_app: { transport }, "docs-app": { transport } } };
  const resolved = normalizeMcpConfigFile(config);
  const status = new McpServerStatusStore();
  status.replaceConfig(config);
  const eager = {
    server: "docs_app",
    displayName: "Docs",
    toolName: "find-page",
    description: "Find pages",
    inputSchema: { type: "object" },
    eager: true,
  };
  const tools = [
    { ...eager, server: "docs-app", eager: false },
    eager,
    { ...eager, toolName: "find_page", eager: false },
  ];
  const snapshot = buildMcpToolCatalogSnapshot(tools, [], status, resolved);
  const catalog = buildMcpCatalogSystemMessage(snapshot);
  assert.ok(catalog);
  const descriptors = buildCodeModeToolDescriptors({
    nonLazyFunctionDefinitions: [],
    mcpToolIndex: tools,
  });
  assert.deepEqual(
    Array.from(catalog.matchAll(/<tool path="([^"]+)">/g), (match) => match[1]),
    descriptors.filter((tool) => tool.lazy).map((tool) => tool.jsPath),
  );
  const eagerOnly = buildMcpToolCatalogSnapshot([eager], [], status, resolved);
  assert.equal(buildMcpCatalogSystemMessage(eagerOnly), undefined);

  status.setServerState("docs-app", "error", { lastError: "Disconnected" });
  const withResources = buildMcpToolCatalogSnapshot(
    [eager],
    [{ server: "docs_app", uri: "mcp://guide", name: "Guide" }],
    status,
    resolved,
  );
  const resources = buildMcpCatalogSystemMessage(withResources);
  assert.ok(resources);
  assert.match(resources, /<resource uri="mcp:\/\/guide"/);
  assert.match(resources, /lastError="Disconnected"/);
  assert.doesNotMatch(resources, /describe\(/);
});

test("aggregateListedResourcesForServer merges mimeTypes by uri", () => {
  const entries = aggregateListedResourcesForServer("demo", [
    { uri: "mcp://doc", name: "doc", mimeType: "text/plain" },
    { uri: "mcp://doc", name: "doc", mimeType: "application/json" },
  ]);

  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0]?.mimeTypes, ["application/json", "text/plain"]);
});

test("buildMcpToolCatalogSnapshot includes servers with resources only", () => {
  const statusStore = new McpServerStatusStore();
  statusStore.replaceConfig({
    servers: {
      docs: {
        enabled: true,
        transport: { type: "stdio", command: "docs" },
      },
    },
  });
  statusStore.setServerState("docs", "ready", { cachedTools: 0 });

  const resolved: Record<string, ResolvedMcpServerConfig> = {
    docs: {
      name: "docs",
      displayName: "Docs",
      enabled: true,
      capabilities: { tools: false, resources: true, prompts: false },
      transport: { type: "stdio", command: "docs", args: [], env: {}, stderr: "pipe" },
    },
  };

  const snapshot = buildMcpToolCatalogSnapshot(
    [],
    [{ server: "docs", uri: "mcp://readme", name: "readme", mimeTypes: ["text/markdown"] }],
    statusStore,
    resolved,
  );

  assert.equal(snapshot.servers.length, 1);
  assert.deepEqual(snapshot.servers[0]?.resources[0], {
    uri: "mcp://readme",
    name: "readme",
    mimeTypes: ["text/markdown"],
  });
});
