import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "vitest";

import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy } from "./host-tool-executor.js";

test("lazy MCP calls require valid JSON objects", async () => {
  const executor = new HostToolExecutorProxy(new JsonRpcPeer(new PassThrough(), new PassThrough()));
  await assert.rejects(
    () => executor.requestFromCodeModeInnerCall("mcp:docs/search", "{invalid json"),
    /Invalid JSON arguments/u,
  );
  for (const input of ["[]", '"plain-string"', "null"]) {
    await assert.rejects(
      () => executor.requestFromCodeModeInnerCall("mcp:docs/search", input),
      /must be a JSON object/u,
    );
  }
});
