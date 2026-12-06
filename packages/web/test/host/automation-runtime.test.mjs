import { test } from "vitest";
import assert from "node:assert/strict";

import {
  buildAutomationRemoteRuntimeCreateInput,
  buildEmptyAutomationArchive,
} from "../../../../packages/workbench/dist/host/automation-runtime.js";

const sampleDefinition = {
  id: "automation-test-id",
  title: "Daily",
  overview: "Run daily task",
  trigger: { kind: "time", schedule: { kind: "hourly" } },
  workspaceRoot: "/tmp/workspace",
  modelRef: { providerId: "openai", name: "gpt-test" },
  approvalLevel: "bypass-approval",
  enabled: true,
  createdAtUnixMs: 1,
  updatedAtUnixMs: 1,
};

test("buildEmptyAutomationArchive seeds empty daemon session archive", () => {
  const archive = buildEmptyAutomationArchive("bypass-approval");
  assert.deepEqual(archive.messages, []);
  assert.deepEqual(archive.assistantAux, []);
  assert.deepEqual(archive.llmHistory, []);
  assert.deepEqual(archive.subagentSessions, []);
  assert.equal(archive.loopEnabled, false);
  assert.equal(archive.approvalLevel, "bypass-approval");
});

test("buildAutomationRemoteRuntimeCreateInput opens an automation session that names its run", () => {
  const sessionId = "33333333-3333-4333-8333-333333333333";
  const input = buildAutomationRemoteRuntimeCreateInput({
    definition: sampleDefinition,
    config: { activeModel: sampleDefinition.modelRef },
    sessionId,
    runId: "run-1",
    title: "Daily",
  });
  assert.equal(input.sessionId, sessionId);
  assert.equal(input.sessionKind, "automation");
  assert.deepEqual(input.origin, { automationId: "automation-test-id", automationRunId: "run-1" });
  assert.equal(input.title, "Daily");
  assert.equal(input.workspaceRoot, "/tmp/workspace");
  assert.equal(input.agentMode, "agent");
  assert.deepEqual(input.modelRef, sampleDefinition.modelRef);
  assert.equal(input.approvalLevel, "bypass-approval");
  assert.deepEqual(input.archive.llmHistory, []);
});
