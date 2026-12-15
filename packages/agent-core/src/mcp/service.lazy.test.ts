import assert from "node:assert/strict";
import { test } from "vitest";

import type { McpToolIndexEntry } from "./types.js";

test("McpService toolDefinitionsJson omits lazy tool gateway definitions even when index is non-empty", async () => {
  const { McpService } = await import("./service.js");
  const service = new McpService(process.cwd());
  assert.deepEqual(service.toolDefinitionsJson(), []);

  (service as unknown as { toolIndexStore: McpToolIndexEntry[] }).toolIndexStore = [
    {
      server: "demo",
      displayName: "Demo",
      toolName: "ping",
      description: "Ping",
      inputSchema: { type: "object" },
    },
  ];

  assert.deepEqual(service.toolDefinitionsJson(), []);
});

test("McpService toolDefinitionsJson returns fetch_mcp_resource when resource index is non-empty", async () => {
  const { McpService } = await import("./service.js");
  const { FETCH_MCP_RESOURCE_TOOL_NAME } = await import("../tool-gateway/fetch-mcp-resource.js");
  const service = new McpService(process.cwd());

  (
    service as unknown as {
      resourceIndexStore: Array<{ server: string; uri: string; name: string }>;
    }
  ).resourceIndexStore = [{ server: "docs", uri: "mcp://readme", name: "readme" }];

  const definitions = service.toolDefinitionsJson();
  assert.equal(definitions.length, 1);
  assert.equal(definitions[0]?.name, FETCH_MCP_RESOURCE_TOOL_NAME);
});
