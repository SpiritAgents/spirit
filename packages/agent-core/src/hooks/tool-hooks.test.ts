import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveApprovalGateAfterAuthorize, runPreToolUseGate } from "./tool-hooks.js";
import { HookDeniedError } from "./errors.js";
import { emptyHookRunResult } from "./types.js";
import {
  createScriptedHookRunner,
  HostExecutor,
} from "../test-support/scripted-runtime-harness.js";

test("resolveApprovalGateAfterAuthorize keeps hook ask prompt when both hook and allowlist ask", () => {
  const gate = resolveApprovalGateAfterAuthorize(
    {
      kind: "needs-approval",
      request: { name: "grep" },
      prompt: { kind: "hook", message: "hook says ask" },
    },
    {
      kind: "need-approval",
      approval: { kind: "shell", command: "grep x", terminal: "zsh" },
      rememberTarget: { kind: "shell", command: "grep x" },
    },
    { kind: "shell", command: "stale preview", terminal: "zsh" },
  );
  assert.deepEqual(gate, {
    kind: "needs-approval",
    gate: {
      prompt: {
        kind: "hook",
        message: "hook says ask",
        request: { kind: "shell", command: "grep x", terminal: "zsh" },
      },
      rememberTarget: { kind: "shell", command: "grep x" },
    },
  });
});

test("resolveApprovalGateAfterAuthorize denies on allowlist deny even when hook allows", () => {
  const gate = resolveApprovalGateAfterAuthorize(
    { kind: "ready", request: { name: "shell" } },
    { kind: "denied", reason: "shell is denied by rule" },
  );
  assert.deepEqual(gate, { kind: "denied", reason: "shell is denied by rule" });
});

test("resolveApprovalGateAfterAuthorize denies on allowlist deny when hook asks", () => {
  const gate = resolveApprovalGateAfterAuthorize(
    {
      kind: "needs-approval",
      request: { name: "shell" },
      prompt: { kind: "hook", message: "hook says ask" },
    },
    { kind: "denied", reason: "shell is denied by rule" },
  );
  assert.deepEqual(gate, { kind: "denied", reason: "shell is denied by rule" });
});

test("a denied pre-tool hook returns a hook denial before the host can execute", async () => {
  const hookRunner = createScriptedHookRunner({
    runPreToolUse: async () => ({
      ...emptyHookRunResult(),
      denied: true,
      permission: "deny",
      userMessage: "blocked",
    }),
  });
  const toolExecutor = new HostExecutor();
  const call = { id: "read", name: "read_file", argumentsJson: '{"path":"README.md"}' };
  const gate = await runPreToolUseGate({ options: { hookRunner, toolExecutor } }, call, call);
  assert.equal(gate.kind, "denied");
  assert.ok(gate.error instanceof HookDeniedError);
  assert.equal(gate.error.userMessage, "blocked");
});

test("runPreToolUseGate skips JSON parsing without a hookRunner and reuses parsed input with one", async () => {
  const toolExecutor = new HostExecutor();
  const call = { id: "c1", name: "read_file", argumentsJson: '{"path":"README.md"}' };

  const originalParse = JSON.parse;
  let parseCount = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
    parseCount += 1;
    return originalParse(...args);
  }) as typeof JSON.parse;
  try {
    const noHookGate = await runPreToolUseGate({ options: { toolExecutor } }, call, call);
    assert.equal(noHookGate.kind, "ready");
    assert.equal(parseCount, 0);

    const hookRunner = createScriptedHookRunner({
      runPreToolUse: async () => emptyHookRunResult(),
    });
    const withHookGate = await runPreToolUseGate(
      { options: { hookRunner, toolExecutor } },
      call,
      call,
    );
    assert.equal(withHookGate.kind, "ready");
    assert.deepEqual(withHookGate.effectiveToolInput, { path: "README.md" });
    assert.equal(parseCount, 1);
  } finally {
    JSON.parse = originalParse;
  }
});
