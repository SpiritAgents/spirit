import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { RuntimeSessionStore, type RuntimeSessionState } from "./runtime-session-store.js";
import { closeSessionStore, SessionStore } from "./session-store.js";

it("preserves client edits and rolls back runtime metadata if the journal is invalid", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "runtime-save-"));
  const sessionId = randomUUID();
  const client = new SessionStore(root);
  const runtime = new RuntimeSessionStore(root, sessionId);
  onTestFinished(async () => {
    client.close();
    closeSessionStore(root);
    await rm(root, { recursive: true, force: true });
  });

  const state: RuntimeSessionState = {
    sessionId,
    workspaceRoot: "/workspace",
    kind: "default",
    initialized: true,
    archive: { messages: [], assistantAux: [], llmHistory: [] },
  };
  runtime.save(state);
  const edits = { clientState: { paneId: "side" }, pinnedAtUnixMs: 10 };
  client.updateSession(sessionId, edits);
  runtime.save({ ...state, title: "Saved" });
  expect(() =>
    runtime.save({ ...state, title: "Rolled back", presentation: { sequence: -1, entries: [] } }),
  ).toThrow("Invalid presentation journal");
  expect(client.requireSession(sessionId)).toMatchObject({ ...edits, title: "Saved" });
});
