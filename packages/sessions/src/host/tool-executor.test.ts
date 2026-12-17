import assert from "node:assert/strict";
import { test } from "vitest";

import { GET_DIAGNOSTICS_TOOL_NAME } from "@spiritagent/agent-core";
import { DesktopToolExecutor, isLspDiagnosticsRequest } from "./tool-executor.js";

test("exposes create_automation in the built-in catalog without MCP servers", () => {
  const toolExecutor = new DesktopToolExecutor(process.cwd(), {
    hostContributedToolsEnabled: true,
    getAutomationCreateDefaults: () => ({
      workspaceRoot: process.cwd(),
      modelRef: { providerId: "demo-provider", name: "demo-model" },
    }),
  });

  const catalog = toolExecutor.mcpToolCatalogSnapshot();
  assert.equal(catalog.builtInToolCount, 1);
  assert.equal(catalog.builtInServers?.[0]?.tools[0]?.name, "create_automation");
});

test("diagnostics requires at least one nonblank path", () => {
  const name = GET_DIAGNOSTICS_TOOL_NAME;
  assert.ok(isLspDiagnosticsRequest({ name, paths: ["", "src/index.ts"] }));
  assert.equal(isLspDiagnosticsRequest({ name, paths: ["   ", ""] }), false);
});
