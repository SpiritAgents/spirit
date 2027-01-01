import assert from "node:assert/strict";
import { test } from "vitest";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { buildVisibleMessageSnapshots } from "./message-snapshots.js";

test("keeps reasoning and compaction while filtering generic status before and after a tool arrives", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Inspect", pending: false },
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "| Thinking…", compaction: "Summary" },
    },
    { id: 3, role: "assistant", content: "", pending: false, aux: { thinking: "Thinking…" } },
    { id: 4, role: "assistant", content: "", pending: false, aux: { thinking: "Check files" } },
  ];
  const visible = () => buildVisibleMessageSnapshots({ messages, rewindableMessageIds: new Set() });
  const before = visible();
  assert.deepEqual(
    before.map((message) => message.id),
    [1, 2, 4],
  );
  assert.deepEqual(before[1]?.aux, { compaction: "Summary" });
  assert.deepEqual(before[2]?.aux, { thinking: "Check files" });

  messages.push({
    id: 5,
    role: "assistant",
    content: "",
    pending: false,
    tool: { toolName: "read_file", phase: "running", headline: "Reading", detailLines: [] },
  });
  const after = visible();
  assert.deepEqual(
    after.map((message) => message.id),
    [1, 2, 4, 5],
  );
  assert.equal(after[1], before[1]);
  assert.equal(after[2], before[2]);
});
