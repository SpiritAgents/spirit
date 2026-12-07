import assert from "node:assert/strict";
import { test } from "vitest";

import { removeEphemeralSessionRecord } from "../../../../packages/sessions/dist/host/sessions.js";

test("removeEphemeralSessionRecord drops matching ephemeral session", () => {
  const sessions = [
    {
      sessionId: "ephemeral://commit-message/1",
      displayName: "Commit draft",
      workspaceRoot: "D:/Spirit/repo",
      modifiedAtUnixMs: 1,
      messages: [],
      llmHistory: [],
      readOnly: true,
    },
  ];
  const next = removeEphemeralSessionRecord(sessions, "ephemeral://commit-message/1");
  assert.equal(next.length, 0);
});
