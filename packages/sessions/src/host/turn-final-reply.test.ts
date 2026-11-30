import assert from "node:assert/strict";
import { test } from "vitest";

import type { ConversationMessageSnapshot } from "../types.js";
import { latestTurnFinalReply } from "./turn-final-reply.js";

function message(
  id: number,
  role: ConversationMessageSnapshot["role"],
  content: string,
  extra: Partial<ConversationMessageSnapshot> = {},
): ConversationMessageSnapshot {
  return { id, role, content, pending: false, ...extra };
}

const toolBlock = { toolName: "read_file" } as ConversationMessageSnapshot["tool"];

test("returns the last assistant body in the latest turn, skipping tool rows", () => {
  const messages = [
    message(1, "user", "first"),
    message(2, "assistant", "earlier reply"),
    message(3, "user", "second"),
    message(4, "assistant", "Let me check."),
    message(5, "assistant", "", { tool: toolBlock }),
    message(6, "assistant", "**Done**"),
    message(7, "assistant", "", { tool: toolBlock }),
  ];
  assert.equal(latestTurnFinalReply(messages), "**Done**");
});

test("does not reach into a previous turn when the latest turn has no reply text", () => {
  const messages = [
    message(1, "user", "first"),
    message(2, "assistant", "earlier reply"),
    message(3, "user", "second"),
    message(4, "assistant", "", { tool: toolBlock }),
  ];
  assert.equal(latestTurnFinalReply(messages), "");
  assert.equal(latestTurnFinalReply([]), "");
});
