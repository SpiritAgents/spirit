import assert from "node:assert/strict";
import { test } from "vitest";

import { resolvePaneContentStatus } from "../../src/lib/conversation-navigation-pending.ts";

function snapshotOf({ activeSessionId = null, paneSessions } = {}) {
  return {
    activeSession: activeSessionId ? { sessionId: activeSessionId } : null,
    ...(paneSessions ? { paneSessions } : {}),
  };
}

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

test("resolvePaneContentStatus projects the foreground snapshot when no pane slices exist", () => {
  // Single-pane sessions carry no paneSessions map; the pane renders the
  // foreground snapshot even while its layout has not caught up yet.
  const snapshot = snapshotOf({ activeSessionId: "session-b" });
  assert.equal(resolvePaneContentStatus({ paneSessionId: "session-a", snapshot }), "ready");
});
