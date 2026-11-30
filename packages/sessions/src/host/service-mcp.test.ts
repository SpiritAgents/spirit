import assert from "node:assert/strict";
import { test } from "vitest";

import type { McpService } from "@spiritagent/agent-core";
import { inspectDesktopMcpServer, refreshMcpServices } from "./service-mcp.js";

test("extension secret changes refresh every cached workspace MCP service", async () => {
  const calls: string[] = [];
  const service = (name: string) =>
    ({
      async refreshConfig() {
        calls.push(`${name}:refresh`);
        return true;
      },
      startBackgroundRefreshInBackground(force: boolean) {
        calls.push(`${name}:background:${force}`);
      },
    }) as McpService;
  const first = service("first");
  const second = service("second");
  await refreshMcpServices(new Set([first, second]));
  assert.deepEqual(calls.sort(), [
    "first:background:true",
    "first:refresh",
    "second:background:true",
    "second:refresh",
  ]);
});

test("MCP inspection forwards the advertised server title only when present", async () => {
  const titled = await inspectDesktopMcpServer({
    name: "notes",
    inspect: async () => ({ name: "notes", displayName: "notes", serverTitle: " Notes Server " }),
  });
  assert.equal(titled.serverTitle, "Notes Server");

  const untitled = await inspectDesktopMcpServer({
    name: "notes",
    inspect: async () => ({ name: "notes", displayName: "notes", serverTitle: "  " }),
  });
  assert.equal("serverTitle" in untitled, false);
});
