import assert from "node:assert/strict";
import { test } from "vitest";

import { normalizeTimelineSnapshotForPersistence } from "../../../../packages/sessions/dist/host/chat-schema.js";
import { DesktopMessageTimeline } from "../../../../packages/sessions/dist/host/message-timeline.js";
import {
  buildArchiveMessagesFromConversation,
  buildSessionClientState,
  restoreStoredSessionState,
  sessionListActivityFromBundle,
  storedSessionListItem,
} from "../../../../packages/sessions/dist/host/sessions.js";
import { sessionBundleFromRestored } from "../../../../packages/sessions/dist/host/session-bundle.js";
import {
  FIXTURE_SESSION_ID,
  buildStoredSessionDocument,
  buildTimelineFromUserMessage,
} from "./stored-session-fixture.mjs";

function timelineFactory() {
  let nextMessageId = 2;
  const options = {
    allocateMessageId: () => nextMessageId++,
    reserveMessageId: (messageId) => {
      if (messageId >= nextMessageId) nextMessageId = messageId + 1;
    },
  };
  return (messages, snapshot) =>
    snapshot
      ? DesktopMessageTimeline.fromSnapshot(snapshot, options)
      : DesktopMessageTimeline.fromMessages(messages, options);
}

test("restoreStoredSessionState hydrates messages from the stored timeline under the session ID", () => {
  const restored = restoreStoredSessionState(
    buildStoredSessionDocument({
      userContent: "Inspect this file",
      rewindableMessageIds: [1],
    }),
  );

  assert.deepEqual(restored.activeSession, {
    filePath: FIXTURE_SESSION_ID,
    displayName: "Inspect this file",
    kind: "stored",
  });
  assert.equal(restored.messages.length, 1);
  assert.equal(restored.messages[0].content, "Inspect this file");
  assert.equal(restored.desktopMessageTimeline?.length, 1);
  assert.deepEqual(restored.rewindableMessageIds, [1]);
  assert.equal(restored.workLocation, "local");
  assert.equal("worktreePath" in restored, false);
  assert.equal("pinnedAtUnixMs" in restored, false);
});

test("client state round-trips through a stored session", () => {
  const contextUsage = { inputTokens: 1200, contextLength: 128000, percent: 1 };
  const queuedUserTurns = [{ id: "queued-1", text: "next", createdAtUnixMs: 5 }];
  const restored = restoreStoredSessionState(
    buildStoredSessionDocument({
      kind: "side-chat",
      pinnedAtUnixMs: 1735689600000,
      clientState: { contextUsage, queuedUserTurns, paneId: "pane-a" },
    }),
  );
  assert.deepEqual(restored.contextUsage, contextUsage);
  assert.equal(restored.pinnedAtUnixMs, 1735689600000);
  assert.equal(restored.sessionKind, "side-chat");
  assert.equal(restored.paneId, "pane-a");

  const bundle = sessionBundleFromRestored("D:/Spirit/repo", restored, timelineFactory());
  assert.equal(bundle.id, FIXTURE_SESSION_ID);
  assert.equal(bundle.draft, false);
  assert.equal(bundle.storedInDaemon, true);
  assert.equal(bundle.sessionKind, "side-chat");
  const clientState = buildSessionClientState(bundle);
  assert.deepEqual(clientState.contextUsage, contextUsage);
  assert.equal(clientState.paneId, "pane-a");
  assert.deepEqual(
    clientState.queuedUserTurns.map((turn) => turn.text),
    ["next"],
  );
});

test("worktree location survives storage and bundle restoration", () => {
  const restored = restoreStoredSessionState(
    buildStoredSessionDocument({
      workspaceRoot: "D:/Spirit/.worktrees/continuation",
      workLocation: "worktree",
      worktreePath: "D:/Spirit/.worktrees/continuation",
      worktreeBranch: "spirit/subagent-continuation",
    }),
  );
  assert.equal(restored.workLocation, "worktree");

  const bundle = sessionBundleFromRestored(
    "D:/Spirit/.worktrees/continuation",
    restored,
    timelineFactory(),
  );
  assert.equal(bundle.workLocation, "worktree");
  assert.equal(bundle.worktreePath, "D:/Spirit/.worktrees/continuation");
  assert.equal(bundle.worktreeBranch, "spirit/subagent-continuation");
});

test("storedSessionListItem lists a session under its ID", () => {
  assert.deepEqual(
    storedSessionListItem({
      sessionId: FIXTURE_SESSION_ID,
      kind: "default",
      displayName: "Listed",
      workspaceRoot: "D:/Spirit/repo",
      gitBranch: "main",
      modifiedAtUnixMs: 7,
      transcriptPath: "D:/Spirit/data/sessions/x/transcript.jsonl",
    }),
    {
      path: FIXTURE_SESSION_ID,
      sessionId: FIXTURE_SESSION_ID,
      displayName: "Listed",
      modifiedAtUnixMs: 7,
      workspaceRoot: "D:/Spirit/repo",
      gitBranch: "main",
      transcriptPath: "D:/Spirit/data/sessions/x/transcript.jsonl",
    },
  );
});

test("sessionListActivityFromBundle maps runtime busy states", () => {
  assert.deepEqual(sessionListActivityFromBundle(undefined), {});

  assert.deepEqual(
    sessionListActivityFromBundle({
      runtime: {
        isBusy: () => true,
        hasPendingApproval() {
          return true;
        },
        hasPendingQuestions() {
          return false;
        },
      },
    }),
    { isBusy: true, isBlocked: true },
  );

  assert.deepEqual(
    sessionListActivityFromBundle({
      runtime: {
        isBusy: () => true,
        hasPendingApproval() {
          return false;
        },
        hasPendingQuestions() {
          return false;
        },
      },
    }),
    { isBusy: true },
  );
});

test("normalizeTimelineSnapshotForPersistence omits empty assistant content", () => {
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn("hello");
  timeline.beginAssistantSegment("initial");
  timeline.finalizeThinkingSegment("hidden reasoning");
  timeline.appendAssistantTextChunk("visible answer");
  timeline.completeActiveAssistantSegment();

  const fromConversation = normalizeTimelineSnapshotForPersistence(timeline.snapshot());
  const thinkingRow = fromConversation[0].segments[0].rows.find(
    (row) => row.kind === "assistant-thinking",
  );
  const textRow = fromConversation[0].segments[0].rows.find((row) => row.kind === "assistant-text");
  assert.equal("content" in thinkingRow, false);
  assert.equal(textRow.content, "visible answer");
  assert.equal(buildTimelineFromUserMessage("hello")[0].userRow.content, "hello");
});

test("beginUserTurn chipNavigateMeta survives snapshot restore", () => {
  const chipNavigateMeta = [{ kind: "workspaceFile", sourceTabId: "tab-files-1" }];
  let nextMessageId = 1;
  const timeline = new DesktopMessageTimeline({
    allocateMessageId: () => nextMessageId++,
  });
  timeline.beginUserTurn("see file", { chipNavigateMeta });
  const persisted = normalizeTimelineSnapshotForPersistence(timeline.snapshot());
  const restored = restoreStoredSessionState(
    buildStoredSessionDocument({ desktopMessageTimeline: persisted }),
  );
  assert.deepEqual(restored.messages[0].chipNavigateMeta, chipNavigateMeta);
});

test("archive projection omits chipNavigateMeta", () => {
  const archive = buildArchiveMessagesFromConversation([
    {
      id: 1,
      role: "user",
      content: "hello",
      pending: false,
      chipNavigateMeta: [{ kind: "workspaceFile", sourceTabId: "tab-a" }],
    },
  ]);
  assert.deepEqual(archive, [{ role: "user", content: "hello" }]);
});
