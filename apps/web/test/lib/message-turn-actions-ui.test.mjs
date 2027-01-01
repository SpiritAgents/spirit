import assert from "node:assert/strict";
import { test } from "vitest";

import {
  assistantTurnStartIndexForRenderItem,
  buildConversationTurnIndex,
  findLastAssistantBodyTextIndexInTurn,
  findLastAssistantTurnActionsListIndex,
  hasLaterAssistantMessagesInTurn,
  isAssistantReasoningLiveWithTurnIndex,
  isMessageInActiveStreamingTurn,
  assistantTurnStartIndex,
  messageShowsAssistantTurnActions,
  resolveTurnActionsToolbarHostIndex,
  shouldShowAssistantThinkingCollapsibleWithTurnIndex,
} from "../../src/lib/message-turn-actions-ui.ts";
import { buildConversationRenderItems } from "../../src/lib/conversation-process-groups.ts";
import {
  hasAssistantBodyTextLaterInTurn,
  hasAssistantToolLaterInTurn,
  isAssistantReasoningLive,
  shouldCollapseThinkingDuringToolPreview,
  shouldShowAssistantThinkingCollapsible,
} from "../../src/lib/conversation-thinking-ui.ts";
import {
  canCopyAssistantTurn,
  formatAssistantTurnCopyText,
} from "../../src/lib/message-turn-copy.ts";

test("messageShowsAssistantTurnActions only allows the last assistant body in a turn", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 2, role: "assistant", content: "First answer.", pending: false },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "glob", phase: "succeeded", headline: "Matched", detailLines: [] },
    },
    { id: 4, role: "assistant", content: "Second answer.", pending: false },
  ];

  assert.equal(messageShowsAssistantTurnActions(messages[1], messages, 1), false);
  assert.equal(messageShowsAssistantTurnActions(messages[3], messages, 3), true);
  assert.equal(findLastAssistantBodyTextIndexInTurn(messages, 1), 3);
  assert.equal(findLastAssistantTurnActionsListIndex(messages), 3);
});

test("messageShowsAssistantTurnActions hides body when tools still follow in turn", () => {
  const messages = [
    { id: 1, role: "user", content: "go", pending: false },
    { id: 2, role: "assistant", content: "Let me explore the repo.", pending: false },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "list_dir", phase: "succeeded", headline: "Listed", detailLines: [] },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "next step" },
    },
  ];

  assert.equal(messageShowsAssistantTurnActions(messages[1], messages, 1), false);
  assert.equal(findLastAssistantTurnActionsListIndex(messages), null);
});

test("isMessageInActiveStreamingTurn scopes busy suppression to the active turn only", () => {
  const messages = [
    { id: 1, role: "user", content: "first", pending: false },
    { id: 2, role: "assistant", content: "Done from turn one.", pending: false },
    { id: 3, role: "user", content: "second", pending: false },
    { id: 4, role: "assistant", content: "Streaming...", pending: true },
  ];

  assert.equal(isMessageInActiveStreamingTurn(messages, 1, true), false);
  assert.equal(isMessageInActiveStreamingTurn(messages, 3, true), true);
  assert.equal(isMessageInActiveStreamingTurn(messages, 3, false), false);
});

test("resolveTurnActionsToolbarHostIndex uses continuable thinking row after abort", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      canContinue: true,
      aux: { thinking: "plan" },
    },
  ];

  assert.equal(resolveTurnActionsToolbarHostIndex(messages), 1);
  assert.equal(findLastAssistantTurnActionsListIndex(messages), null);
});

test("buildConversationTurnIndex matches linear helpers across multi-turn, tool-only, thinking, and streaming edge cases", () => {
  const scenarios = [
    { name: "empty", messages: [], isBusy: false, pendingAux: undefined },
    {
      name: "leading assistant before user",
      messages: [
        { id: 1, role: "assistant", content: "Welcome", pending: false },
        { id: 2, role: "user", content: "Hi", pending: false },
        { id: 3, role: "assistant", content: "Hello", pending: false },
      ],
      isBusy: false,
      pendingAux: undefined,
    },
    {
      name: "multi-turn with thinking, tools, compaction, subagent status, and streaming tail",
      messages: [
        { id: 1, role: "user", content: "Turn 1", pending: false },
        { id: 2, role: "assistant", content: "", pending: false, aux: { thinking: "plan 1" } },
        {
          id: 3,
          role: "assistant",
          content: "",
          pending: false,
          tool: { toolName: "read_file", phase: "succeeded", headline: "Read", detailLines: [] },
        },
        { id: 4, role: "assistant", content: "First body", pending: false },
        {
          id: 5,
          role: "assistant",
          content: "",
          pending: false,
          tool: { toolName: "edit_file", phase: "succeeded", headline: "Edit", detailLines: [] },
        },
        { id: 6, role: "assistant", content: "Final body 1", pending: false },
        { id: 7, role: "user", content: "Turn 2 tool-only", pending: false },
        {
          id: 8,
          role: "assistant",
          content: "",
          pending: false,
          tool: { toolName: "glob", phase: "succeeded", headline: "Matched", detailLines: [] },
        },
        { id: 9, role: "user", content: "Turn 3 compaction-only", pending: false },
        {
          id: 10,
          role: "assistant",
          content: "",
          pending: false,
          aux: { compaction: "Compacted earlier turns" },
        },
        { id: 11, role: "user", content: "Turn 4 empty-aux", pending: false },
        {
          id: 12,
          role: "assistant",
          content: "",
          pending: false,
          aux: { thinking: "only thought" },
        },
        {
          id: 13,
          role: "user",
          content: "Turn 5 streaming with live tool + thinking",
          pending: false,
        },
        {
          id: 14,
          role: "assistant",
          content: "",
          pending: false,
          aux: { thinking: "pre-tool thought" },
        },
        {
          id: 15,
          role: "assistant",
          content: "",
          pending: false,
          tool: { toolName: "shell", phase: "running", headline: "Running", detailLines: [] },
        },
        { id: 16, role: "assistant", content: "", pending: true },
      ],
      isBusy: true,
      pendingAux: { kind: "thinking" },
    },
    {
      name: "abort and continue standalone thought followed by live reasoning without tools",
      messages: [
        { id: 1, role: "user", content: "Think twice", pending: false },
        {
          id: 2,
          role: "assistant",
          content: "",
          pending: false,
          canContinue: true,
          aux: { thinking: "first thought" },
        },
        {
          id: 3,
          role: "assistant",
          content: "",
          pending: true,
          aux: { thinking: "second streaming thought" },
        },
      ],
      isBusy: true,
      pendingAux: { kind: "thinking" },
    },
    {
      name: "pending thinking before later body text and generic placeholder text",
      messages: [
        { id: 1, role: "user", content: "Answer", pending: false },
        { id: 2, role: "assistant", content: "", pending: true, aux: { thinking: "Thinking..." } },
        { id: 3, role: "assistant", content: "", pending: true, aux: { thinking: "real thought" } },
        {
          id: 4,
          role: "assistant",
          content: "Same text",
          pending: false,
          aux: { thinking: "Same text" },
        },
        { id: 5, role: "assistant", content: "", pending: true },
      ],
      isBusy: true,
      pendingAux: { kind: "thinking", detailText: undefined },
    },
  ];

  for (const scenario of scenarios) {
    const { messages, isBusy, pendingAux } = scenario;
    const turnIndex = buildConversationTurnIndex(messages);
    const renderItems = buildConversationRenderItems(messages, "main", {
      isBusy,
      pendingAuxKind: pendingAux?.kind,
    });

    assert.equal(
      turnIndex.lastTurnActionsListIndex,
      findLastAssistantTurnActionsListIndex(messages),
      `${scenario.name}: lastTurnActionsListIndex`,
    );
    assert.equal(
      resolveTurnActionsToolbarHostIndex(messages, renderItems, turnIndex),
      resolveTurnActionsToolbarHostIndex(messages, renderItems),
      `${scenario.name}: resolveTurnActionsToolbarHostIndex`,
    );

    for (const item of renderItems) {
      assert.equal(
        assistantTurnStartIndexForRenderItem(item, messages, turnIndex),
        assistantTurnStartIndexForRenderItem(item, messages),
        `${scenario.name}: assistantTurnStartIndexForRenderItem`,
      );
    }

    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      assert.equal(
        turnIndex.turnStartByIndex[i],
        assistantTurnStartIndex(messages, i),
        `${scenario.name}[${i}]: turnStartByIndex`,
      );
      assert.equal(
        turnIndex.hasLaterAssistantInTurn[i] === 1,
        hasLaterAssistantMessagesInTurn(messages, i),
        `${scenario.name}[${i}]: hasLaterAssistantInTurn`,
      );
      assert.equal(
        turnIndex.hasLaterBodyInTurn[i] === 1,
        hasAssistantBodyTextLaterInTurn(messages, i),
        `${scenario.name}[${i}]: hasLaterBodyInTurn`,
      );
      assert.equal(
        turnIndex.hasLaterToolInTurn[i] === 1,
        hasAssistantToolLaterInTurn(messages, i),
        `${scenario.name}[${i}]: hasLaterToolInTurn`,
      );
      assert.equal(
        turnIndex.hasLaterToolInTurn[i] === 1,
        shouldCollapseThinkingDuringToolPreview(messages, i),
        `${scenario.name}[${i}]: shouldCollapseThinkingDuringToolPreview`,
      );
      assert.equal(
        turnIndex.turnActionsEligible[i] === 1,
        messageShowsAssistantTurnActions(msg, messages, i),
        `${scenario.name}[${i}]: turnActionsEligible`,
      );
      assert.equal(
        isBusy && turnIndex.length > 0 && i > turnIndex.activeTurnStart,
        isMessageInActiveStreamingTurn(messages, i, isBusy),
        `${scenario.name}[${i}]: inActiveStreamingTurn`,
      );
      assert.equal(
        turnIndex.canCopyTurnByIndex[i] === 1,
        canCopyAssistantTurn(messages, i),
        `${scenario.name}[${i}]: canCopyTurn`,
      );
      assert.equal(
        isAssistantReasoningLiveWithTurnIndex(msg, pendingAux, turnIndex, i),
        isAssistantReasoningLive(msg, pendingAux, messages, i),
        `${scenario.name}[${i}]: isAssistantReasoningLive`,
      );
      assert.equal(
        shouldShowAssistantThinkingCollapsibleWithTurnIndex(
          msg,
          pendingAux,
          messages,
          turnIndex,
          i,
        ),
        shouldShowAssistantThinkingCollapsible(msg, pendingAux, messages, i),
        `${scenario.name}[${i}]: shouldShowAssistantThinkingCollapsible`,
      );
    }
  }
});

test("tool-only turns skip hidden and empty summaries when deciding whether to allow copy", () => {
  const tool = { toolName: "custom", phase: "succeeded", headline: " ", detailLines: [] };
  const messages = [
    { id: 1, role: "user", content: "First" },
    { id: 2, role: "assistant", content: "", tool },
    {
      id: 3,
      role: "assistant",
      content: "",
      tool: { ...tool, headline: "Done", taskNotification: {} },
    },
    { id: 4, role: "user", content: "Second" },
    { id: 5, role: "assistant", content: "", tool },
    { id: 6, role: "assistant", content: "", tool: { ...tool, resultDetail: "Result" } },
  ];

  const index = buildConversationTurnIndex(messages);
  assert.deepEqual([...index.canCopyTurnByIndex], [0, 0, 0, 1, 1, 1]);
  assert.equal(canCopyAssistantTurn(messages, 1), false);
  assert.equal(canCopyAssistantTurn(messages, 4), true);
});

test("manual compactions each own a toolbar, copy range and fork anchor", () => {
  const messages = [
    { id: 1, role: "user", content: "Check", pending: false },
    { id: 2, role: "assistant", content: "Done", pending: false },
    ...["First summary", "Second summary"].map((compaction, i) => ({
      id: 3 + i,
      role: "assistant",
      content: "",
      aux: { compaction, manualCompaction: true },
      pending: false,
    })),
  ];
  const index = buildConversationTurnIndex(messages);
  assert.deepEqual([...index.turnActionsEligible], [0, 1, 1, 1]);
  assert.deepEqual([...index.turnStartByIndex], [0, 0, 2, 3]);
  assert.deepEqual([...index.forkAnchorByIndex], [-1, 1, 2, 3]);
  assert.equal(resolveTurnActionsToolbarHostIndex(messages), 3);
  assert.equal(formatAssistantTurnCopyText(messages, 1), "Done");
  assert.equal(formatAssistantTurnCopyText(messages, 2), "First summary");
  assert.equal(formatAssistantTurnCopyText(messages, 3), "Second summary");
  assert.ok(
    buildConversationRenderItems(messages, "main", { isBusy: false }).every(
      (item) => item.kind === "message",
    ),
  );
});

test("actions move from the final answer to its trailing background summary", () => {
  const messages = [
    { id: 1, role: "user", content: "Check", pending: false },
    { id: 2, role: "assistant", content: "Done", pending: false },
    { id: 3, role: "assistant", content: "", aux: { compaction: "Checked files" }, pending: false },
  ];
  const index = buildConversationTurnIndex(messages);
  assert.deepEqual([...index.turnActionsEligible], [0, 0, 1]);
  assert.equal(index.lastTurnActionsListIndex, 2);
  assert.equal(findLastAssistantTurnActionsListIndex(messages), 2);
});

test("hidden deliveries keep the toolbar and copied turn on the visible answer", () => {
  const messages = [
    { role: "user", content: "Prompt" },
    { role: "assistant", content: "Starting" },
    { role: "user", sender: { kind: "internal" }, content: "Private update" },
    { role: "assistant", content: "Done" },
    {
      role: "assistant",
      content: "",
      tool: { taskNotification: {}, toolName: "execute", phase: "succeeded" },
    },
  ];
  const index = buildConversationTurnIndex(messages);
  assert.equal(index.lastTurnActionsListIndex, 3);
  assert.equal(index.turnStartByIndex[3], 0);
  assert.equal(findLastAssistantTurnActionsListIndex(messages), 3);
  assert.equal(formatAssistantTurnCopyText(messages, 3), "Starting\n\nDone");
});
