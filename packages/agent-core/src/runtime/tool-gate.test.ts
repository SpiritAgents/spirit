import assert from "node:assert/strict";
import { test } from "vitest";

import { HostExecutor } from "../test-support/scripted-runtime-harness.js";
import { gateToolCall } from "./tool-gate.js";

test("interactive questions are available only to Code Mode calls", async () => {
  const toolExecutor = new HostExecutor();
  const questions = { questions: [{ id: "q1", title: "Pick one?", options: [] }] };
  toolExecutor.authorize = async () => ({ kind: "need-questions", questions });
  const input = {
    toolExecutor,
    hookRuntime: { options: { toolExecutor } },
    call: { id: "questions", name: "ask_questions", argumentsJson: JSON.stringify(questions) },
  };
  const direct = await gateToolCall(input);
  assert.equal(direct.kind, "denied");
  assert.equal(direct.reasonKind, "unsupported-questions");

  const inner = await gateToolCall({ ...input, allowQuestions: true });
  assert.equal(inner.kind, "needs-questions");
  assert.deepEqual(inner.questions, questions);
});
