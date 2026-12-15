import assert from "node:assert/strict";
import { test } from "vitest";

import { diffLiveSnapshots } from "@spiritagent/api/live-update";
import { applyConversationDelta } from "../../src/lib/live-update.ts";

function message(id, content, extra = {}) {
  return { id, role: "assistant", content, pending: false, ...extra };
}

function snapshot(overrides = {}) {
  const messages = overrides.messages ?? [message(1, "hello")];
  return {
    workspaceRoot: "/tmp/workspace",
    userHomeDirectory: "/tmp/home",
    workspaceBinding: "project",
    availableWorkspaces: [],
    git: { isRepo: true, dirty: false },
    dreams: { settings: { enabled: false } },
    runtimeReady: true,
    config: { activeModel: { providerId: "g", name: "m" }, providers: [], models: [] },
    conversation: {
      revision: 1,
      messages,
      loopEnabled: false,
      approvalLevel: "default",
      pendingImagePaths: [],
      pendingMcpResources: [],
      isBusy: true,
      ...overrides.conversation,
    },
    activeSession: { sessionId: "session-a", displayName: "Session A" },
    ...overrides.top,
  };
}

test("diffLiveSnapshots returns undefined when the session changes", () => {
  const prev = snapshot();
  const next = snapshot({
    top: { activeSession: { sessionId: "session-b", displayName: "Session B" } },
  });
  assert.equal(diffLiveSnapshots(prev, next), undefined);
});

test("diffLiveSnapshots returns undefined on structural top-level changes outside the conversation", () => {
  const prev = snapshot();
  const next = snapshot({ top: { workspaceRoot: "/tmp/other-workspace" } });
  assert.equal(diffLiveSnapshots(prev, next), undefined);
});

test("diffLiveSnapshots piggybacks snapshotRevision, sessionListRevision and git changes without full fallback", () => {
  const prev = snapshot({
    top: {
      snapshotEpoch: "epoch-1",
      snapshotRevision: 1,
      sessionListRevision: 1,
      git: { isRepo: true, dirty: false },
    },
  });
  const next = snapshot({
    top: {
      snapshotEpoch: "epoch-1",
      snapshotRevision: 2,
      sessionListRevision: 2,
      git: { isRepo: true, dirty: true },
    },
    conversation: { revision: 2 },
  });
  const delta = diffLiveSnapshots(prev, next);
  assert.ok(delta);
  assert.equal(delta.snapshotRevision, 2);
  assert.equal(delta.sessionListRevision, 2);
  assert.deepEqual(delta.git, { isRepo: true, dirty: true });
  const applied = applyConversationDelta(prev, delta);
  assert.ok(applied);
  assert.equal(applied.snapshotEpoch, "epoch-1");
  assert.equal(applied.snapshotRevision, 2);
  assert.equal(applied.sessionListRevision, 2);
  assert.deepEqual(applied.git, { isRepo: true, dirty: true });
});

test("diffLiveSnapshots emits append-only tailAppend chunks for streaming text, thinking, and tool output", () => {
  const baseText = "x".repeat(4096);
  const prev = snapshot({
    messages: [
      message(1, "settled user"),
      message(2, baseText, {
        pending: true,
        aux: { thinking: "step 1" },
        tool: {
          toolName: "shell",
          phase: "running",
          headline: "Run",
          detailLines: [],
          outputExcerpt: "line1\n",
        },
      }),
    ],
  });
  const next = snapshot({
    messages: [
      message(1, "settled user"),
      message(2, `${baseText} +chunk`, {
        pending: true,
        aux: { thinking: "step 1 -> step 2" },
        tool: {
          toolName: "shell",
          phase: "running",
          headline: "Run",
          detailLines: [],
          outputExcerpt: "line1\nline2\n",
        },
      }),
    ],
    conversation: { revision: 2 },
  });
  const delta = diffLiveSnapshots(prev, next);
  assert.ok(delta);
  assert.equal(delta.tailMessages.length, 0);
  assert.ok(delta.tailAppend);
  assert.equal(delta.tailAppend.contentDelta, " +chunk");
  assert.equal(delta.tailAppend.thinkingDelta, " -> step 2");
  assert.equal(delta.tailAppend.toolOutputDelta, "line2\n");

  const applied = applyConversationDelta(prev, delta);
  assert.ok(applied);
  assert.equal(applied.conversation.messages[0], prev.conversation.messages[0]);
  assert.deepEqual(applied.conversation, next.conversation);
});

test("diffLiveSnapshots starts the tail at the first changed message", () => {
  const prev = snapshot({ messages: [message(1, "a"), message(2, "b"), message(3, "c")] });
  const next = snapshot({ messages: [message(1, "a"), message(2, "B"), message(3, "c")] });
  const delta = diffLiveSnapshots(prev, next);
  assert.ok(delta);
  assert.equal(delta.fromIndex, 1);
  assert.equal(delta.tailMessages.length, 2);
});

test("applyConversationDelta replaces the tail and preserves prefix identity", () => {
  const prev = snapshot({ messages: [message(1, "hello"), message(2, "partial")] });
  const next = snapshot({
    messages: [message(1, "hello"), message(2, "partial answer")],
    conversation: { revision: 2 },
  });
  const delta = diffLiveSnapshots(prev, next);
  assert.ok(delta);
  const applied = applyConversationDelta(prev, delta);
  assert.ok(applied);
  // Prefix element identity is preserved, so memoized rows do not re-render.
  assert.equal(applied.conversation.messages[0], prev.conversation.messages[0]);
  assert.equal(applied.conversation.messages[1].content, "partial answer");
  assert.equal(applied.conversation.revision, 2);
  // Round-trip: the applied conversation matches the source snapshot.
  assert.deepEqual(applied.conversation, next.conversation);
});

test("applyConversationDelta rejects inapplicable deltas", () => {
  const prev = snapshot();
  const good = diffLiveSnapshots(prev, snapshot({ conversation: { revision: 2 } }));
  assert.ok(good);
  assert.equal(applyConversationDelta(undefined, good), undefined);
  assert.equal(
    applyConversationDelta(
      snapshot({ top: { activeSession: { sessionId: "other", displayName: "Other" } } }),
      good,
    ),
    undefined,
  );
  assert.equal(
    applyConversationDelta(snapshot({ conversation: { revision: 99 } }), good),
    undefined,
  );
  assert.equal(applyConversationDelta(prev, { ...good, fromIndex: 5, totalCount: 6 }), undefined);
  assert.equal(
    applyConversationDelta(prev, { ...good, tailMessages: [message(9, "x")] }),
    undefined,
  );
});

function withPane(base, paneSessionId, paneConversation) {
  return snapshot({
    ...base,
    top: {
      ...base.top,
      paneSessions: {
        [paneSessionId]: {
          conversation: paneConversation,
          activeSession: { sessionId: paneSessionId, displayName: "Pane" },
          isForegroundActive: false,
        },
      },
    },
  });
}

test("diffLiveSnapshots emits per-pane deltas when only pane conversations change", () => {
  const paneSessionId = "22222222-2222-4222-8222-222222222222";
  const prevPaneConversation = { revision: 1, messages: [message(1, "pane")] };
  const nextPaneConversation = { revision: 2, messages: [message(1, "pane"), message(2, "new")] };
  const prev = withPane({}, paneSessionId, prevPaneConversation);
  const next = withPane({}, paneSessionId, nextPaneConversation);
  const delta = diffLiveSnapshots(prev, next);
  assert.ok(delta);
  assert.ok(delta.paneDeltas);
  const paneDelta = delta.paneDeltas[paneSessionId];
  assert.equal(paneDelta.fromIndex, 1);
  assert.equal(paneDelta.tailMessages.length, 1);
  assert.equal(paneDelta.baseRevision, 1);

  const applied = applyConversationDelta(prev, delta);
  assert.ok(applied);
  // Untouched pane message identity is preserved after applying.
  assert.equal(
    applied.paneSessions[paneSessionId].conversation.messages[0],
    prevPaneConversation.messages[0],
  );
  assert.equal(applied.paneSessions[paneSessionId].conversation.messages.length, 2);
});

test("diffLiveSnapshots requires a full push when the pane set or pane fields change", () => {
  const paneSessionId = "22222222-2222-4222-8222-222222222222";
  const conv = { revision: 1, messages: [message(1, "pane")] };
  const prev = withPane({}, paneSessionId, conv);
  // Pane closed.
  assert.equal(diffLiveSnapshots(prev, snapshot()), undefined);
  // Pane opened.
  assert.equal(diffLiveSnapshots(snapshot(), prev), undefined);
  // Non-conversation pane field changed.
  const changedField = snapshot({
    top: {
      paneSessions: {
        [paneSessionId]: {
          conversation: conv,
          activeSession: { sessionId: paneSessionId, displayName: "Renamed pane" },
          isForegroundActive: false,
        },
      },
    },
  });
  assert.equal(diffLiveSnapshots(prev, changedField), undefined);
});

test("applyConversationDelta rejects pane deltas without a matching local pane", () => {
  const prev = snapshot();
  const delta = {
    ...diffLiveSnapshots(prev, snapshot()),
    paneDeltas: {
      "/tmp/workspace/missing.jsonl": {
        baseRevision: 1,
        revision: 2,
        conversationHead: {},
        fromIndex: 0,
        tailMessages: [],
        totalCount: 0,
      },
    },
  };
  assert.equal(applyConversationDelta(prev, delta), undefined);
});
