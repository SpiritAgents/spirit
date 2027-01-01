import assert from "node:assert/strict";
import { test } from "vitest";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import {
  ChatSessionSchemaError,
  normalizeTimelineSnapshotForPersistence,
} from "../src/host/chat-schema.js";
import {
  DesktopMessageTimeline,
  type DesktopTimelineTurnSnapshot,
} from "../src/host/message-timeline.js";
import { registerStoredSessionBundle } from "../src/host/session-activation.js";
import {
  nextMessageIdFromMessages,
  sessionBundleFromRestored,
} from "../src/host/session-bundle.js";
import { SessionRegistry } from "../src/host/session-registry.js";
import { buildSessionClientState, restoreStoredSessionState } from "../src/host/sessions.js";
import { FIXTURE_SESSION_ID, buildStoredSessionDocument } from "./stored-session-fixture.js";

function timelineFactory() {
  let nextMessageId = 2;
  const options = {
    allocateMessageId: () => nextMessageId++,
    reserveMessageId: (messageId: number) => {
      if (messageId >= nextMessageId) nextMessageId = messageId + 1;
    },
  };
  return (messages: ConversationMessageSnapshot[], snapshot?: DesktopTimelineTurnSnapshot[]) =>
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
    sessionId: FIXTURE_SESSION_ID,
    displayName: "Inspect this file",
  });
  assert.equal(restored.messages.length, 1);
  assert.equal(restored.messages[0]?.content, "Inspect this file");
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
    clientState.queuedUserTurns?.map((turn) => turn.text),
    ["next"],
  );
});

test("long histories reserve the highest message ID even when it precedes the last row", () => {
  const messages = Array.from({ length: 150_000 }, (_, index): ConversationMessageSnapshot => ({
    id: index + 1,
    role: "user",
    content: "Request",
    pending: false,
  }));
  messages[0]!.id = 200_000;
  assert.equal(nextMessageIdFromMessages(messages), 200_001);
});

test("reopening a stored timeline reserves out-of-order IDs and isolates each live timeline", () => {
  const original = timelineFactory()([]);
  original.beginUserTurn("Inspect");
  original.beginAssistantSegment();
  original.appendAssistantTextChunk("Done");
  original.completeActiveAssistantSegment();
  const turns = normalizeTimelineSnapshotForPersistence(original.snapshot());
  turns[0]!.userRow!.messageId = 80;
  const document = buildStoredSessionDocument({ desktopMessageTimeline: turns });
  const registry = new SessionRegistry();
  const open = () =>
    registerStoredSessionBundle(registry, document.workspaceRoot, document, timelineFactory());

  const first = open();
  assert.equal(first.messageIdCounter, 81);
  assert.equal(first.messageTimeline.beginUserTurn("Continue").id, 81);
  const second = open();
  assert.deepEqual(
    second.messages.map((message) => message.content),
    ["Inspect", "Done"],
  );
  assert.equal(second.messageTimeline.beginUserTurn("Retry").id, 81);
  assert.equal(first.messageTimeline.toMessages().at(-1)?.content, "Continue");

  turns[0]!.userRow!.pending = true;
  assert.throws(open, ChatSessionSchemaError);
  assert.equal(registry.get(document.sessionId), second);
});

test("registration uses projected messages until a timeline is available", () => {
  const document = buildStoredSessionDocument({
    desktopMessageTimeline: [],
    projectedMessages: [{ id: 42, role: "user", content: "Offline", pending: false }],
  });
  const bundle = registerStoredSessionBundle(
    new SessionRegistry(),
    document.workspaceRoot,
    document,
    timelineFactory(),
  );
  assert.equal(bundle.messageTimeline.toMessages()[0]?.content, "Offline");
  assert.equal(bundle.messageTimeline.beginAssistantSegment().id, 43);
  assert.equal(bundle.initialTimelineRevision, undefined);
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
