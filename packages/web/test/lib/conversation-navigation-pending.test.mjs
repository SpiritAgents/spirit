import assert from "node:assert/strict";
import { test } from "vitest";

import {
  resolvePaneContentStatus,
  resolveSessionNavPending,
} from "../../src/lib/conversation-navigation-pending.ts";

function snapshotOf({ activeSessionId = null, paneSessions } = {}) {
  return {
    activeSession: activeSessionId ? { sessionId: activeSessionId } : null,
    ...(paneSessions ? { paneSessions } : {}),
  };
}

test("resolveSessionNavPending is false without a navigation intent", () => {
  assert.equal(resolveSessionNavPending({ navTarget: null, snapshot: null }), false);
  assert.equal(
    resolveSessionNavPending({
      navTarget: null,
      snapshot: snapshotOf({ activeSessionId: "session-a" }),
    }),
    false,
  );
});

test("resolveSessionNavPending stays pending until the target session arrives", () => {
  const navTarget = { sessionId: "session-b" };
  assert.equal(resolveSessionNavPending({ navTarget, snapshot: null }), true);
  assert.equal(
    resolveSessionNavPending({ navTarget, snapshot: snapshotOf({ activeSessionId: null }) }),
    true,
  );
  assert.equal(
    resolveSessionNavPending({
      navTarget,
      snapshot: snapshotOf({ activeSessionId: "session-a" }),
    }),
    true,
  );
  assert.equal(
    resolveSessionNavPending({
      navTarget,
      snapshot: snapshotOf({ activeSessionId: "session-b" }),
    }),
    false,
  );
});

test("resolvePaneContentStatus shows a placeholder while the pane slice is missing", () => {
  // Split-layout sync in flight: the layout still points at a session the host
  // has not loaded yet. This must not depend on the pane count — the single-pane
  // case used to slip through paneMissingSliceDuringNav and flash the hero.
  const snapshot = snapshotOf({
    activeSessionId: "session-c",
    paneSessions: { "session-a": {} },
  });
  assert.equal(
    resolvePaneContentStatus({ paneSessionId: "session-b", snapshot }),
    "pending-placeholder",
  );
});

test("resolvePaneContentStatus treats a missing snapshot as pending", () => {
  assert.equal(
    resolvePaneContentStatus({ paneSessionId: "session-a", snapshot: null }),
    "pending-placeholder",
  );
});

test("resolvePaneContentStatus is ready when the pane resolves to the foreground", () => {
  const snapshot = snapshotOf({
    activeSessionId: "session-b",
    paneSessions: { "session-b": {} },
  });
  assert.equal(resolvePaneContentStatus({ paneSessionId: "session-b", snapshot }), "ready");
});

test("resolvePaneContentStatus is ready when the pane has its own slice", () => {
  const snapshot = snapshotOf({
    activeSessionId: "session-a",
    paneSessions: { "session-side": {} },
  });
  assert.equal(resolvePaneContentStatus({ paneSessionId: "session-side", snapshot }), "ready");
});

test("resolvePaneContentStatus projects the foreground snapshot when no pane slices exist", () => {
  // Single-pane sessions carry no paneSessions map; the pane renders the
  // foreground snapshot even while its layout has not caught up yet.
  const snapshot = snapshotOf({ activeSessionId: "session-b" });
  assert.equal(resolvePaneContentStatus({ paneSessionId: "session-a", snapshot }), "ready");
});
