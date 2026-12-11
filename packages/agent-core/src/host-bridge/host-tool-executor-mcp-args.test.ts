import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, test } from "vitest";

import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy } from "./host-tool-executor.js";

function createTestExecutor(): HostToolExecutorProxy {
  const input = new PassThrough();
  const output = new PassThrough();
  const peer = new JsonRpcPeer(input, output);
  return new HostToolExecutorProxy(peer);
}

describe("HostToolExecutorProxy malformed MCP arguments (Defect #9)", () => {
  test("rejects malformed JSON for lazy MCP calls instead of substituting empty object", async () => {
    const executor = createTestExecutor();

    await assert.rejects(
      () => executor.requestFromCodeModeInnerCall("mcp:docs/search", "{invalid json"),
      /Invalid JSON arguments for MCP tool docs\/search/u,
    );
  });

  test("rejects non-object JSON arguments for lazy MCP calls", async () => {
    const executor = createTestExecutor();

    await assert.rejects(
      () => executor.requestFromCodeModeInnerCall("mcp:docs/search", "[1, 2, 3]"),
      /Arguments for MCP tool docs\/search must be a JSON object/u,
    );

    await assert.rejects(
      () => executor.requestFromCodeModeInnerCall("mcp:docs/search", '"plain-string"'),
      /Arguments for MCP tool docs\/search must be a JSON object/u,
    );

    await assert.rejects(
      () => executor.requestFromCodeModeInnerCall("mcp:docs/search", "null"),
      /Arguments for MCP tool docs\/search must be a JSON object/u,
    );
  });
});
