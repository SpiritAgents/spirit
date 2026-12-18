import assert from "node:assert/strict";
import { expect, test } from "vitest";

import {
  createAutomationContributedTool,
  parseCreateAutomationApprovalLevel,
  parseCreateAutomationTrigger,
  parseCreateAutomationTriggerInput,
  previewCreateAutomationFromArguments,
} from "./create-automation.js";

const kind = "extension:personal/demo/activity";

test("time triggers require a valid schedule", () => {
  const trigger = { kind: "time", schedule: { kind: "daily", hour: 9, minute: 30 } };
  assert.deepEqual(parseCreateAutomationTriggerInput({ trigger }), trigger);
  assert.throws(() => parseCreateAutomationTriggerInput({}), /missing trigger/);
  assert.throws(
    () => parseCreateAutomationTrigger({ kind: "time", schedule: { kind: "monthly" } }),
    /Invalid automation trigger/,
  );
});

test("only an explicit bypass setting skips approval", () => {
  assert.equal(parseCreateAutomationApprovalLevel(undefined), "default");
  assert.throws(() => parseCreateAutomationApprovalLevel("unsupported"), /approval_level/);
  assert.equal(parseCreateAutomationApprovalLevel("bypass-approval"), "bypass-approval");
});

test("contributed trigger schemas are exposed as closed oneOf branches", () => {
  const inputSchema = {
    type: "object",
    properties: { repository: { type: "string" } },
    required: ["repository"],
    additionalProperties: false,
  };
  const definition = createAutomationContributedTool([{ kind, inputSchema }]);
  const properties = definition.inputSchema.properties as Record<string, unknown>;
  const trigger = properties.trigger as { oneOf: unknown[] };
  expect(trigger.oneOf).toContainEqual({
    type: "object",
    properties: { kind: { type: "string", const: kind }, config: inputSchema },
    required: ["kind", "config"],
    additionalProperties: false,
  });
});

test("extension trigger inputs reject injected labels and use provider validation for previews", async () => {
  assert.throws(
    () =>
      parseCreateAutomationTrigger({
        kind,
        config: {},
        label: "forged",
      }),
    /cannot include label or state/,
  );

  const preview = await previewCreateAutomationFromArguments(
    {
      overview: "Track activity",
      trigger: { kind, config: { repository: "spirit" } },
    },
    async (input) => ({
      kind: input.kind as `extension:${string}`,
      config: "config" in input ? input.config : {},
      label: "Spirit activity",
    }),
  );
  assert.equal(preview.trigger.kind, kind);
  assert.equal("label" in preview.trigger ? preview.trigger.label : undefined, "Spirit activity");
});
