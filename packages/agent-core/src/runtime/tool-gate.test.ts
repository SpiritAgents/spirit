import assert from "node:assert/strict";
import { test } from "vitest";

import { emptyHookRunResult } from "../hooks/types.js";
import {
  createScriptedHookRunner,
  HostExecutor,
} from "../test-support/scripted-runtime-harness.js";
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

test("gateToolCall avoids JSON.parse when no hookRunner is configured and parses once when hooks run", async () => {
  const toolExecutor = new HostExecutor();
  const call = { id: "c1", name: "read_file", argumentsJson: '{"path":"src/app.ts"}' };
  const preParsed = { name: "read_file", argumentsJson: call.argumentsJson };

  const originalParse = JSON.parse;
  let parseCount = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
    parseCount += 1;
    return originalParse(...args);
  }) as typeof JSON.parse;
  try {
    const withoutHooks = await gateToolCall({
      toolExecutor,
      hookRuntime: { options: { toolExecutor } },
      call,
      preParsedRequest: preParsed,
    });
    assert.equal(withoutHooks.kind, "authorized");
    assert.equal(parseCount, 0);

    const hookRunner = createScriptedHookRunner({
      runPreToolUse: async () => emptyHookRunResult(),
    });
    const withHooks = await gateToolCall({
      toolExecutor,
      hookRuntime: { options: { toolExecutor, hookRunner } },
      call,
      preParsedRequest: preParsed,
    });
    assert.equal(withHooks.kind, "authorized");
    assert.deepEqual(withHooks.effectiveToolInput, { path: "src/app.ts" });
    assert.equal(parseCount, 1);
  } finally {
    JSON.parse = originalParse;
  }
});
