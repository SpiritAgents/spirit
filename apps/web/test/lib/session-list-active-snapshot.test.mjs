import assert from "node:assert/strict";
import { test } from "vitest";

import { patchActiveSessionSnapshotInList } from "../../src/lib/session-list-active-snapshot.ts";

function session(sessionId, overrides = {}) {
  return {
    sessionId,
    displayName: "Session",
    modifiedAtUnixMs: 1,
    workspaceRoot: "",
    transcriptPath: `/tmp/sessions/${sessionId}/transcript.jsonl`,
    ...overrides,
  };
}

function snapshot(isBusy, overrides = {}) {
  return {
    activeSession: { sessionId: "session-test", displayName: "Updated title" },
    conversation: { isBusy, ...overrides },
  };
}

test("an idle snapshot clears stale active-session spinner state", () => {
  const other = session("session-other", { isBusy: true });
  const next = patchActiveSessionSnapshotInList(
    [session("session-test", { isBusy: true, isBlocked: true }), other],
    snapshot(false),
  );

  assert.equal(next[0].displayName, "Updated title");
  assert.equal("isBusy" in next[0], false);
  assert.equal("isBlocked" in next[0], false);
  assert.equal(next[1], other);
});

test("busy and blocked snapshots update the active session without a list refresh", () => {
  const busy = patchActiveSessionSnapshotInList([session("session-test")], snapshot(true));
  assert.deepEqual(
    { isBusy: busy[0].isBusy, isBlocked: busy[0].isBlocked },
    { isBusy: true, isBlocked: undefined },
  );

  const blocked = patchActiveSessionSnapshotInList(
    [session("session-test", { isBusy: true })],
    snapshot(true, { pendingToolApproval: { requestId: "test" } }),
  );
  assert.deepEqual(
    { isBusy: blocked[0].isBusy, isBlocked: blocked[0].isBlocked },
    { isBusy: true, isBlocked: true },
  );
});

test("unchanged snapshots preserve the current list reference", () => {
  const list = [session("session-test", { displayName: "Updated title" })];
  assert.equal(patchActiveSessionSnapshotInList(list, snapshot(false)), null);
});

test("an idle snapshot removes explicit false flags from every stale entry", () => {
  const current = session("session-test", { displayName: "Updated title" });
  const busy = Object.freeze({ ...current, isBusy: false });
  const blocked = Object.freeze({ ...current, isBlocked: false });
  const other = session("session-other", { isBusy: true });
  const list = Object.freeze([current, busy, other, blocked]);

  const next = patchActiveSessionSnapshotInList(list, snapshot(false));
  assert.deepEqual(next, [current, current, other, current]);
  assert.equal(next[0], current);
  assert.equal(next[2], other);
  assert.equal(patchActiveSessionSnapshotInList(next, snapshot(false)), null);
});
