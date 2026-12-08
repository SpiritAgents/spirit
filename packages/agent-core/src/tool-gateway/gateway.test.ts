import assert from "node:assert/strict";
import { test } from "vitest";

import { McpConfigError } from "../mcp/errors.js";
import { parseLazyToolGatewayArguments } from "./parse.js";
import { TOOL_CALL_TOOL_NAME } from "./definitions.js";

test("parseLazyToolGatewayArguments parses MCP and built-in call requests", () => {
  assert.deepEqual(
    parseLazyToolGatewayArguments(
      TOOL_CALL_TOOL_NAME,
      JSON.stringify({
        provider: "mcp",
        server: "github",
        tool: "create_issue",
        arguments: { title: "Bug" },
      }),
    ),
    {
      provider: "mcp",
      server: "github",
      tool: "create_issue",
      arguments: { title: "Bug" },
    },
  );
  assert.deepEqual(
    parseLazyToolGatewayArguments(
      TOOL_CALL_TOOL_NAME,
      JSON.stringify({
        provider: "built-in",
        server: "desktop",
        tool: "create_automation",
        arguments: { overview: "Daily summary." },
      }),
    ),
    {
      provider: "built-in",
      server: "desktop",
      tool: "create_automation",
      arguments: { overview: "Daily summary." },
    },
  );
});

test("parseLazyToolGatewayArguments rejects unknown tool names and unsupported providers", () => {
  assert.throws(
    () =>
      parseLazyToolGatewayArguments(
        "unknown_tool",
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
