import assert from "node:assert/strict";
import { test } from "vitest";

import {
  ASK_MODE_EXCLUDED_HOST_TOOL_NAMES,
  buildBuiltinHostToolDefinitions,
  filterHostToolDefinitionsForAgentMode,
  readHostFunctionToolName,
} from "./host-tools.js";
import { shouldUseApplyPatchFileTools } from "./apply-patch-eligibility.js";

function toolNames(definitions: ReturnType<typeof buildBuiltinHostToolDefinitions>): string[] {
  return definitions
    .map((definition) => readHostFunctionToolName(definition))
    .filter((name): name is string => Boolean(name));
}

test("filterHostToolDefinitionsForAgentMode removes edit tools in Ask mode", () => {
  const builtins = buildBuiltinHostToolDefinitions({
    shellDisplayName: "cmd",
    commandParameterDescription: "command",
  });
  const filtered = filterHostToolDefinitionsForAgentMode(builtins, "ask");
  const names = toolNames(filtered as ReturnType<typeof buildBuiltinHostToolDefinitions>);

  assert.ok(names.includes("read_file"));
  assert.ok(names.includes("subagent"));
  assert.ok(!names.includes("edit_file"));
  assert.ok(!names.includes("shell"));
  for (const excluded of ASK_MODE_EXCLUDED_HOST_TOOL_NAMES) {
    if (excluded === "create_plan") {
      continue;
    }
    assert.ok(!names.includes(excluded), `expected ${excluded} to be filtered`);
  }
});

test("shouldUseApplyPatchFileTools returns false in Ask mode", () => {
  assert.equal(shouldUseApplyPatchFileTools({ applyPatch: true }, { agentMode: "ask" }), false);
});
