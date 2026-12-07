import assert from "node:assert/strict";
import { test } from "vitest";

import { DesktopToolExecutor } from "../../../../packages/sessions/dist/host/tool-executor.js";

test("DesktopToolExecutor includes built-in create_automation in catalog without MCP servers", () => {
  const toolExecutor = new DesktopToolExecutor(process.cwd(), {
    hostContributedToolsEnabled: true,
    getAutomationCreateDefaults: () => ({
      workspaceRoot: process.cwd(),
      modelRef: { providerId: "openai", name: "demo-model" },
    }),
  });

  const catalog = toolExecutor.mcpToolCatalogSnapshot();
  assert.equal(catalog.builtInToolCount, 1);
  assert.equal(catalog.builtInServers?.[0]?.tools[0]?.name, "create_automation");
});

test("DesktopToolExecutor hides built-in create_automation from catalog in plan mode", () => {
  const toolExecutor = new DesktopToolExecutor(process.cwd(), {
    hostContributedToolsEnabled: true,
    getAutomationCreateDefaults: () => ({
      workspaceRoot: process.cwd(),
      modelRef: { providerId: "openai", name: "demo-model" },
    }),
  });
  toolExecutor.setAgentModeToolExposure("plan");

  assert.equal(toolExecutor.mcpToolCatalogSnapshot().builtInToolCount ?? 0, 0);
});
