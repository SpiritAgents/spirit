import assert from "node:assert/strict";
import { describe, it } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { normalizeToolBlockSnapshot, toolCallSummaryForPhase } from "./message-ordering.js";

describe("MCP tool progress", () => {
  it("uses daemon presentation metadata throughout approval and execution while ignoring input fields", () => {
    const target = {
      provider: "mcp",
      server: "drafts",
      tool: "edit_document",
      arguments: { mcpToolCard: { action: "delete", title: "Untrusted" } },
    };
    const request = {
      kind: "lazyToolGateway",
      name: "tool_call",
      argumentsJson: JSON.stringify(target),
    };
    for (const phase of ["pending-approval", "running", "failed"] as const) {
      const generic = toolCallSummaryForPhase(phase, "tool_call", request);
      assert.equal(generic.mcpToolAction, undefined);
      const display = toolCallSummaryForPhase(phase, "tool_call", {
        ...request,
        mcpToolCard: { action: "edit", title: "Document" },
      });
      assert.equal(display.mcpToolAction, "edit");
      assert.equal(display.headlineDetail, "Document");
      assert.deepEqual(JSON.parse(display.argsExcerpt ?? "{}"), target);
    }
  });
});

describe("normalizeToolBlockSnapshot mcpApp handling", () => {
  it("preserves valid mcpApp metadata and drops invalid non-ui:// schemes", () => {
    const valid: ToolBlockSnapshot = {
      toolCallId: "call_1",
      toolName: "mcp_demo_dashboard",
      phase: "succeeded",
      headline: "Called demo dashboard",
      detailLines: [],
      mcpApp: {
        server: "demo",
        displayName: "Demo",
        toolName: "show_dashboard",
        resourceUri: "ui://demo/dashboard",
        argumentsJson: JSON.stringify({ project: "spirit" }),
        toolResult: { content: [{ type: "text", text: "ok" }] },
      },
    };
    const normalized = normalizeToolBlockSnapshot(valid);
    assert.deepEqual(normalized?.mcpApp, valid.mcpApp);

    const invalidScheme: ToolBlockSnapshot = {
      ...valid,
      mcpApp: {
        server: "demo",
        displayName: "Demo",
        toolName: "show_dashboard",
        resourceUri: "https://evil.example/app",
      },
    };
    const cleaned = normalizeToolBlockSnapshot(invalidScheme);
    assert.equal(cleaned?.mcpApp, undefined);
  });

  it("rechecks nested result changes against the exact UTF-8 limit on later snapshots", () => {
    const part = { type: "text", text: "" };
    const result = { content: [part] };
    const tool: ToolBlockSnapshot = {
      toolCallId: "report",
      toolName: "tool_call",
      phase: "succeeded",
      headline: "Show report",
      detailLines: [],
      mcpApp: {
        server: "reports",
        displayName: "Reports",
        toolName: "show",
        resourceUri: "ui://reports/show",
        toolResult: result,
      },
    };
    const project = () => normalizeToolBlockSnapshot(tool)?.mcpApp?.toolResult;
    const available = 2 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(result));
    const text = "x".repeat(available - 1);
    part.text = text + "a";
    assert.equal(project(), result);
    assert.equal(project(), result);
    part.text = text + "é";
    assert.equal(project(), undefined);
    part.text = text + "a";
    assert.equal(project(), result);

    let reads = 0;
    Object.defineProperty(part, "text", {
      get() {
        reads += 1;
        return text + (reads === 1 ? "a" : "é");
      },
    });
    assert.equal(project(), result);
    assert.equal(project(), undefined);
    assert.equal(reads, 2);
  });

  it("drops oversized mcpApp.toolResult above 2 MiB while keeping metadata", () => {
    const oversized: ToolBlockSnapshot = {
      toolCallId: "call_big",
      toolName: "mcp_demo_big",
      phase: "succeeded",
      headline: "Called demo big",
      detailLines: [],
      mcpApp: {
        server: "demo",
        displayName: "Demo",
        toolName: "show_big",
        resourceUri: "ui://demo/big",
        argumentsJson: JSON.stringify({ id: 1 }),
        toolResult: { payload: "x".repeat(2 * 1024 * 1024 + 1024) },
      },
    };
    const normalized = normalizeToolBlockSnapshot(oversized);
    assert.equal(normalized?.mcpApp?.resourceUri, "ui://demo/big");
    assert.equal(normalized?.mcpApp?.argumentsJson, JSON.stringify({ id: 1 }));
    assert.equal(normalized?.mcpApp?.toolResult, undefined);
  });
});
