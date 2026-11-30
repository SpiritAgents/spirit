import assert from "node:assert/strict";
import { test } from "vitest";

import { SessionRegistry } from "../../../../packages/sessions/dist/host/session-registry.js";
import { restoreStoredSessionState } from "../../../../packages/sessions/dist/host/sessions.js";
import { isSessionId } from "@spiritagent/sessions";
import {
  FIXTURE_SESSION_ID,
  buildStoredSessionDocument,
  createTimelineStub,
} from "./stored-session-fixture.mjs";

const workspaceRoot = "D:/Spirit/repo";

function registerStored(registry, overrides) {
  return registry.registerRestored(
    workspaceRoot,
    restoreStoredSessionState(buildStoredSessionDocument(overrides)),
    createTimelineStub,
  );
}

test("SessionRegistry registers a stored session under its ID without changing the foreground", () => {
  const registry = new SessionRegistry();
  const draft = registry.beginNewActive(workspaceRoot);
  const bundle = registerStored(registry, { userContent: "hello" });

  assert.equal(bundle.id, FIXTURE_SESSION_ID);
  assert.equal(bundle.draft, false);
  assert.equal(bundle.storedInDaemon, true);
  assert.equal(registry.get(FIXTURE_SESSION_ID), bundle);
  assert.equal(registry.getActive(), draft);

  registry.setActive(FIXTURE_SESSION_ID);
  assert.equal(registry.requireActive().messages.length, 1);
  assert.equal(registry.requireActive().activeSession?.displayName, "hello");
});

test("SessionRegistry beginNewActive creates a draft whose ID is a session ID", () => {
  const registry = new SessionRegistry();
  const bundle = registry.beginNewActive(workspaceRoot);

  assert.equal(isSessionId(bundle.id), true);
  assert.equal(bundle.draft, true);
  assert.equal(bundle.storedInDaemon, false);
  assert.deepEqual(bundle.activeSession, {
    sessionId: bundle.id,
    displayName: "New conversation",
    kind: "stored",
    draft: true,
  });
  assert.equal(registry.activeSessionId(), bundle.id);
});

test("SessionRegistry keeps one reusable draft per workspace", () => {
  const registry = new SessionRegistry();
  const first = registry.beginNewActive(workspaceRoot);
  first.runtimeActivationSignature = "fresh";
  first.runtimeTransport = {};
  const second = registry.beginNewActive(workspaceRoot);
  const elsewhere = registry.beginNewBackground("D:/Spirit/other");

  assert.equal(second, first);
  assert.equal(second.runtimeActivationSignature, undefined);
  assert.notEqual(elsewhere.id, first.id);
  assert.equal(registry.getActive(), first);
});

test("SessionRegistry does not reuse a draft once its session has started", () => {
  const registry = new SessionRegistry();
  const first = registry.beginNewActive(workspaceRoot);
  first.draft = false;
  first.messages.push({ id: 1, role: "user", content: "hello", pending: false });

  const second = registry.beginNewActive(workspaceRoot);

  assert.notEqual(second.id, first.id);
  assert.equal(registry.get(first.id)?.messages[0]?.content, "hello");
  assert.equal(registry.activeSessionId(), second.id);
  registry.activate(first);
  assert.equal(registry.getActive(), first);
});

test("SessionRegistry gives each split pane one draft and restores the ID a layout refers to", () => {
  const registry = new SessionRegistry();
  const foreground = registry.beginNewActive(workspaceRoot);
  const pane = registry.beginPaneSession(workspaceRoot, "pane-a", "default");
  const again = registry.beginPaneSession(workspaceRoot, "pane-a", "default");
  const sideChat = registry.beginPaneSession(workspaceRoot, "pane-a", "side-chat");
  const restoredId = "22222222-2222-4222-8222-222222222222";
  const restored = registry.beginPaneSession(workspaceRoot, restoredId, "default", restoredId);

  assert.equal(again, pane);
  assert.equal(pane.paneId, "pane-a");
  assert.notEqual(pane.id, foreground.id);
  assert.notEqual(sideChat.id, pane.id);
  assert.equal(sideChat.sessionKind, "side-chat");
  assert.equal(registry.findPaneSideChat("pane-a"), sideChat);
  assert.equal(restored.id, restoredId);
  assert.equal(restored.draft, true);
  assert.equal(registry.getActive(), foreground);
});

test("SessionRegistry registerRestored does not clobber a bundle with an attached runtime", () => {
  const registry = new SessionRegistry();
  const bundle = registerStored(registry, { userContent: "live turn" });
  bundle.messages.push({
    id: 2,
    role: "assistant",
    content: "in-flight assistant chunk",
    pending: true,
  });
  bundle.runtime = { isBusy: () => true };

  const again = registerStored(registry, { userContent: "stale from the daemon" });

  assert.equal(again, bundle);
  assert.equal(bundle.messages.length, 2);
  assert.equal(bundle.messages[0].content, "live turn");
  assert.equal([...registry.all()].length, 1);

  bundle.runtime = undefined;
  const reloaded = registerStored(registry, { userContent: "current from the daemon" });
  assert.notEqual(reloaded, bundle);
  assert.equal(registry.get(FIXTURE_SESSION_ID)?.messages[0]?.content, "current from the daemon");
});

test("SessionRegistry remove drops a bundle and releases only what it evicts or clears", () => {
  const released = [];
  const registry = new SessionRegistry((bundle) => released.push(bundle.id));
  const draft = registry.beginNewActive(workspaceRoot);
  const stored = registerStored(registry, {});

  assert.equal(registry.remove(stored.id), stored);
  assert.equal(registry.get(stored.id), undefined);
  assert.deepEqual(released, []);

  assert.equal(registry.remove(draft.id), draft);
  assert.equal(registry.hasActive(), false);

  const next = registry.clearForWorkspaceSwitch("D:/Spirit/other");
  assert.deepEqual(released, []);
  registry.clear();
  assert.deepEqual(released, [next.id]);
});
