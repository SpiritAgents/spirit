import assert from "node:assert/strict";
import { test } from "vitest";

import {
  canDrainQueuedUserTurn,
  canEnqueueUserTurn,
  isSessionBundleQueueBlocked,
  moveQueuedUserTurnUp,
} from "../../../../packages/sessions/dist/host/message-queue.js";
import { createEmptySessionBundle } from "../../../../packages/sessions/dist/host/session-bundle.js";
import { cloneQueuedUserTurns } from "../../../../packages/sessions/dist/host/sessions.js";

function createBundle(overrides = {}) {
  const bundle = createEmptySessionBundle("/tmp/workspace");
  return {
    ...bundle,
    activeSession: { sessionId: bundle.id, displayName: "Test", kind: "stored" },
    queuedUserTurns: [],
    ...overrides,
  };
}

function queuedItem(id, messageId, content) {
  return {
    queueId: id,
    messageId,
    text: content,
    displayText: content,
    enqueuedAtUnixMs: Date.now(),
  };
}

test("canEnqueueUserTurn requires busy non-blocked session", () => {
  const idleBundle = createBundle({
    runtime: {
      isBusy: () => false,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(canEnqueueUserTurn(idleBundle), false);

  const busyBundle = createBundle({
    runtime: {
      isBusy: () => true,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(canEnqueueUserTurn(busyBundle), true);

  const blockedBundle = createBundle({
    runtime: {
      isBusy: () => true,
      currentPendingApproval: () => ({ toolName: "bash" }),
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(isSessionBundleQueueBlocked(blockedBundle), true);
  assert.equal(canEnqueueUserTurn(blockedBundle), false);
});

test("canDrainQueuedUserTurn requires idle queue with items", () => {
  const bundle = createBundle({
    queuedUserTurns: [queuedItem("a", 1, "one")],
    runtime: {
      isBusy: () => false,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
    },
  });
  assert.equal(canDrainQueuedUserTurn(bundle), true);

  bundle.runtime = {
    isBusy: () => true,
    currentPendingApproval: () => undefined,
    currentPendingQuestions: () => undefined,
  };
  assert.equal(canDrainQueuedUserTurn(bundle), false);
});

test("moveQueuedUserTurnUp swaps with previous item", () => {
  const bundle = createBundle({
    queuedUserTurns: [queuedItem("a", 1, "one"), queuedItem("b", 2, "two")],
  });
  assert.equal(moveQueuedUserTurnUp(bundle, "b"), true);
  assert.deepEqual(
    bundle.queuedUserTurns.map((item) => item.queueId),
    ["b", "a"],
  );
  assert.equal(moveQueuedUserTurnUp(bundle, "b"), false);
});

test("cloneQueuedUserTurns deep-copies queue payload", () => {
  const source = [
    {
      ...queuedItem("a", 1, "one"),
      explicitWorkspaceFiles: [{ kind: "image", path: "/tmp/a.png", attachedAtUnixMs: 1 }],
    },
  ];
  const cloned = cloneQueuedUserTurns(source);
  assert.notEqual(cloned, source);
  assert.notEqual(cloned[0].explicitWorkspaceFiles, source[0].explicitWorkspaceFiles);
  cloned[0].explicitWorkspaceFiles[0].path = "/tmp/b.png";
  assert.equal(source[0].explicitWorkspaceFiles[0].path, "/tmp/a.png");
});
