import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveApprovalGateAfterAuthorize, runPreToolUseGate } from "./tool-hooks.js";
import { HookDeniedError } from "./errors.js";
import type { HookRunner } from "./types.js";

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

test("resolveApprovalGateAfterAuthorize prefers the authorization request over the described one", () => {
  const gate = resolveApprovalGateAfterAuthorize(
    {
      kind: "needs-approval",
      request: { name: "delete_file" },
      prompt: { kind: "hook", message: "confirm" },
    },
    {
      kind: "need-approval",
      approval: { kind: "delete_file", path: "tmp/a.log" },
    },
    { kind: "delete_file", path: "tmp/stale.log" },
  );
  assert.deepEqual(gate, {
    kind: "needs-approval",
    gate: {
      prompt: {
        kind: "hook",
        message: "confirm",
        request: { kind: "delete_file", path: "tmp/a.log" },
      },
      rememberTarget: undefined,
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

test("runPreToolUseGate maps hook deny to denied", async () => {
  const runner: HookRunner = {
    runSessionStart: async () => {
      throw new Error("unused");
    },
    runSessionEnd: async () => {
      throw new Error("unused");
    },
    runSubmitPrompt: async () => {
      throw new Error("unused");
    },
    runPreToolUse: async () => ({
      records: [],
      denied: true,
      permission: "deny",
      userMessage: "blocked",
      agentMessage: undefined,
      updatedInput: undefined,
      additionalContexts: [],
      followupMessage: undefined,
    }),
    runPostToolUse: async () => {
      throw new Error("unused");
    },
    runSubagentStart: async () => {
      throw new Error("unused");
    },
    runSubagentEnd: async () => {
      throw new Error("unused");
    },
  };

  const gate = await runPreToolUseGate(
    {
      options: {
        hookRunner: runner,
        hookSessionContext: {
          sessionId: "s1",
          conversationPath: null,
          workspaceRoot: "/w",
          model: "m",
        },
        toolExecutor: {
          requestFromFunctionCall: async () => ({ name: "grep" }),
        },
      },
    } as never,
    { id: "tc1", name: "grep", argumentsJson: "{}" },
    { name: "grep" },
  );

  assert.equal(gate.kind, "denied");
  if (gate.kind === "denied") {
    assert.ok(gate.error instanceof HookDeniedError);
  }
});

test("runPreToolUseGate preserves effectiveToolInput from hook updatedInput", async () => {
  const runner: HookRunner = {
    runSessionStart: async () => {
      throw new Error("unused");
    },
    runSessionEnd: async () => {
      throw new Error("unused");
    },
    runSubmitPrompt: async () => {
      throw new Error("unused");
    },
    runPreToolUse: async () => ({
      records: [],
      denied: false,
      permission: undefined,
      userMessage: undefined,
      agentMessage: undefined,
      updatedInput: { path: "rewritten.md" },
      additionalContexts: [],
      followupMessage: undefined,
    }),
    runPostToolUse: async () => {
      throw new Error("unused");
    },
    runSubagentStart: async () => {
      throw new Error("unused");
    },
    runSubagentEnd: async () => {
      throw new Error("unused");
    },
  };

  const gate = await runPreToolUseGate(
    {
      options: {
        hookRunner: runner,
        hookSessionContext: {
          sessionId: "s1",
          conversationPath: null,
          workspaceRoot: "/w",
          model: "m",
        },
        toolExecutor: {
          requestFromFunctionCall: async (_name: string, argumentsJson: string) => ({
            name: "read_file",
            ...(JSON.parse(argumentsJson) as Record<string, unknown>),
          }),
        },
      },
    } as never,
    { id: "tc1", name: "read_file", argumentsJson: '{"path":"original.md"}' },
    { name: "read_file", path: "original.md" },
  );

  assert.equal(gate.kind, "ready");
  if (gate.kind === "ready") {
    assert.deepEqual(gate.effectiveToolInput, { path: "rewritten.md" });
    assert.equal((gate.request as { path?: string }).path, "rewritten.md");
  }
});
