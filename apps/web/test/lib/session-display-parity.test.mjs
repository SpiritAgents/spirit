import assert from "node:assert/strict";
import { describe, test } from "vitest";

import * as sessionsThinking from "@spiritagent/sessions/lib/conversation-thinking-ui";
import * as sessionsLineDelta from "@spiritagent/sessions/lib/edit-file-line-delta";
import * as sessionsSubagent from "@spiritagent/sessions/lib/subagent-display";
import * as sessionsTodo from "@spiritagent/sessions/lib/todo-tool-display";
import * as sessionsShimmer from "@spiritagent/sessions/lib/tool-call-shimmer";

import * as webThinking from "../../src/lib/conversation-thinking-ui.ts";
import * as webLineDelta from "../../src/lib/edit-file-line-delta.ts";
import * as webSubagent from "../../src/lib/subagent-display.ts";
import * as webTodo from "../../src/lib/todo-tool-display.ts";
import { toolCallPhaseShowsShimmer as webToolCallPhaseShowsShimmer } from "../../src/lib/tool-call-display.ts";

const mockT = (key, options) => `${key}:${options?.count ?? 0}`;

describe("Web and Sessions display semantics parity", () => {
  test("Web wrappers re-export shared Sessions implementations directly", () => {
    assert.strictEqual(webToolCallPhaseShowsShimmer, sessionsShimmer.toolCallPhaseShowsShimmer);

    assert.strictEqual(
      webThinking.hasAssistantBodyTextLaterInTurn,
      sessionsThinking.hasAssistantBodyTextLaterInTurn,
    );
    assert.strictEqual(
      webThinking.hasAssistantLiveReasoningLaterInTurn,
      sessionsThinking.hasAssistantLiveReasoningLaterInTurn,
    );
    assert.strictEqual(
      webThinking.hasAssistantNonTerminalToolInCurrentTurn,
      sessionsThinking.hasAssistantNonTerminalToolInCurrentTurn,
    );
    assert.strictEqual(
      webThinking.hasAssistantToolInCurrentTurn,
      sessionsThinking.hasAssistantToolInCurrentTurn,
    );
    assert.strictEqual(
      webThinking.hasAssistantToolLaterInTurn,
      sessionsThinking.hasAssistantToolLaterInTurn,
    );
    assert.strictEqual(
      webThinking.isAssistantReasoningLive,
      sessionsThinking.isAssistantReasoningLive,
    );
    assert.strictEqual(
      webThinking.isStandaloneThinkingMessage,
      sessionsThinking.isStandaloneThinkingMessage,
    );
    assert.strictEqual(
      webThinking.shouldShowAssistantThinkingCollapsible,
      sessionsThinking.shouldShowAssistantThinkingCollapsible,
    );

    assert.strictEqual(
      webSubagent.isGenericPendingThinkingStatusText,
      sessionsSubagent.isGenericPendingThinkingStatusText,
    );
    assert.strictEqual(
      webSubagent.isLivePendingReasoningAux,
      sessionsSubagent.isLivePendingReasoningAux,
    );
    assert.strictEqual(
      webSubagent.isSubagentStatusSurfaceText,
      sessionsSubagent.isSubagentStatusSurfaceText,
    );
    assert.strictEqual(
      webSubagent.parsePendingSubagentStatusText,
      sessionsSubagent.parsePendingSubagentStatusText,
    );
    assert.strictEqual(
      webSubagent.stripSubagentSpinnerPrefix,
      sessionsSubagent.stripSubagentSpinnerPrefix,
    );

    assert.strictEqual(webTodo.computeTodoWriteDelta, sessionsTodo.computeTodoWriteDelta);
    assert.strictEqual(webTodo.formatTodoWriteDeltaDetail, sessionsTodo.formatTodoWriteDeltaDetail);
    assert.strictEqual(webTodo.parseTodoItemsFromPayload, sessionsTodo.parseTodoItemsFromPayload);
    assert.strictEqual(
      webTodo.resolveTodoWriteBeforeSnapshot,
      sessionsTodo.resolveTodoWriteBeforeSnapshot,
    );
    assert.strictEqual(webTodo.todoWriteSummaryDetail, sessionsTodo.todoWriteSummaryDetail);

    assert.strictEqual(webLineDelta.lineChangeCounts, sessionsLineDelta.lineChangeCounts);
    assert.strictEqual(
      webLineDelta.toolLineDeltaFromArgumentsJson,
      sessionsLineDelta.toolLineDeltaFromArgumentsJson,
    );
    assert.strictEqual(
      webLineDelta.toolLineDeltaFromRequest,
      sessionsLineDelta.toolLineDeltaFromRequest,
    );
    assert.strictEqual(
      webLineDelta.tryExtractPartialJsonStringValue,
      sessionsLineDelta.tryExtractPartialJsonStringValue,
    );
  });

  test("toolCallPhaseShowsShimmer matches across all tool phases", () => {
    const cases = [
      ["preview", true],
      ["pending-approval", true],
      ["running", true],
      ["succeeded", false],
      ["failed", false],
      ["rejected", false],
      ["cancelled", false],
    ];
    for (const [phase, expected] of cases) {
      assert.equal(sessionsShimmer.toolCallPhaseShowsShimmer(phase), expected, `phase=${phase}`);
    }
  });

  test("todo display handles streaming truncated JSON, empty TODO lists, normalization, and rewind snapshots", () => {
    const before = [
      { title: "Alpha", status: "pending" },
      { title: "Legacy", status: "in_progress" },
    ];

    const payloadCases = [
      [undefined, undefined, undefined],
      [null, undefined, undefined],
      ["", undefined, undefined],
      ["   ", undefined, undefined],
      ["not-json", undefined, undefined],
      ["[1,2,3]", undefined, undefined],
      ['"string-payload"', undefined, undefined],
      ["123", undefined, undefined],
      ["null", undefined, undefined],
      ["{}", undefined, undefined],
      ['{"todos":null}', undefined, undefined],
      ['{"todos":"oops"}', undefined, undefined],
      // Streaming truncated JSON must return undefined (never an empty array).
      ['{"todos":[{"title":"Task 01","status":"completed"', undefined, undefined],
      ['{"todos":[{"title":"Task 01","status":"in_progress"},', undefined, undefined],
      ['{"todos":[', undefined, undefined],
      // Explicit empty array clears the list and counts prior items as removed.
      ['{"todos":[]}', [], "tool.todoWriteRemoved:2"],
      [{ todos: [] }, [], "tool.todoWriteRemoved:2"],
      // Valid list with whitespace trimming, invalid entry skipping, and unknown status fallback.
      [
        '  {"todos":[{"title":"  Alpha  ","status":"completed"},{"title":"","status":"pending"},null,{"title":"Beta","status":"in_progress"},{"title":"Gamma","status":"unknown"}]}  ',
        [
          { title: "Alpha", status: "completed" },
          { title: "Beta", status: "in_progress" },
          { title: "Gamma", status: "pending" },
        ],
        "tool.todoWriteAdded:2, tool.todoWriteCompleted:1, tool.todoWriteRemoved:1",
      ],
      [
        {
          todos: [
            { title: "Alpha", status: "completed" },
            { title: "Beta", status: "pending" },
          ],
        },
        [
          { title: "Alpha", status: "completed" },
          { title: "Beta", status: "pending" },
        ],
        "tool.todoWriteAdded:1, tool.todoWriteCompleted:1, tool.todoWriteRemoved:1",
      ],
    ];

    for (const [payload, expectedItems, expectedSummary] of payloadCases) {
      assert.deepEqual(webTodo.parseTodoItemsFromPayload(payload), expectedItems);
      assert.equal(
        webTodo.todoWriteSummaryDetail({
          before,
          afterPayload: payload,
          t: mockT,
          separator: ", ",
        }),
        expectedSummary,
      );
    }

    // Frozen snapshot precedence (rewind/turn-end re-integration).
    const frozen = [{ title: "Frozen", status: "pending" }];
    const live = [{ title: "Live", status: "completed" }];
    assert.deepEqual(webTodo.resolveTodoWriteBeforeSnapshot(frozen, live), frozen);
    assert.deepEqual(webTodo.resolveTodoWriteBeforeSnapshot([], live), live);
    assert.deepEqual(webTodo.resolveTodoWriteBeforeSnapshot(undefined, live), live);
  });

  test("edit-file line delta handles streaming truncated JSON, file deletion, and CRLF/LF diffs", () => {
    const diffPairs = [
      ["a\r\nb\r\nc", "a\nb\nc", { added: 0, removed: 0 }],
      ["a\r\nb\r\nc", "a\nb\nd\ne", { added: 2, removed: 1 }],
      ["", "line1\r\nline2", { added: 2, removed: 0 }],
      ["line1\r\nline2", "", { added: 0, removed: 2 }],
      ["keep\nold1\nold2\ntail", "keep\nnew1\ntail", { added: 1, removed: 2 }],
    ];
    for (const [oldText, newText, expected] of diffPairs) {
      assert.deepEqual(webLineDelta.lineChangeCounts(oldText, newText), expected);
    }

    const partialInputs = [
      ['{"path":"a.ts","old_text":"x\\r\\ny","new_text":"x\\nz', "old_text", "x\r\ny"],
      ['{"path":"a.ts","old_text":"x\\r\\ny","new_text":"x\\nz', "new_text", "x\nz"],
      ['{"content":"\\u0041\\u0042\\nline2\\', "content", "AB\nline2"],
      ['{"content":"', "content", undefined],
      ['{"other":"v"}', "content", undefined],
    ];
    for (const [json, key, expected] of partialInputs) {
      assert.equal(webLineDelta.tryExtractPartialJsonStringValue(json, key), expected);
    }

    const argCases = [
      [
        "edit_file",
        '{"path":"f.ts","old_text":"a\\r\\nb","new_text":"a\\nc\\nd',
        undefined,
        { added: 2, removed: 1 },
      ],
      [
        "edit_file",
        JSON.stringify({ path: "f.ts", old_text: "a\r\nb", new_text: "a\nb" }),
        undefined,
        undefined,
      ],
      [
        "create_file",
        '{"path":"new.ts","content":"one\\r\\ntwo',
        undefined,
        { added: 2, removed: 0 },
      ],
      [
        "create_plan",
        '{"name":"Plan","content":"step 1\\nstep 2',
        undefined,
        { added: 2, removed: 0 },
      ],
      // Pure delete_file returns undefined (host resolves file lines from disk before deletion).
      ["delete_file", '{"path":"gone.ts"}', undefined, undefined],
      ["delete_file", '{"path":"gone', undefined, undefined],
      [
        "apply_patch",
        JSON.stringify({
          operation: {
            type: "update_file",
            path: "a.ts",
            diff: "@@\r\n ctx\r\n-old\r\n+new1\r\n+new2\r\n*** End Patch",
          },
        }),
        undefined,
        { added: 2, removed: 1 },
      ],
      [
        "apply_patch",
        '{"operation":{"type":"update_file","path":"a.ts","diff":"+a\\r\\n-b\\r\\n+c',
        undefined,
        { added: 2, removed: 1 },
      ],
      [
        "apply_patch",
        JSON.stringify({ operation: { type: "delete_file", path: "gone.ts" } }),
        undefined,
        undefined,
      ],
      ["read_file", '{"path":"a.ts"}', undefined, undefined],
    ];

    for (const [toolName, argsJson, options, expected] of argCases) {
      assert.deepEqual(
        webLineDelta.toolLineDeltaFromArgumentsJson(toolName, argsJson, options),
        expected,
        `args ${toolName}`,
      );
    }

    const requestCases = [
      ["edit_file", { old_text: "a\r\nb", new_text: "a\nb\nc" }, { added: 1, removed: 0 }],
      ["create_file", { content: "x\r\ny\r\nz" }, { added: 3, removed: 0 }],
      ["delete_file", { path: "gone.ts" }, undefined],
      ["apply_patch", { operation: { type: "delete_file", path: "gone.ts" } }, undefined],
      [
        "apply_patch",
        { operation: { type: "update_file", path: "a.ts", diff: "-old\r\n+new" } },
        { added: 1, removed: 1 },
      ],
    ];
    for (const [toolName, request, expected] of requestCases) {
      assert.deepEqual(webLineDelta.toolLineDeltaFromRequest(toolName, request), expected);
    }

    // File deletion display helper preserves pre-attached delta on succeeded delete_file and hides failed.
    assert.deepEqual(
      webLineDelta.resolveToolLineDeltaForDisplay({
        toolCallId: "d1",
        toolName: "delete_file",
        phase: "succeeded",
        headline: "Deleted gone.ts",
        detailLines: [],
        editLineDelta: { added: 0, removed: 42 },
      }),
      { added: 0, removed: 42 },
    );
    assert.equal(
      webLineDelta.resolveToolLineDeltaForDisplay({
        toolCallId: "d2",
        toolName: "delete_file",
        phase: "failed",
        headline: "Delete failed",
        detailLines: [],
        editLineDelta: { added: 0, removed: 42 },
      }),
      undefined,
    );
  });

  test("conversation thinking UI evaluates adjacent tool cards and rewind-and-continue turns deterministically", () => {
    const thinkingPlaceholder = { kind: "thinking", statusText: "| Thinking…" };

    // 1. Adjacent finalized thought + live thinking after a running tool.
    const adjacentMessages = [
      { id: 1, role: "user", content: "inspect", pending: false },
      {
        id: 2,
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
        id: 3,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "Planning next read." },
      },
      {
        id: 4,
        role: "assistant",
        content: "",
        pending: true,
        aux: { thinking: "Continuing analysis." },
      },
    ];
    assert.deepEqual(
      adjacentMessages.map((m, i) =>
        webThinking.shouldShowAssistantThinkingCollapsible(m, undefined, adjacentMessages, i),
      ),
      [false, false, false, true],
    );
    assert.equal(webThinking.isStandaloneThinkingMessage(adjacentMessages[2]), true);
    assert.equal(webThinking.isStandaloneThinkingMessage(adjacentMessages[1]), false);
    assert.equal(
      webThinking.hasAssistantLiveReasoningLaterInTurn(adjacentMessages, 2, undefined),
      true,
    );
    assert.equal(
      webThinking.isAssistantReasoningLive(adjacentMessages[3], undefined, adjacentMessages, 3),
      true,
    );
    assert.equal(webThinking.hasAssistantNonTerminalToolInCurrentTurn(adjacentMessages, 3), true);

    // 2. Rewind & continue: turn 1 finalized with tool, turn 2 aborted + continued without tools.
    const rewindMessages = [
      { id: 1, role: "user", content: "turn 1", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "Turn 1 reasoning." },
      },
      {
        id: 3,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "t1",
          toolName: "edit_file",
          phase: "succeeded",
          headline: "edit_file",
          detailLines: [],
        },
      },
      { id: 4, role: "assistant", content: "Done.", pending: false },
      { id: 5, role: "user", content: "rewound turn 2", pending: false },
      {
        id: 6,
        role: "assistant",
        content: "",
        pending: false,
        aux: { thinking: "Interrupted reasoning before continue." },
      },
      {
        id: 7,
        role: "assistant",
        content: "",
        pending: true,
        aux: { thinking: "Continued reasoning after rewind." },
      },
    ];
    assert.deepEqual(
      rewindMessages.map((m, i) =>
        webThinking.shouldShowAssistantThinkingCollapsible(
          m,
          thinkingPlaceholder,
          rewindMessages,
          i,
        ),
      ),
      [false, true, false, false, false, true, true],
    );
    // Turn 1 tool/body do not bleed across the user boundary at index 4.
    assert.equal(webThinking.hasAssistantBodyTextLaterInTurn(rewindMessages, 1), true);
    assert.equal(webThinking.hasAssistantToolLaterInTurn(rewindMessages, 1), true);
    assert.equal(webThinking.shouldCollapseThinkingDuringToolPreview(rewindMessages, 1), true);
    assert.equal(webThinking.hasAssistantToolInCurrentTurn(rewindMessages, 5), false);
    assert.equal(webThinking.hasAssistantBodyTextLaterInTurn(rewindMessages, 5), false);

    // 3. Placeholder suppressed while adjacent tool is shimmering, shown after tool completes.
    const shimmeringToolMessages = [
      { id: 1, role: "user", content: "search", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "t1",
          toolName: "search_files",
          phase: "preview",
          headline: "Searching",
          detailLines: [],
        },
      },
      { id: 3, role: "assistant", content: "", pending: true },
    ];
    assert.equal(
      webThinking.shouldShowAssistantThinkingCollapsible(
        shimmeringToolMessages[2],
        thinkingPlaceholder,
        shimmeringToolMessages,
        2,
      ),
      false,
    );
    assert.equal(
      webThinking.isAssistantReasoningLive(
        shimmeringToolMessages[2],
        thinkingPlaceholder,
        shimmeringToolMessages,
        2,
      ),
      false,
    );

    const completedToolMessages = [
      { id: 1, role: "user", content: "search", pending: false },
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "t1",
          toolName: "search_files",
          phase: "succeeded",
          headline: "Searched",
          detailLines: [],
        },
      },
      { id: 3, role: "assistant", content: "", pending: true },
    ];
    assert.equal(
      webThinking.shouldShowAssistantThinkingCollapsible(
        completedToolMessages[2],
        thinkingPlaceholder,
        completedToolMessages,
        2,
      ),
      true,
    );
    assert.equal(
      webThinking.isAssistantReasoningLive(
        completedToolMessages[2],
        thinkingPlaceholder,
        completedToolMessages,
        2,
      ),
      true,
    );
  });

  test("subagent display classifies status lines, spinners, emoticons, and assistant prose accurately", () => {
    const cases = [
      {
        text: undefined,
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "",
        stripped: "",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "| Thinking…",
        stripped: "Thinking…",
        genericThinking: true,
        genericCompaction: false,
        statusSurface: true,
        parsedStatus: undefined,
      },
      {
        text: "/ Compacting…",
        stripped: "Compacting…",
        genericThinking: false,
        genericCompaction: true,
        statusSurface: true,
        parsedStatus: undefined,
      },
      {
        text: "| Review auth: Running",
        stripped: "Review auth: Running",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: true,
        parsedStatus: "Review auth: Running",
      },
      {
        text: "- Audit code: Awaiting approval",
        stripped: "Audit code: Awaiting approval",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: true,
        parsedStatus: "Audit code: Awaiting approval",
      },
      {
        text: "Check API: The user wants a short summary",
        stripped: "Check API: The user wants a short summary",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: true,
        parsedStatus: "Check API: The user wants a short summary",
      },
      {
        text: "Check API: Done",
        stripped: "Check API: Done",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: true,
        parsedStatus: "Check API: Done",
      },
      {
        text: "All set :) what next?",
        stripped: "All set :) what next?",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "**Bold summary**: Running",
        stripped: "**Bold summary**: Running",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "# Heading: Running",
        stripped: "# Heading: Running",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "Line 1\nTask: Running",
        stripped: "Line 1\nTask: Running",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "子智能体已完成，输出如下：**结果**",
        stripped: "子智能体已完成，输出如下：**结果**",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
      {
        text: "你是想让我：删除目录",
        stripped: "你是想让我：删除目录",
        genericThinking: false,
        genericCompaction: false,
        statusSurface: false,
        parsedStatus: undefined,
      },
    ];

    for (const c of cases) {
      if (c.text !== undefined) {
        assert.equal(webSubagent.stripSubagentSpinnerPrefix(c.text), c.stripped, c.text);
      }
      assert.equal(
        webSubagent.isGenericPendingThinkingStatusText(c.text),
        c.genericThinking,
        `thinking:${c.text}`,
      );
      assert.equal(
        webSubagent.isGenericPendingCompactionStatusText(c.text),
        c.genericCompaction,
        `compaction:${c.text}`,
      );
      assert.equal(
        webSubagent.isSubagentStatusSurfaceText(c.text),
        c.statusSurface,
        `surface:${c.text}`,
      );
      assert.equal(
        webSubagent.parsePendingSubagentStatusText(c.text),
        c.parsedStatus,
        `parsed:${c.text}`,
      );
    }

    assert.equal(
      webSubagent.isSubagentStatusSurfaceMessage({
        id: 1,
        role: "assistant",
        content: "| Review auth: Running",
        pending: true,
      }),
      true,
    );
    assert.equal(
      webSubagent.isSubagentStatusSurfaceMessage({
        id: 2,
        role: "assistant",
        content: "| Review auth: Running",
        pending: false,
        tool: {
          toolCallId: "t1",
          toolName: "subagent",
          phase: "running",
          headline: "Subagent",
          detailLines: [],
        },
      }),
      false,
    );

    const pendingAuxCases = [
      [undefined, false],
      [{ kind: "thinking", statusText: "| Thinking…" }, true],
      [{ kind: "compacting", statusText: "/ Compacting…" }, true],
      [{ kind: "thinking", statusText: "| Review auth: Running" }, false],
      [{ kind: "tool", statusText: "| Running tool" }, false],
    ];
    for (const [aux, expected] of pendingAuxCases) {
      assert.equal(webSubagent.isLivePendingReasoningAux(aux), expected);
    }
  });
});
