import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import {
  isStandaloneThinkingMessage,
  shouldShowAssistantThinkingCollapsible,
  shouldStripThinkingAuxNearToolCard,
} from "./conversation-thinking-ui.js";
import {
  deleteFileLineDeltaFromContent,
  isToolWithLineDelta,
  lineChangeCounts,
  lineDeltaFromApplyPatchDiff,
  toolLineDeltaFromArgumentsJson,
} from "./edit-file-line-delta.js";
import { parseTodoItemsFromPayload, todoWriteSummaryDetail } from "./todo-tool-display.js";

describe("sessions browser-safe display semantics", () => {
  test("shouldStripThinkingAuxNearToolCard strips generic thinking placeholder next to tool cards", () => {
    const messages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "run", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "| Thinking…" },
      },
      {
        id: 3,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "t1",
          toolName: "read_file",
          phase: "running",
          headline: "read_file",
          detailLines: [],
        },
      },
      {
        id: 4,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "Substantive reasoning." },
      },
    ];

    assert.equal(shouldStripThinkingAuxNearToolCard(messages[1]!, messages, 1), true);
    assert.equal(shouldStripThinkingAuxNearToolCard(messages[3]!, messages, 3), false);
    assert.equal(isStandaloneThinkingMessage(messages[3]), true);
    assert.equal(
      shouldShowAssistantThinkingCollapsible(messages[3]!, undefined, messages, 3),
      true,
    );
  });

  test("deleteFileLineDeltaFromContent and CRLF/LF diffs normalize line endings", () => {
    assert.equal(deleteFileLineDeltaFromContent(""), undefined);
    assert.deepEqual(deleteFileLineDeltaFromContent("one\r\ntwo\r\nthree"), {
      added: 0,
      removed: 3,
    });
    assert.deepEqual(lineChangeCounts("a\r\nb", "a\nb"), { added: 0, removed: 0 });
    assert.deepEqual(lineDeltaFromApplyPatchDiff("@@\r\n-old\r\n+new1\r\n+new2"), {
      added: 2,
      removed: 1,
    });
    assert.equal(isToolWithLineDelta("edit_file"), true);
    assert.equal(isToolWithLineDelta("read_file"), false);
    assert.deepEqual(
      toolLineDeltaFromArgumentsJson("edit_file", '{"old_text":"x\\r\\ny","new_text":"x\\nz'),
      { added: 1, removed: 1 },
    );
  });

  test("todo display distinguishes truncated streaming JSON from explicit empty todos", () => {
    const t = (key: string, options?: { count: number }) => `${key}:${options?.count ?? 0}`;
    assert.equal(parseTodoItemsFromPayload('{"todos":[{"title":"Incomplete"'), undefined);
    assert.deepEqual(parseTodoItemsFromPayload('{"todos":[]}'), []);
    assert.equal(
      todoWriteSummaryDetail({
        before: [{ title: "Task 1", status: "pending" }],
        afterPayload: '{"todos":[]}',
        t,
        separator: ", ",
      }),
      "tool.todoWriteRemoved:1",
    );
    assert.equal(
      todoWriteSummaryDetail({
        before: [{ title: "Task 1", status: "pending" }],
        afterPayload: '{"todos":[{"title":"Task 1"',
        t,
        separator: ", ",
      }),
      undefined,
    );
  });
});
