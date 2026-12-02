import assert from "node:assert/strict";
import { test } from "vitest";

import { McpConfigError } from "../mcp/errors.js";
import { createCompositeLazyToolGatewayBackend } from "./composite-backend.js";
import { TOOL_CALL_TOOL_NAME } from "./definitions.js";
import { executeLazyToolGatewayCall } from "./mcp-backend.js";
import { LAZY_BUILT_IN_SERVER_DESKTOP } from "./types.js";

test("executeLazyToolGatewayCall routes built-in tool_call through composite backend", async () => {
  const result = await executeLazyToolGatewayCall(
    TOOL_CALL_TOOL_NAME,
    JSON.stringify({
      provider: "built-in",
      server: LAZY_BUILT_IN_SERVER_DESKTOP,
      tool: "create_automation",
      arguments: { title: "Daily summary" },
    }),
    createCompositeLazyToolGatewayBackend({
      builtIn: {
        call: async (req) => ({ called: req.tool }),
      },
    }),
  );

  assert.deepEqual(JSON.parse(result), { called: "create_automation" });
});

test("executeLazyToolGatewayCall rejects built-in without backend", async () => {
  await assert.rejects(
    () =>
      executeLazyToolGatewayCall(
        TOOL_CALL_TOOL_NAME,
        JSON.stringify({
          provider: "built-in",
          server: LAZY_BUILT_IN_SERVER_DESKTOP,
          tool: "create_automation",
        }),
        createCompositeLazyToolGatewayBackend({}),
      ),
    McpConfigError,
  );
});
