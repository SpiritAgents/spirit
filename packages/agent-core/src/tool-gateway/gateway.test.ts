import assert from "node:assert/strict";
import { test } from "vitest";

import { McpConfigError } from "../mcp/errors.js";
import { parseLazyToolGatewayArguments } from "./parse.js";
import { TOOL_CALL_TOOL_NAME } from "./definitions.js";

test("parseLazyToolGatewayArguments parses MCP call requests", () => {
  const parsed = parseLazyToolGatewayArguments(
    TOOL_CALL_TOOL_NAME,
    JSON.stringify({
      provider: "mcp",
      server: "github",
      tool: "create_issue",
      arguments: { title: "Bug" },
    }),
  );
  assert.deepEqual(parsed, {
    provider: "mcp",
    server: "github",
    tool: "create_issue",
    arguments: { title: "Bug" },
  });
});

test("parseLazyToolGatewayArguments parses built-in call requests", () => {
  const parsed = parseLazyToolGatewayArguments(
    TOOL_CALL_TOOL_NAME,
    JSON.stringify({
      provider: "built-in",
      server: "desktop",
      tool: "create_automation",
      arguments: { overview: "Daily summary." },
    }),
  );
  assert.deepEqual(parsed, {
    provider: "built-in",
    server: "desktop",
    tool: "create_automation",
    arguments: { overview: "Daily summary." },
  });
});

test("parseLazyToolGatewayArguments rejects removed tool_describe and unsupported providers", () => {
  assert.throws(
    () =>
      parseLazyToolGatewayArguments(
        "tool_describe",
        JSON.stringify({ provider: "mcp", server: "github", tool: "create_issue" }),
      ),
    McpConfigError,
  );
  assert.throws(
    () =>
      parseLazyToolGatewayArguments(
        TOOL_CALL_TOOL_NAME,
        JSON.stringify({ provider: "other", server: "x", tool: "y" }),
      ),
    McpConfigError,
  );
});
