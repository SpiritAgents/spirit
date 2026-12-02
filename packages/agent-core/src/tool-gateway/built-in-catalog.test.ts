import assert from "node:assert/strict";
import { test } from "vitest";

import { buildMcpCatalogSystemMessage } from "../tool-agent.js";
import { mergeLazyToolCatalogSnapshots } from "./built-in-catalog.js";
import { LAZY_BUILT_IN_SERVER_DESKTOP } from "./types.js";

test("mergeLazyToolCatalogSnapshots groups built-in tools by server and attaches them to MCP snapshot", () => {
  const merged = mergeLazyToolCatalogSnapshots(
    {
      servers: [],
      truncated: false,
      totalToolCount: 0,
      resourcesTruncated: false,
      totalResourceCount: 0,
    },
    [
      {
        server: LAZY_BUILT_IN_SERVER_DESKTOP,
        toolName: "create_automation",
        description: "Create a Desktop automation.",
        inputSchema: { type: "object" },
      },
    ],
  );

  assert.equal(merged.builtInToolCount, 1);
  assert.deepEqual(merged.builtInServers, [
    {
      name: "desktop",
      displayName: "Desktop",
      tools: [{ name: "create_automation", description: "Create a Desktop automation." }],
    },
  ]);
});

test("buildMcpCatalogSystemMessage lists built-in tools with Code Mode JS paths", () => {
  const message = buildMcpCatalogSystemMessage({
    servers: [],
    builtInServers: [
      {
        name: "desktop",
        displayName: "Desktop",
        tools: [{ name: "create_automation", description: "Create a Desktop automation." }],
      },
    ],
    builtInToolCount: 1,
    truncated: false,
    totalToolCount: 0,
    resourcesTruncated: false,
    totalResourceCount: 0,
  });

  assert.ok(message?.includes("<mcp_catalog>"));
  assert.ok(message?.includes("describe(name)"));
  assert.ok(message?.includes('<built-in-server name="desktop"'));
  assert.ok(message?.includes('<tool path="desktop.create_automation">'));
  assert.ok(message?.includes("Create a Desktop automation."));
});
