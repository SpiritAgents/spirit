import assert from "node:assert/strict";
import { test } from "vitest";

import {
  authorizeLazyToolGatewayRequest,
  resolveMcpToolCallApprovalAnnotations,
} from "./authorize.js";
import { TOOL_CALL_TOOL_NAME } from "./definitions.js";
import type { LazyToolGatewayToolRequest } from "./types.js";

function lazyRequest(name: string, args: Record<string, unknown>): LazyToolGatewayToolRequest {
  return {
    kind: "lazyToolGateway",
    name,
    argumentsJson: JSON.stringify(args),
  };
}

test("authorizeLazyToolGatewayRequest requires approval for tool_call under default", () => {
  const decision = authorizeLazyToolGatewayRequest(
    lazyRequest(TOOL_CALL_TOOL_NAME, {
      provider: "mcp",
      server: "msftlearn",
      tool: "microsoft_docs_search",
      arguments: { query: "azure" },
    }),
    "default",
  );
  assert.equal(decision.kind, "need-approval");
  if (decision.kind === "need-approval") {
    assert.deepEqual(decision.approval, {
      kind: "lazy_tool_call",
      provider: "mcp",
      server: "msftlearn",
      tool: "microsoft_docs_search",
      arguments: { query: "azure" },
    });
    // No MCP permission domain in v1: lazy-gateway approvals carry no remember target.
    assert.equal(decision.rememberTarget, undefined);
  }
});

test("authorizeLazyToolGatewayRequest requires approval for built-in tool_call under default", () => {
  const decision = authorizeLazyToolGatewayRequest(
    lazyRequest(TOOL_CALL_TOOL_NAME, {
      provider: "built-in",
      server: "desktop",
      tool: "create_automation",
      arguments: { overview: "Daily summary." },
    }),
    "default",
  );
  assert.equal(decision.kind, "need-approval");
  if (decision.kind === "need-approval") {
    assert.deepEqual(decision.approval, {
      kind: "lazy_tool_call",
      provider: "built-in",
      server: "desktop",
      tool: "create_automation",
      arguments: { overview: "Daily summary." },
    });
    assert.equal(decision.rememberTarget, undefined);
  }
});

test("authorizeLazyToolGatewayRequest allows tool_call under bypass-approval", () => {
  const decision = authorizeLazyToolGatewayRequest(
    lazyRequest(TOOL_CALL_TOOL_NAME, {
      provider: "mcp",
      server: "msftlearn",
      tool: "microsoft_docs_search",
    }),
    "bypass-approval",
  );
  assert.equal(decision.kind, "allowed");
});

test("authorizeLazyToolGatewayRequest allows closed-world read-only MCP tool_call", () => {
  const request = lazyRequest(TOOL_CALL_TOOL_NAME, {
    provider: "mcp",
    server: "memory",
    tool: "get_note",
  });
  const decision = authorizeLazyToolGatewayRequest(request, "default", {
    readOnlyHint: true,
    openWorldHint: false,
  });
  assert.equal(decision.kind, "allowed");
});

test("authorizeLazyToolGatewayRequest still asks for open-world or incomplete MCP hints", () => {
  const request = lazyRequest(TOOL_CALL_TOOL_NAME, {
    provider: "mcp",
    server: "search",
    tool: "web_search",
  });
  const cases = [
    undefined,
    { readOnlyHint: true },
    { readOnlyHint: true, openWorldHint: true },
    { readOnlyHint: false, openWorldHint: false },
  ];
  for (const annotations of cases) {
    const decision = authorizeLazyToolGatewayRequest(request, "default", annotations);
    assert.equal(decision.kind, "need-approval");
  }
});

test("authorizeLazyToolGatewayRequest ignores MCP annotations on built-in tool_call", () => {
  const decision = authorizeLazyToolGatewayRequest(
    lazyRequest(TOOL_CALL_TOOL_NAME, {
      provider: "built-in",
      server: "desktop",
      tool: "create_automation",
      arguments: { overview: "Daily summary." },
    }),
    "default",
    { readOnlyHint: true, openWorldHint: false },
  );
  assert.equal(decision.kind, "need-approval");
});

test("resolveMcpToolCallApprovalAnnotations looks up MCP tool_call only", () => {
  const lookup = (server: string, tool: string) =>
    server === "memory" && tool === "get_note"
      ? { readOnlyHint: true, openWorldHint: false }
      : undefined;
  assert.deepEqual(
    resolveMcpToolCallApprovalAnnotations(
      lazyRequest(TOOL_CALL_TOOL_NAME, { provider: "mcp", server: "memory", tool: "get_note" }),
      lookup,
    ),
    { readOnlyHint: true, openWorldHint: false },
  );
  assert.equal(
    resolveMcpToolCallApprovalAnnotations(
      lazyRequest("other_tool", { provider: "mcp", server: "memory", tool: "get_note" }),
      lookup,
    ),
    undefined,
  );
  assert.equal(
    resolveMcpToolCallApprovalAnnotations(
      lazyRequest(TOOL_CALL_TOOL_NAME, {
        provider: "built-in",
        server: "desktop",
        tool: "create_automation",
      }),
      lookup,
    ),
    undefined,
  );
});
