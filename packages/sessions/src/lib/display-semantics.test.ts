import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import {
  buildConversationTurnUiIndex,
  hasAssistantBodyTextLaterInTurn,
  hasAssistantLiveReasoningLaterInTurn,
  hasAssistantNonTerminalToolInCurrentTurn,
  hasAssistantToolInCurrentTurn,
  hasAssistantToolLaterInTurn,
  isAssistantReasoningLive,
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
  tryExtractPartialJsonStringValue,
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

  test("ConversationTurnUiIndex matches direct helpers across multi-turn and streaming edges", () => {
    const messages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "turn 1", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "First turn plan" },
      },
      {
        id: 3,
        role: "assistant",
        content: "First turn answer",
        pending: false,
        aux: { thinking: "First turn final" },
      },
      { id: 4, role: "user", content: "turn 2", pending: false },
      {
        id: 5,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "| Thinking…" },
      },
      {
        id: 6,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "t1",
          toolName: "read_file",
          phase: "succeeded",
          headline: "Read",
          detailLines: [],
        },
      },
      {
        id: 7,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "Between tools" },
      },
      {
        id: 8,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "t2",
          toolName: "edit_file",
          phase: "running",
          headline: "Editing",
          detailLines: [],
        },
      },
      {
        id: 9,
        role: "assistant",
        content: "",
        pending: true,
      },
    ];
    const pendingAux = { kind: "thinking" as const, statusText: "| Thinking…" };
    const index = buildConversationTurnUiIndex(messages, pendingAux);

    assert.equal(index.lastUserIndex, 3);
    assert.equal(index.hasToolInCurrentTurn, true);
    assert.equal(index.hasNonTerminalToolInCurrentTurn, true);
    assert.equal(index.isLiveReasoningPlaceholderAux, true);

    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i]!;
      assert.equal(
        index.hasAssistantBodyTextLaterInTurn(i),
        hasAssistantBodyTextLaterInTurn(messages, i),
      );
      assert.equal(index.hasAssistantToolLaterInTurn(i), hasAssistantToolLaterInTurn(messages, i));
      assert.equal(
        index.hasAssistantToolInCurrentTurn(i),
        hasAssistantToolInCurrentTurn(messages, i),
      );
      assert.equal(
        index.hasAssistantNonTerminalToolInCurrentTurn(i),
        hasAssistantNonTerminalToolInCurrentTurn(messages, i),
      );
      assert.equal(
        index.isAssistantReasoningLive(i),
        isAssistantReasoningLive(msg, pendingAux, messages, i),
      );
      assert.equal(
        index.hasAssistantLiveReasoningLaterInTurn(i),
        hasAssistantLiveReasoningLaterInTurn(messages, i, pendingAux),
      );
      assert.equal(
        index.shouldStripThinkingAuxNearToolCard(i),
        shouldStripThinkingAuxNearToolCard(msg, messages, i),
      );
      assert.equal(
        index.shouldShowAssistantThinkingCollapsible(i),
        shouldShowAssistantThinkingCollapsible(msg, pendingAux, messages, i),
      );
      assert.equal(
        shouldShowAssistantThinkingCollapsible(msg, pendingAux, messages, i, index),
        index.shouldShowAssistantThinkingCollapsible(i),
      );
    }

    // Mutating a middle message in place on the same array reference must not return stale flags.
    messages[7] = {
      ...messages[7]!,
      tool: { ...messages[7]!.tool!, phase: "succeeded" },
    };
    assert.equal(hasAssistantNonTerminalToolInCurrentTurn(messages, 8), false);
    assert.equal(
      buildConversationTurnUiIndex(messages, pendingAux).hasNonTerminalToolInCurrentTurn,
      false,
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

  test("lineChangeCounts trims common prefix/suffix, filters disjoint lines, and handles streaming escapes", () => {
    // Localized 3-line edit inside a 400-line file succeeds even in preview mode.
    const base = Array.from({ length: 400 }, (_, i) => `line ${i}`);
    const edited = [...base];
    edited[200] = "changed 200";
    edited[201] = "changed 201";
    edited.splice(202, 0, "inserted 202");
    const localizedJson = JSON.stringify({
      old_text: base.join("\n"),
      new_text: edited.join("\n"),
    });
    assert.deepEqual(
      toolLineDeltaFromArgumentsJson("edit_file", localizedJson, { preview: true }),
      {
        removed: 2,
        added: 3,
      },
    );

    // Pure insertion / deletion and identical text fast paths.
    assert.deepEqual(lineChangeCounts("a\nb\nc", "a\nb\nc"), { added: 0, removed: 0 });
    assert.deepEqual(lineChangeCounts("a\nc", "a\nb\nc"), { added: 1, removed: 0 });
    assert.deepEqual(lineChangeCounts("a\nb\nc", "a\nc"), { added: 0, removed: 1 });

    // Large disjoint replacement triggers the common-line filter path cleanly.
    const oldBig = Array.from({ length: 250 }, (_, i) => `old-${i}`).join("\n");
    const newBig = Array.from({ length: 250 }, (_, i) => `new-${i}`).join("\n");
    assert.deepEqual(lineChangeCounts(oldBig, newBig), { removed: 250, added: 250 });

    // Large block swap (>2,000 interior lines per side) computes exact LCS via Hunt-Szymanski.
    const blockA = Array.from({ length: 2_100 }, (_, i) => `section-a-${i}`);
    const blockB = Array.from({ length: 2_100 }, (_, i) => `section-b-${i}`);
    assert.deepEqual(
      lineChangeCounts([...blockA, ...blockB].join("\n"), [...blockB, ...blockA].join("\n")),
      { removed: 2_100, added: 2_100 },
    );

    // Partial JSON string extraction preserves escapes, unicode code points, and edge cases.
    assert.equal(
      tryExtractPartialJsonStringValue('{"old_text":"a\\n\\t\\"\\\\\\u0041\\u123g', "old_text"),
      'a\n\t"\\Au123g',
    );
    assert.equal(tryExtractPartialJsonStringValue('{"old_text":""}', "old_text"), "");
    assert.equal(tryExtractPartialJsonStringValue('{"old_text":"', "old_text"), undefined);
    assert.equal(tryExtractPartialJsonStringValue('{"old_text":"abc\\', "old_text"), "abc");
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
