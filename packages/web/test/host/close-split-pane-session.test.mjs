import assert from "node:assert/strict";
import { test } from "vitest";

import { closeSplitPaneSessionCommand } from "../../../../packages/sessions/dist/host/session-split.js";
import { SessionRegistry } from "../../../../packages/sessions/dist/host/session-registry.js";
import { restoreStoredSessionState } from "../../../../packages/sessions/dist/host/sessions.js";
import { buildStoredSessionDocument, createTimelineStub } from "./stored-session-fixture.mjs";

function createCloseSplitPaneContext(registry, visibleSessionIds) {
  let visible = [...visibleSessionIds];
  return {
    runSerialized: async (work) => work(),
    ensureInitialized: async () => {},
    requireState: () => ({ workspaceRoot: "D:/Spirit/repo" }),
    sessionRegistry: () => registry,
    buildSnapshot: () => {
      registry.requireActive();
      return { ok: true };
    },
    syncActiveRuntimePointer: () => {},
    visiblePaneSessionIds: () => visible,
    setVisiblePaneSessionIds: (sessionIds) => {
      visible = [...sessionIds];
    },
  };
}

test("closeSplitPaneSessionCommand drops an empty pane draft and repoints the foreground to the remaining pane", async () => {
  const registry = new SessionRegistry();
  const workspaceRoot = "D:/Spirit/repo";

  const paneDraft = registry.beginPaneSession(workspaceRoot, "pane-a", "default");
  const stored = registry.registerRestored(
    workspaceRoot,
    restoreStoredSessionState(buildStoredSessionDocument({ userContent: "hello" })),
    createTimelineStub,
  );
  registry.activate(paneDraft);

  const ctx = createCloseSplitPaneContext(registry, [paneDraft.id, stored.id]);
  const snapshot = await closeSplitPaneSessionCommand(ctx, { sessionId: paneDraft.id });

  assert.deepEqual(snapshot, { ok: true });
  assert.equal(registry.getActive(), stored);
  assert.equal(registry.get(paneDraft.id), undefined);
  assert.deepEqual(ctx.visiblePaneSessionIds(), [stored.id]);
});

test("closeSplitPaneSessionCommand keeps a session that has a conversation loaded", async () => {
  const registry = new SessionRegistry();
  const workspaceRoot = "D:/Spirit/repo";
  const foreground = registry.beginNewActive(workspaceRoot);
  const stored = registry.registerRestored(
    workspaceRoot,
    restoreStoredSessionState(buildStoredSessionDocument({ userContent: "hello" })),
    createTimelineStub,
  );

  const ctx = createCloseSplitPaneContext(registry, [foreground.id, stored.id]);
  await closeSplitPaneSessionCommand(ctx, { sessionId: stored.id });

  assert.equal(registry.get(stored.id), stored);
  assert.equal(registry.getActive(), foreground);
  assert.deepEqual(ctx.visiblePaneSessionIds(), [foreground.id]);
});
