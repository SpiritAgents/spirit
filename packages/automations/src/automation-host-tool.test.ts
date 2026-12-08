import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createAutomationContributedTool,
  parseCreateAutomationApprovalLevel,
  parseCreateAutomationTrigger,
  parseCreateAutomationTriggerInput,
  previewCreateAutomationFromArguments,
} from "./automation-host-tool.js";

test("parseCreateAutomationTrigger accepts time schedule", () => {
  assert.deepEqual(parseCreateAutomationTrigger({ kind: "time", schedule: { kind: "hourly" } }), {
    kind: "time",
    schedule: { kind: "hourly" },
  });
  assert.deepEqual(
    parseCreateAutomationTrigger({
      kind: "time",
      schedule: { kind: "daily", hour: 9, minute: 30 },
    }),
    { kind: "time", schedule: { kind: "daily", hour: 9, minute: 30 } },
  );
});

test("parseCreateAutomationTrigger rejects invalid time schedule", () => {
  assert.throws(
    () => parseCreateAutomationTrigger({ kind: "time", schedule: { kind: "monthly" } }),
    /Invalid automation trigger/,
  );
});

test("parseCreateAutomationTrigger accepts contributed trigger", () => {
  assert.deepEqual(
    parseCreateAutomationTrigger({
      kind: "extension:personal/demo/activity",
      config: { repository: "demo" },
    }),
    {
      kind: "extension:personal/demo/activity",
      config: { repository: "demo" },
    },
  );
});

test("parseCreateAutomationTriggerInput requires trigger", () => {
  assert.deepEqual(
    parseCreateAutomationTriggerInput({
      trigger: {
        kind: "extension:personal/demo/activity",
        config: { repository: "demo" },
      },
    }),
    {
      kind: "extension:personal/demo/activity",
      config: { repository: "demo" },
    },
  );
  assert.throws(
    () => parseCreateAutomationTriggerInput({ schedule: { kind: "daily", hour: 8, minute: 15 } }),
    /missing trigger/,
  );
});

test("parseCreateAutomationApprovalLevel defaults to default and accepts bypass-approval", () => {
  assert.equal(parseCreateAutomationApprovalLevel(undefined), "default");
  assert.equal(parseCreateAutomationApprovalLevel("auto-approval"), "default");
  assert.equal(parseCreateAutomationApprovalLevel("bypass-approval"), "bypass-approval");
  assert.equal(parseCreateAutomationApprovalLevel("full-approval"), "default");
});

test("contributed trigger schemas are exposed as closed oneOf branches", () => {
  const definition = createAutomationContributedTool([
    {
      kind: "extension:personal/demo/activity",
      inputSchema: {
        type: "object",
        properties: { repository: { type: "string" } },
        required: ["repository"],
        additionalProperties: false,
      },
    },
  ]);
  const properties = definition.inputSchema.properties as Record<string, unknown>;
  const trigger = properties.trigger as { oneOf: Array<Record<string, unknown>> };
  assert.equal(trigger.oneOf.length, 2);
  assert.deepEqual(trigger.oneOf[1], {
    type: "object",
    properties: {
      kind: { type: "string", const: "extension:personal/demo/activity" },
      config: {
        type: "object",
        properties: { repository: { type: "string" } },
        required: ["repository"],
        additionalProperties: false,
      },
    },
    required: ["kind", "config"],
    additionalProperties: false,
  });
});

test("extension trigger inputs reject injected labels and use provider validation for previews", async () => {
  assert.throws(
    () =>
      parseCreateAutomationTrigger({
        kind: "extension:personal/demo/activity",
        config: {},
        label: "forged",
      }),
    /cannot include label or state/,
  );

  const preview = await previewCreateAutomationFromArguments(
    {
      overview: "Track activity",
      trigger: { kind: "extension:personal/demo/activity", config: { repository: "spirit" } },
    },
    async (input) => ({
      kind: input.kind as `extension:${string}`,
      config: "config" in input ? input.config : {},
      label: "Spirit activity",
    }),
  );
  assert.equal(preview.trigger.kind, "extension:personal/demo/activity");
  assert.equal("label" in preview.trigger ? preview.trigger.label : undefined, "Spirit activity");
});
