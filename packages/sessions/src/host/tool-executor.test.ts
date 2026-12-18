import assert from "node:assert/strict";
import { test } from "vitest";

import { GET_DIAGNOSTICS_TOOL_NAME } from "@spiritagent/agent-core";
import { isLspDiagnosticsRequest } from "./tool-executor.js";

test("diagnostics requires at least one nonblank path", () => {
  const name = GET_DIAGNOSTICS_TOOL_NAME;
  assert.ok(isLspDiagnosticsRequest({ name, paths: ["", "src/index.ts"] }));
  assert.equal(isLspDiagnosticsRequest({ name, paths: ["   ", ""] }), false);
});
