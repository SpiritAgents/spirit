import assert from "node:assert/strict";
import { test } from "vitest";

import type { ProviderJsonSchemaCapability } from "@spiritagent/provider";
import { createProviderAutoApprovalReviewer } from "./cli-auto-approval-review.js";

test("provider auto approval review passes provider display name to system prompt", async () => {
  const capturedSystems: Array<readonly string[] | undefined> = [];
  const fakeJsonSchema: ProviderJsonSchemaCapability = {
    async generate(request) {
      capturedSystems.push(request.system);
      return { value: { allow: true, reason: "safe" } };
    },
  };

  const review = createProviderAutoApprovalReviewer({
    jsonSchema: fakeJsonSchema,
    modelName: "demo-model",
    providerDisplayName: "Demo Provider",
    profile: { name: "demo-model", capabilities: ["languageModel"], source: "catalog" },
  });
  const result = await review({
    toolName: "shell",
    argumentsJson: '{"command":"echo hi"}',
    hostApprovalContext: {
      kind: "tool",
      request: { kind: "shell", command: "echo hi", terminal: "zsh" },
    },
  });
  assert.deepEqual(result, { allow: true, reason: "safe" });
  const serialized = JSON.stringify(capturedSystems[0]);
  assert.match(serialized, /The user's model is demo-model from Demo Provider\./);
});
