import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildApplyPatchFunctionToolDefinition,
  shouldUseApplyPatchFileTools,
} from "./apply-patch-eligibility.js";

test("apply_patch file tools require the options.applyPatch declaration on OpenAI-family transports", () => {
  const declared = {
    transportKind: "open-responses",
    model: "gpt-5.1",
    options: { applyPatch: true },
  } as const;
  assert.equal(shouldUseApplyPatchFileTools(declared), true);

  // Absent declaration = the endpoint does not expose apply_patch.
  assert.equal(
    shouldUseApplyPatchFileTools({ transportKind: "open-responses", model: "gpt-5.1" }),
    false,
  );
  assert.equal(
    shouldUseApplyPatchFileTools({
      transportKind: "open-responses",
      model: "gpt-5.1",
      options: { applyPatch: false },
    }),
    false,
  );
  // OpenAI-compatible exposes the same sandbox tool when declared.
  assert.equal(
    shouldUseApplyPatchFileTools({
      transportKind: "openai-compatible",
      model: "gpt-5.1",
      options: { applyPatch: true },
    }),
    true,
  );
  assert.equal(
    shouldUseApplyPatchFileTools({
      transportKind: "anthropic",
      model: "claude-sonnet-4.5",
      options: { applyPatch: true },
    }),
    false,
  );
  assert.equal(
    shouldUseApplyPatchFileTools({ model: "gpt-5.1", options: { applyPatch: true } }),
    true,
  );
});

test("apply_patch is hidden in ask mode even when declared", () => {
  const config = {
    transportKind: "open-responses",
    model: "gpt-5.1",
    options: { applyPatch: true },
    agentMode: "ask",
  } as const;
  assert.equal(shouldUseApplyPatchFileTools(config), false);
  assert.equal(
    shouldUseApplyPatchFileTools(
      { transportKind: "open-responses", model: "gpt-5.1", options: { applyPatch: true } },
      { agentMode: "ask" },
    ),
    false,
  );
});

test("buildApplyPatchFunctionToolDefinition exposes operation schema for sandbox execution", () => {
  const def = buildApplyPatchFunctionToolDefinition();
  const fn = def.function as Record<string, unknown>;
  assert.equal(fn.name, "apply_patch");
  assert.match(String(fn.description), /V4A/);
});
