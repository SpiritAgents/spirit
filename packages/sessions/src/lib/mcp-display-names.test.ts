import assert from "node:assert/strict";
import { test } from "vitest";

import type { ToolApprovalRequest } from "@spiritagent/agent-core";

import { buildApprovalPromptView } from "./approval-prompt.js";
import { formatLazyToolCallDetail, mcpDisplayName } from "./lazy-tool-call-display.js";

const t = (key: string) => key;

test("mcpDisplayName prefers the advertised title, else the readable id", () => {
  assert.equal(mcpDisplayName("search_notes", "Find Notes"), "Find Notes");
  assert.equal(mcpDisplayName("search_notes", "  "), "Search Notes");
  assert.equal(mcpDisplayName("github"), "GitHub");
  assert.equal(mcpDisplayName("tabs.open"), "Tabs Open");
});

test("MCP tool_call detail uses advertised titles per segment with readable fallbacks", () => {
  assert.equal(
    formatLazyToolCallDetail("mcp", "notes", "search_notes", {
      serverTitle: "Notes Server",
      toolTitle: "Find Notes",
    }),
    "Notes Server Find Notes",
  );
  assert.equal(
    formatLazyToolCallDetail("mcp", "notes", "search_notes", { serverTitle: "Notes Server" }),
    "Notes Server Search Notes",
  );
  assert.equal(
    formatLazyToolCallDetail("mcp", "github", "search_code", { toolTitle: "Search Code" }),
    "GitHub Search Code",
  );
  assert.equal(formatLazyToolCallDetail("mcp", "notes", "search_notes"), "Notes Search Notes");
  // Non-MCP providers never take MCP titles.
  assert.equal(
    formatLazyToolCallDetail("built-in", "desktop", "create_automation", {
      serverTitle: "Ignored",
      toolTitle: "Ignored",
    }),
    "built-in / Desktop Create Automation",
  );
});

function mcpApproval(extra: Partial<Extract<ToolApprovalRequest, { kind: "lazy_tool_call" }>>) {
  return buildApprovalPromptView(
    {
      kind: "tool",
      request: {
        kind: "lazy_tool_call",
        provider: "mcp",
        server: "notes",
        tool: "search_notes",
        ...extra,
      },
    },
    "tool_call",
    t,
  );
}

test("MCP approval titles read the request's advertised titles before readable ids", () => {
  assert.equal(
    mcpApproval({ serverTitle: "Notes Server", toolTitle: "Find Notes" }).title,
    "Notes Server Find Notes",
  );
  assert.equal(mcpApproval({ toolTitle: "Find Notes" }).title, "Notes Find Notes");
  assert.equal(mcpApproval({}).title, "Notes Search Notes");
});
