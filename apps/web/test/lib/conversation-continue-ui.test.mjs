import assert from "node:assert/strict";
import { test } from "vitest";

import {
  resolveTurnContinuePresentation,
  shouldShowContinueToolbarOnProcessGroup,
} from "../../src/lib/conversation-continue-ui.ts";
import { buildConversationRenderItems } from "../../src/lib/conversation-process-groups.ts";
import { reconcileConversationHistory } from "../../src/lib/conversation-history.ts";

test("Continue targets a hidden replay by its host id at the last visible execution", () => {
  const execute = {
    id: 2,
    role: "assistant",
    content: "",
    pending: false,
    tool: {
      toolName: "execute",
      toolCallId: "exec-1",
      phase: "failed",
      headline: "Execute",
      detailLines: [],
    },
  };
  const user = { id: 1, role: "user", content: "Run", pending: false };
  const replay = { ...execute, id: 6, canContinue: true };
  const raw = [
    user,
    execute,
    { ...execute, id: 3, canContinue: true },
    { ...user, id: 4 },
    { ...execute, id: 5 },
    replay,
  ];
  const messages = reconcileConversationHistory(raw);
  const items = buildConversationRenderItems(messages, "main");
  assert.deepEqual(
    messages.map((message) => message.id),
    [1, 2, 4, 5],
  );
  const resolved = resolveTurnContinuePresentation(messages, items, raw);
  assert.equal(resolved?.continuableMessage, replay);
  assert.equal(resolved.showContinueAtIndex, 3);
  assert.equal(resolveTurnContinuePresentation(messages, items, raw.slice(0, -1)), undefined);
});

test("resolveTurnContinuePresentation anchors Continue on last assistant row when tools follow thinking", () => {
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
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "read_file", phase: "running", headline: "x", detailLines: [] },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "glob", phase: "preview", headline: "y", detailLines: [] },
    },
  ];
  const resolved = resolveTurnContinuePresentation(messages);
  assert.ok(resolved);
  assert.equal(resolved.continuableMessage.id, 2);
  assert.equal(resolved.showContinueAtIndex, 3);
});

test("resolveTurnContinuePresentation anchors Continue on last row when timeline rows share message id", () => {
  const messages = [
    { id: 1, role: "user", content: "hi", pending: false },
    { id: 1, role: "assistant", content: "", pending: false, aux: { thinking: "plan" } },
    {
      id: 1,
      role: "assistant",
      content: "",
      pending: false,
      canContinue: true,
      tool: { toolName: "shell", phase: "failed", headline: "x", detailLines: [] },
    },
  ];
  const resolved = resolveTurnContinuePresentation(messages);
  assert.ok(resolved);
  assert.equal(resolved.showContinueAtIndex, 2);
});

test("resolveTurnContinuePresentation keeps Continue on last assistant body when present", () => {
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
    { id: 3, role: "assistant", content: "Partial answer.", pending: false, canContinue: true },
  ];
  const resolved = resolveTurnContinuePresentation(messages);
  assert.ok(resolved);
  assert.equal(resolved.showContinueAtIndex, 2);
});

test("shouldShowContinueToolbarOnProcessGroup when continuable thinking is sealed in a process card", () => {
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
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: { toolName: "glob", phase: "running", headline: "x", detailLines: [] },
    },
  ];
  const turnContinue = resolveTurnContinuePresentation(messages);
  assert.ok(turnContinue);
  assert.equal(shouldShowContinueToolbarOnProcessGroup([1, 2], turnContinue, false, false), true);
});

test("aborted Code Mode run after intro body text anchors Continue on the trailing process group", () => {
  const messages = [
    { id: 1, role: "user", content: "Inspect the codebase", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "I will check the files first.",
      pending: false,
      canContinue: true,
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "execute",
        toolCallId: "exec-1",
        phase: "failed",
        headline: "Execute",
        detailLines: [],
      },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "read_file",
        toolCallId: "exec-1#cm1",
        parentToolCallId: "exec-1",
        phase: "succeeded",
        headline: "Read",
        detailLines: [],
      },
    },
  ];
  const renderItems = buildConversationRenderItems(messages, "main");
  const trailingGroup = renderItems[renderItems.length - 1];
  assert.equal(trailingGroup?.kind, "process-group");
  if (trailingGroup?.kind !== "process-group") {
    return;
  }
  assert.equal(trailingGroup.sealed, false);

  const turnContinue = resolveTurnContinuePresentation(messages, renderItems);
  assert.ok(turnContinue);
  assert.equal(turnContinue.continuableMessage.id, 2);
  assert.equal(turnContinue.showContinueAtIndex, 3);
  assert.equal(
    shouldShowContinueToolbarOnProcessGroup(
      trailingGroup.messageIndices,
      turnContinue,
      false,
      false,
    ),
    true,
  );
  assert.notEqual(turnContinue.showContinueAtIndex, 1);
});

test("aborted Code Mode turn with trailing hidden inner tool or elided execute anchors Continue to last visible item", () => {
  const messagesWithHiddenTail = [
    { id: 1, role: "user", content: "Run", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      canContinue: true,
      tool: {
        toolName: "execute",
        toolCallId: "exec-1",
        phase: "succeeded",
        headline: "Execute",
        detailLines: [],
      },
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "read_file",
        toolCallId: "exec-1#cm1",
        parentToolCallId: "exec-1",
        phase: "succeeded",
        headline: "Read",
        detailLines: [],
      },
    },
    {
      id: 4,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "todo_write",
        toolCallId: "exec-1#cm2",
        parentToolCallId: "exec-1",
        phase: "succeeded",
        headline: "Update todos",
        detailLines: [],
      },
    },
  ];
  const hiddenTailRenderItems = buildConversationRenderItems(messagesWithHiddenTail, "main");
  const hiddenTailContinue = resolveTurnContinuePresentation(
    messagesWithHiddenTail,
    hiddenTailRenderItems,
  );
  assert.ok(hiddenTailContinue);
  assert.equal(hiddenTailContinue.showContinueAtIndex, 2);
  const groupItem = hiddenTailRenderItems[hiddenTailRenderItems.length - 1];
  assert.equal(groupItem?.kind, "process-group");
  if (groupItem?.kind === "process-group") {
    assert.equal(
      shouldShowContinueToolbarOnProcessGroup(
        groupItem.messageIndices,
        hiddenTailContinue,
        false,
        false,
      ),
      true,
    );
  }

  const messagesWithElidedExecuteTail = [
    { id: 1, role: "user", content: "Run", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "Starting work.",
      pending: false,
      canContinue: true,
    },
    {
      id: 3,
      role: "assistant",
      content: "",
      pending: false,
      tool: {
        toolName: "execute",
        toolCallId: "exec-empty",
        phase: "succeeded",
        headline: "Execute",
        detailLines: [],
        outputExcerpt: "",
      },
    },
  ];
  const elidedTailRenderItems = buildConversationRenderItems(messagesWithElidedExecuteTail, "main");
  const elidedTailContinue = resolveTurnContinuePresentation(
    messagesWithElidedExecuteTail,
    elidedTailRenderItems,
  );
  assert.ok(elidedTailContinue);
  assert.equal(elidedTailContinue.showContinueAtIndex, 1);
});
