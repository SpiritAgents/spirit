import assert from "node:assert/strict";
import { test, vi } from "vitest";

import type { SubagentSessionArchiveEntry, SubagentSessionStatus } from "@spiritagent/agent-core";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import { createEmptySessionBundle, type SessionBundle } from "./session-bundle.js";
import {
  ensureSubagentConversationProjection,
  syncSubagentConversationProjections,
} from "./subagent-conversation-projection.js";
import { WORKTREE_BOOTSTRAP_TOOL_NAME } from "./worktree-bootstrap-card.js";

function worktreeArchive(
  sessionId: string,
  status: SubagentSessionStatus,
  turns: Array<{ role: "user" | "assistant"; content: string }>,
): SubagentSessionArchiveEntry {
  return {
    summary: {
      sessionId,
      status,
      worktreePath: `/workspace/.worktrees/${sessionId}`,
    },
    llmHistory: turns,
  } as unknown as SubagentSessionArchiveEntry;
}

test("syncSubagentConversationProjections skips worktree card re-upserts and re-sanitization when phase is unchanged, and updates on transition", () => {
  const initialMessages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Inspect repository", pending: false },
    { id: 2, role: "assistant", content: "Initial report", pending: false },
  ];
  const bundle = {
    subagentDesktopMessagesBySessionId: new Map<string, ConversationMessageSnapshot[]>([
      ["wt-child", initialMessages],
    ]),
    subagentConversationProjections: new Map(),
    archiveSubagentSessions: [],
  } as unknown as SessionBundle;

  let currentStatus: SubagentSessionStatus = "bootstrapping";
  const history: Array<{ role: "user" | "assistant"; content: string }> = [
    { role: "user", content: "Inspect repository" },
    { role: "assistant", content: "Initial report" },
  ];

  const runtime = {
    childSessionArchives: () => [worktreeArchive("wt-child", currentStatus, history)],
    drainActiveChildSessionEvents: () => [],
  } as unknown as RemoteDesktopRuntime;

  // First sync builds projection, inserts running worktree card, and stores messages.
  syncSubagentConversationProjections(bundle, runtime);
  const projection = bundle.subagentConversationProjections.get("wt-child")!;
  assert.ok(projection);
  const revisionAfterBoot = projection.messageTimeline.revision();
  const afterBoot = bundle.subagentDesktopMessagesBySessionId.get("wt-child")!;
  const bootCard = afterBoot.find((m) => m.tool?.toolName === WORKTREE_BOOTSTRAP_TOOL_NAME);
  assert.equal(bootCard?.tool?.phase, "running");

  // Subsequent idle ticks with unchanged status must not mutate timeline or call toMessages().
  const toMessagesSpy = vi.spyOn(projection.messageTimeline, "toMessages");
  const upsertSpy = vi.spyOn(projection.messageTimeline, "upsertToolMessage");
  for (let i = 0; i < 10; i += 1) {
    syncSubagentConversationProjections(bundle, runtime);
  }
  assert.equal(projection.messageTimeline.revision(), revisionAfterBoot);
  assert.equal(toMessagesSpy.mock.calls.length, 0);
  assert.equal(upsertSpy.mock.calls.length, 0);

  // Transitioning bootstrapping -> running updates the card phase to succeeded once.
  currentStatus = "running";
  syncSubagentConversationProjections(bundle, runtime);
  const afterRunning = bundle.subagentDesktopMessagesBySessionId.get("wt-child")!;
  assert.equal(
    afterRunning.find((m) => m.tool?.toolName === WORKTREE_BOOTSTRAP_TOOL_NAME)?.tool?.phase,
    "succeeded",
  );
  assert.equal(upsertSpy.mock.calls.length, 1);

  // Transitioning running -> completed maps to the same "succeeded" card phase -> no extra mutation.
  const revisionAfterRunning = projection.messageTimeline.revision();
  currentStatus = "completed";
  syncSubagentConversationProjections(bundle, runtime);
  assert.equal(projection.messageTimeline.revision(), revisionAfterRunning);
  assert.equal(upsertSpy.mock.calls.length, 1);

  // Transitioning to failed updates the card phase to failed.
  currentStatus = "failed";
  syncSubagentConversationProjections(bundle, runtime);
  const afterFailed = bundle.subagentDesktopMessagesBySessionId.get("wt-child")!;
  assert.equal(
    afterFailed.find((m) => m.tool?.toolName === WORKTREE_BOOTSTRAP_TOOL_NAME)?.tool?.phase,
    "failed",
  );
  assert.equal(upsertSpy.mock.calls.length, 2);
});

test("ensureSubagentConversationProjection recovers missed user turns even after cached fast-path hits", () => {
  const initialMessages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Turn 1", pending: false },
    { id: 2, role: "assistant", content: "Answer 1", pending: false },
  ];
  const bundle = {
    subagentDesktopMessagesBySessionId: new Map<string, ConversationMessageSnapshot[]>([
      ["child-turns", initialMessages],
    ]),
    subagentConversationProjections: new Map(),
    archiveSubagentSessions: [],
  } as unknown as SessionBundle;

  const history: Array<{ role: "user" | "assistant"; content: string }> = [
    { role: "user", content: "Turn 1" },
    { role: "assistant", content: "Answer 1" },
  ];
  const first = ensureSubagentConversationProjection(
    bundle,
    worktreeArchive("child-turns", "running", history),
  );
  // Same history hits cache and returns identical projection.
  assert.equal(
    ensureSubagentConversationProjection(
      bundle,
      worktreeArchive("child-turns", "running", history),
    ),
    first,
  );

  // Appending a new user turn in-place triggers recovery and rebuilds the projection.
  history.push({ role: "user", content: "Turn 2" });
  const recovered = ensureSubagentConversationProjection(
    bundle,
    worktreeArchive("child-turns", "running", history),
  );
  assert.notEqual(recovered, first);
  const userContents = recovered
    .toMessages()
    .filter((m) => m.role === "user")
    .map((m) => m.content);
  assert.deepEqual(userContents, ["Turn 1", "Turn 2"]);
});

test("SubagentConversationProjection reuses sanitized settled message objects across streaming updates", () => {
  const initialMessages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "First prompt", pending: false },
    { id: 2, role: "assistant", content: "First answer", pending: false },
  ];
  const bundle = {
    subagentDesktopMessagesBySessionId: new Map<string, ConversationMessageSnapshot[]>([
      ["child-stream", initialMessages],
    ]),
    subagentConversationProjections: new Map(),
    archiveSubagentSessions: [],
  } as unknown as SessionBundle;

  const session = worktreeArchive("child-stream", "running", [
    { role: "user", content: "First prompt" },
    { role: "assistant", content: "First answer" },
  ]);
  const projection = ensureSubagentConversationProjection(bundle, session);
  const before = projection.toMessages();

  projection.messageTimeline.beginUserTurn("Second prompt");
  projection.applyDrainedEvents([
    { kind: "begin-assistant-response" },
    { kind: "assistant-chunk", text: "Hello " },
  ]);
  const mid = projection.toMessages();
  projection.applyDrainedEvents([{ kind: "assistant-chunk", text: "world" }]);
  const after = projection.toMessages();

  // Settled turn messages preserve sanitized object identity across active streaming chunks.
  assert.equal(mid[0], before[0]);
  assert.equal(after[0], before[0]);
  assert.equal(after[1], before[1]);
  assert.equal(after.at(-1)?.content, "Hello world");
});

test("syncSubagentConversationProjections publishes pre-created worktree projections when map holds stale empty messages", () => {
  const bundle = {
    subagentDesktopMessagesBySessionId: new Map<string, ConversationMessageSnapshot[]>([
      ["wt-precreated", []],
    ]),
    subagentConversationProjections: new Map(),
    archiveSubagentSessions: [],
  } as unknown as SessionBundle;

  const session = worktreeArchive("wt-precreated", "bootstrapping", [
    { role: "user", content: "Prepare worktree" },
  ]);
  // Simulate subagent-viewer pre-creating the projection before sync runs.
  ensureSubagentConversationProjection(bundle, session);
  assert.deepEqual(bundle.subagentDesktopMessagesBySessionId.get("wt-precreated"), []);

  const runtime = {
    childSessionArchives: () => [session],
    drainActiveChildSessionEvents: () => [],
  } as unknown as RemoteDesktopRuntime;

  syncSubagentConversationProjections(bundle, runtime);
  const synced = bundle.subagentDesktopMessagesBySessionId.get("wt-precreated") ?? [];
  assert.ok(synced.some((m) => m.tool?.toolName === WORKTREE_BOOTSTRAP_TOOL_NAME));
  assert.ok(synced.some((m) => m.role === "user" && m.content === "Prepare worktree"));
});

test("streamed chunks stay with their own child, user turn and recovered history", () => {
  const bundle = {
    subagentDesktopMessagesBySessionId: new Map(),
    subagentConversationProjections: new Map(),
    archiveSubagentSessions: [],
  } as unknown as SessionBundle;
  const first = {
    summary: { sessionId: "one", parentToolCallId: "call", status: "running" },
    llmHistory: [{ role: "user", content: "Inspect" }],
  };
  const other = {
    summary: { sessionId: "two", parentToolCallId: "other", status: "running" },
    llmHistory: [{ role: "user", content: "Check" }],
  };
  const recovered = {
    ...first,
    llmHistory: [
      ...first.llmHistory,
      { role: "assistant", content: "Reading" },
      { role: "user", content: "Continue" },
      { role: "assistant", content: "Verified" },
      { role: "user", content: "Report" },
    ],
  };
  const chunk = (text: string) => ({
    sessionId: "one",
    parentToolCallId: "call",
    events: [{ kind: "assistant-chunk", text }],
  });
  const runtime = {
    childSessionArchives: () => [first, other],
    drainActiveChildSessionEvents: () => [
      chunk("Read"),
      chunk("ing"),
      { ...chunk("Done"), sessionId: "two", parentToolCallId: "other" },
      {
        ...chunk(""),
        events: [{ kind: "assistant-response-completed" }],
        userTurn: { text: "Continue" },
      },
      chunk("Ver"),
      chunk("ified"),
      { ...chunk("All "), archive: recovered },
      chunk("good"),
      chunk("."),
    ],
  } as unknown as RemoteDesktopRuntime;

  assert.equal(syncSubagentConversationProjections(bundle, runtime), true);
  const projected = bundle.subagentDesktopMessagesBySessionId.get("one")!;
  assert.deepEqual(
    projected.map((message) => message.content),
    ["Inspect", "Reading", "Continue", "Verified", "Report", "All good."],
  );
  assert.equal(projected.at(-1)?.pending, true);
  assert.equal(bundle.subagentConversationProjections.get("one")?.needsPublish(projected), false);
  assert.deepEqual(
    bundle.subagentDesktopMessagesBySessionId.get("two")?.map((message) => message.content),
    ["Check", "Done"],
  );
});

test("a user turn after streamed text only needs one timeline read per publication", () => {
  const bundle = createEmptySessionBundle("/workspace", { id: "main" });
  const child = { sessionId: "child", parentToolCallId: "call" };
  const archive: SubagentSessionArchiveEntry = {
    summary: {
      ...child,
      status: "running",
      title: "Inspect",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
    },
    llmHistory: [{ role: "user", content: [{ type: "text", text: "Inspect" }] }],
  };
  const projection = ensureSubagentConversationProjection(bundle, archive);
  projection.applyDrainedEvents([{ kind: "begin-assistant-response" }]);
  projection.toMessages();
  const reads = vi.spyOn(projection.messageTimeline, "toMessages");
  const runtime = {
    childSessionArchives: () => [archive],
    drainActiveChildSessionEvents: () => [
      {
        ...child,
        events: [
          { kind: "assistant-chunk", text: "Read" },
          { kind: "assistant-chunk", text: "ing" },
        ],
      },
      { ...child, events: [], archive, userTurn: { text: "Continue" } },
    ],
  } as unknown as RemoteDesktopRuntime;

  syncSubagentConversationProjections(bundle, runtime);
  assert.deepEqual(
    bundle.subagentDesktopMessagesBySessionId.get("child")?.map((message) => message.content),
    ["Inspect", "Reading", "Continue"],
  );
  assert.equal(reads.mock.calls.length, 2);
});
