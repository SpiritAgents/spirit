import assert from "node:assert/strict";
import { test } from "vitest";

import { setSessionPinnedCommand } from "../../../../packages/sessions/dist/host/session-pin.js";
import { SessionRegistry } from "../../../../packages/sessions/dist/host/session-registry.js";

test("setSessionPinnedCommand rejects an empty session ID", async () => {
  const registry = new SessionRegistry();
  const ctx = {
    runSerialized: async (work) => work(),
    ensureInitialized: async () => {},
    sessionRegistry: () => registry,
    notifySessionListUpdated: () => {},
    emitLiveSnapshotUpdate: () => {},
    setLastRuntimeError: () => {},
    buildSnapshot: () => ({}),
  };

  await assert.rejects(
    () => setSessionPinnedCommand(ctx, "   ", true),
    /Invalid session path|无效的会话路径/,
  );
});
