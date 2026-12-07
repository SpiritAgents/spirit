import assert from "node:assert/strict";
import { test } from "vitest";

import { normalizeTimelineSnapshotForPersistence } from "../../../../packages/sessions/dist/host/chat-schema.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";
import { DesktopRuntimeEventOrchestrator } from "../../../../packages/sessions/dist/host/runtime-event-orchestrator.js";
import {
  buildArchiveAssistantAuxFromConversation,
  restoreStoredSessionState,
} from "../../../../packages/sessions/dist/host/sessions.js";
import { buildStoredSessionDocument } from "./stored-session-fixture.mjs";

test("buildArchiveAssistantAuxFromConversation persists finishTaskNotice", () => {
  const messages = [
    { id: 1, role: "user", content: "hello", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "hi there",
      pending: false,
      aux: { finishTaskNotice: "Task completed: greeted." },
    },
  ];

  assert.deepEqual(buildArchiveAssistantAuxFromConversation(messages), [
    {
      messageIndex: 1,
      finishTaskNotice: "Task completed: greeted.",
    },
  ]);
});

test("restoreStoredSessionState restores finishTaskNotice from the stored timeline", () => {
  const { messages: restored } = restoreStoredSessionState(
    buildStoredSessionDocument({
      desktopMessageTimeline: [
        {
          turnId: 1,
          createdOrder: 1,
          userRow: {
            rowId: "row-user",
            messageId: 1,
            turnId: 1,
            kind: "user",
            createdOrder: 0,
            content: "hello",
            pending: false,
          },
          segments: [
            {
              segmentId: 1,
              turnId: 1,
              kind: "initial",
              status: "completed",
              createdOrder: 1,
              rows: [
                {
                  rowId: "row-assistant",
                  messageId: 2,
                  turnId: 1,
                  segmentId: 1,
                  kind: "assistant-text",
                  section: "after-tools",
                  createdOrder: 2,
                  content: "hi there",
                  pending: false,
                  aux: { finishTaskNotice: "Task completed: greeted." },
                },
              ],
            },
          ],
        },
      ],
    }),
  );

  assert.equal(restored[1]?.aux?.finishTaskNotice, "Task completed: greeted.");
});

test("inner finish_task notice persists through stored timeline reload without a finish_task tool row", () => {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  const orchestrator = new DesktopRuntimeEventOrchestrator({
    runtime: () => ({ isBusy: () => true, takeCompletedTurnResult: () => undefined }),
    messageTimeline: () => timeline,
    clearCurrentTurnSkills: () => {},
    setLastRuntimeError: () => {},
    refreshArchiveFromRuntime: () => {},
    dispatchExtensionEvent: () => {},
  });

  timeline.beginUserTurn("run loop task");
  orchestrator.applyRuntimeHostEvents([
    { kind: "begin-assistant-response" },
    {
      kind: "tool-call-started",
      toolCallId: "exec-1",
      toolName: "execute",
      request: {
        name: "execute",
        code: 'await tools.finish_task({ summary: "all checks green" })',
      },
    },
    {
      kind: "tool-call-started",
      toolCallId: "exec-1#cm1",
      toolName: "finish_task",
      request: { name: "finish_task", summary: "all checks green" },
      parentToolCallId: "exec-1",
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec-1#cm1",
        toolName: "finish_task",
        request: { name: "finish_task", summary: "all checks green" },
        output: "all checks green",
        failed: false,
      },
    },
    {
      kind: "tool-execution-finished",
      execution: {
        toolCallId: "exec-1",
        toolName: "execute",
        request: {
          name: "execute",
          code: 'await tools.finish_task({ summary: "all checks green" })',
        },
        output: "ok",
        failed: false,
      },
    },
  ]);

  const { messages: restored } = restoreStoredSessionState(
    buildStoredSessionDocument({
      desktopMessageTimeline: normalizeTimelineSnapshotForPersistence(timeline.snapshot()),
    }),
  );

  assert.equal(
    restored.some((message) => message.tool?.toolName === "finish_task"),
    false,
  );
  const finishRow = restored.find((message) => message.aux?.finishTaskNotice);
  assert.equal(finishRow?.aux?.finishTaskNotice, "Task completed: all checks green.");
});
