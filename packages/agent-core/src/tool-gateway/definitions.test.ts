import assert from "node:assert/strict";
import { test } from "vitest";

import { TOOL_CALL_TOOL_NAME, isLazyToolGatewayToolName } from "./definitions.js";

test("isLazyToolGatewayToolName recognizes tool_call only", () => {
  assert.equal(isLazyToolGatewayToolName(TOOL_CALL_TOOL_NAME), true);
  assert.equal(isLazyToolGatewayToolName("tool_describe"), false);
  assert.equal(isLazyToolGatewayToolName("read_file"), false);
});
