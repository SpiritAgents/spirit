import assert from "node:assert/strict";
import { test } from "vitest";

import {
  firstMoveableBackgroundToolCallId,
  moveBackgroundShortcutTargetForMessages,
} from "../../src/lib/move-background-shortcut.ts";

test("move-background shortcut selects the first foreground Execute call", () => {
  const messages = [
    { tool: { toolName: "execute", toolCallId: "done", phase: "succeeded" } },
    { tool: { toolName: "shell", toolCallId: "inner-shell", phase: "running" } },
    { tool: { toolName: "subagent", toolCallId: "inner-subagent", phase: "running" } },
    { tool: { toolName: "execute", toolCallId: "first", phase: "running" } },
    { tool: { toolName: "execute", toolCallId: "second", phase: "pending-approval" } },
  ];
  assert.equal(firstMoveableBackgroundToolCallId(messages), "first");
  assert.deepEqual(moveBackgroundShortcutTargetForMessages(messages, "/chat.json"), {
    eligible: true,
    sessionId: "/chat.json",
    toolCallId: "first",
  });
});

test("move-background shortcut ignores completed, backgrounded, and non-execute calls", () => {
  const messages = [
    { tool: { toolName: "execute", toolCallId: "done", phase: "succeeded" } },
    { tool: { toolName: "execute", toolCallId: "approval", phase: "pending-approval" } },
    {
      tool: {
        toolName: "execute",
        toolCallId: "detached",
        phase: "running",
        backgroundTask: { id: "task-1" },
      },
    },
    { tool: { toolName: "shell", toolCallId: "shell-1", phase: "running" } },
    { tool: { toolName: "subagent", toolCallId: "sub-1", phase: "running" } },
    { tool: { toolName: "read_file", toolCallId: "other", phase: "running" } },
  ];
  assert.equal(firstMoveableBackgroundToolCallId(messages), undefined);
  assert.deepEqual(moveBackgroundShortcutTargetForMessages(messages), { eligible: false });
});
