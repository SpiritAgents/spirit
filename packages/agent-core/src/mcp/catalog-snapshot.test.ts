import assert from "node:assert/strict";
import { test } from "vitest";

import {
  aggregateListedResourcesForServer,
  buildMcpToolCatalogSnapshot,
} from "./catalog-snapshot.js";
import { McpServerStatusStore } from "./status-store.js";
import type { ResolvedMcpServerConfig } from "./types.js";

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
