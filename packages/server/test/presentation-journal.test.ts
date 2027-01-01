import { expect, it } from "vitest";
import { createLlmMessageContentFromText } from "@spiritagent/agent-core";
import { createSessionId } from "@spiritagent/sessions";
import { projectConversationMessagesFromSession } from "@spiritagent/sessions/host/timeline-projection";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { PresentationJournal } from "../src/presentation-journal.js";
import { executeStoredSessionCommand } from "../src/stored-session-service.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";

it("preserves public replies independently of model history compaction", () => {
  const journal = new PresentationJournal();
  journal.append({ kind: "user", text: "Run the task" });
  journal.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "First reply" } });
  const cursor = journal.snapshot().sequence;
  journal.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "Offline reply" } });
  journal.acknowledge(cursor);
  const restored = new PresentationJournal(journal.snapshot());
  expect(restored.snapshot()).toEqual({
    sequence: 3,
    entries: [
      { sequence: 3, kind: "runtime", event: { kind: "assistant-chunk", text: "Offline reply" } },
    ],
  });
  expect(() => restored.acknowledge(4)).toThrow("Invalid presentation sequence");
});

it("does not duplicate durable task output logs inside the presentation journal", () => {
  const journal = new PresentationJournal();
  journal.append({
    kind: "runtime",
    event: {
      kind: "tool-execution-output-chunk",
      toolCallId: "shell",
      toolName: "shell",
      request: {},
      chunk: "output",
    },
  });
  expect(journal.snapshot()).toEqual({ sequence: 1, entries: [] });
});

it("journals a bounded excerpt of a large tool output without changing the live event", () => {
  const journal = new PresentationJournal();
  const output = `HEAD\n${"line\n".repeat(1_000_000)}TAIL`;
  const event = {
    kind: "tool-execution-finished" as const,
    execution: { toolCallId: "call", toolName: "grep", request: {}, output, failed: false },
  };

  journal.append({ kind: "runtime", event });

  const [entry] = journal.snapshot().entries;
  if (entry?.kind !== "runtime" || entry.event.kind !== "tool-execution-finished") {
    throw new Error("Expected the journaled tool execution.");
  }
  const journaled = entry.event.execution.output;
  expect(Buffer.byteLength(journaled, "utf8")).toBeLessThanOrEqual(64 * 1024);
  expect(journaled.startsWith("HEAD\n")).toBe(true);
  expect(journaled.endsWith("TAIL")).toBe(true);
  expect(event.execution.output).toBe(output);
});

it("exposes O(1) sequence getter and preserves exact mid-stream acknowledge across SQLite persists", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const store = openSessionStore(dataDir);
  const sessionId = createSessionId();
  store.createSession({ id: sessionId, workspaceRoot, kind: "default" });

  const journal = new PresentationJournal();
  journal.append({ kind: "user", text: "Explain" });
  expect(journal.sequence).toBe(1);

  const c1 = journal.append({
    kind: "runtime",
    event: { kind: "assistant-chunk", text: "Hello " },
  });
  const c2 = journal.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "world" } });
  expect(journal.sequence).toBe(3);
  store.savePresentation(sessionId, journal.snapshotForPersistence());

  // Mid-stream acknowledge after persist drops only seq <= c1 and preserves c2 without duplication.
  journal.acknowledge(c1);
  store.savePresentation(sessionId, journal.snapshotForPersistence());

  const persisted = store.readPresentation(sessionId);
  expect(persisted.sequence).toBe(c2);
  expect(persisted.entries).toEqual([
    { sequence: c2, kind: "runtime", event: { kind: "assistant-chunk", text: "world" } },
  ]);
});

it("retains full unacknowledged history by default for Desktop/Web reconnect replay and enforces bounds when configured", () => {
  const desktop = new PresentationJournal();
  desktop.append({ kind: "user", text: "Long response" });
  for (let i = 0; i < 4_500; i += 1) {
    desktop.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "a" } });
  }
  const desktopSnap = desktop.snapshot();
  expect(desktopSnap.sequence).toBe(4_501);
  expect(desktopSnap.entries).toHaveLength(4_501);
  expect(desktopSnap.entries[0]).toEqual({ sequence: 1, kind: "user", text: "Long response" });

  const capped = new PresentationJournal(undefined, { maxEntries: 3 });
  for (let i = 1; i <= 3; i += 1) {
    capped.append({ kind: "user", text: `turn-${i}` });
  }
  expect(capped.truncated).toBe(false);
  expect(capped.snapshot().entries.map((entry) => entry.sequence)).toEqual([1, 2, 3]);

  // Exceeding the entry bound clears the partial journal and marks truncated instead of keeping a headless tail.
  for (let i = 4; i <= 10; i += 1) {
    capped.append({ kind: "user", text: `turn-${i}` });
  }
  const snap = capped.snapshot();
  expect(capped.truncated).toBe(true);
  expect(snap).toEqual({ sequence: 10, entries: [] });

  // Acknowledging up to the current sequence restores normal journaling for subsequent turns.
  capped.acknowledge(10);
  expect(capped.truncated).toBe(false);
  capped.append({ kind: "user", text: "turn-11" });
  expect(capped.snapshot()).toEqual({
    sequence: 11,
    entries: [{ sequence: 11, kind: "user", text: "turn-11" }],
  });

  const byteCapped = new PresentationJournal(undefined, { maxEntries: 100, maxBytes: 300 });
  for (let i = 1; i <= 10; i += 1) {
    byteCapped.append({
      kind: "runtime",
      event: { kind: "assistant-chunk", text: "x".repeat(60) },
    });
  }
  const byteSnap = byteCapped.snapshot();
  expect(byteCapped.truncated).toBe(true);
  expect(byteSnap).toEqual({ sequence: 10, entries: [] });

  const sequenceOnly = new PresentationJournal(undefined, { maxEntries: 0 });
  expect(sequenceOnly.append({ kind: "user", text: "hello" })).toBe(1);
  expect(
    sequenceOnly.append({ kind: "runtime", event: { kind: "assistant-chunk", text: "world" } }),
  ).toBe(2);
  expect(sequenceOnly.sequence).toBe(2);
  expect(sequenceOnly.snapshot()).toEqual({ sequence: 2, entries: [] });
  sequenceOnly.acknowledge(2);
  expect(() => sequenceOnly.acknowledge(3)).toThrow("Invalid presentation sequence");
});

it("applies a byte budget to a reopened tool journal and releases acknowledged bytes", () => {
  const desktop = new PresentationJournal();
  const start = (toolCallId: string) => ({
    kind: "runtime" as const,
    event: {
      kind: "tool-call-started" as const,
      toolCallId,
      toolName: "create_file",
      request: { content: "a".repeat(2_000) },
    },
  });
  const cursor = desktop.append(start("a"));
  desktop.append(start("b"));
  const cli = new PresentationJournal(desktop.snapshot(), { maxBytes: 10_000 });
  cli.acknowledge(cursor);
  cli.append(start("c"));
  expect(cli.snapshot().entries.map((entry) => entry.sequence)).toEqual([2, 3]);
  cli.append(start("d"));
  expect(cli.truncated).toBe(true);
  expect(cli.snapshot()).toEqual({ sequence: 4, entries: [] });
});

it("falls back cleanly to llmHistory across Desktop -> CLI -> Desktop when non-UI retention bounds overflow", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const store = openSessionStore(dataDir);
  const manager = sessionManager(dataDir);

  // 1. Desktop creates a session and checkpoints Turn 1 in the stored Desktop timeline.
  const created = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const desktopSession = (manager as unknown as { sessions: Map<string, any> }).sessions.get(
    created.sessionId,
  );
  const seq1 = desktopSession.runtimeResult.presentation.append({
    kind: "user",
    text: "Desktop turn 1",
    startsConversation: true,
  });
  const seq2 = desktopSession.runtimeResult.presentation.append({
    kind: "runtime",
    event: { kind: "assistant-chunk", text: "Desktop reply 1" },
  });
  desktopSession.runtimeResult.runtime.replaceHistory([
    { role: "user", content: createLlmMessageContentFromText("Desktop turn 1") },
    { role: "assistant", content: createLlmMessageContentFromText("Desktop reply 1") },
  ]);
  await desktopSession.runtimeResult.persist({ initialized: true });
  store.replaceTimeline(
    created.sessionId,
    [
      {
        id: "turn-1",
        userRow: { id: 1, content: "Desktop turn 1" },
        segments: [
          {
            id: "seg-1",
            rows: [{ id: 2, kind: "assistant-text", content: "Desktop reply 1" }],
          },
        ],
      },
    ],
    { presentationSequence: seq2 },
  );
  desktopSession.runtimeResult.presentation.acknowledge(seq2);
  await desktopSession.runtimeResult.persist({ initialized: true });
  expect(seq1).toBe(1);
  await manager.closeSession(created.sessionId);

  // 2. CLI reopens the same session and generates >500 unacknowledged presentation events.
  await manager.resumeSession(created.sessionId, workspaceRoot, "cli");
  const cliSession = (manager as unknown as { sessions: Map<string, any> }).sessions.get(
    created.sessionId,
  );
  cliSession.runtimeResult.presentation.append({ kind: "user", text: "CLI turn 2" });
  for (let i = 0; i < 600; i += 1) {
    cliSession.runtimeResult.presentation.append({
      kind: "runtime",
      event: { kind: "assistant-chunk", text: `chunk-${i} ` },
    });
  }
  cliSession.runtimeResult.runtime.replaceHistory([
    { role: "user", content: createLlmMessageContentFromText("Desktop turn 1") },
    { role: "assistant", content: createLlmMessageContentFromText("Desktop reply 1") },
    { role: "user", content: createLlmMessageContentFromText("CLI turn 2") },
    { role: "assistant", content: createLlmMessageContentFromText("CLI reply 2") },
  ]);
  expect(cliSession.runtimeResult.presentation.truncated).toBe(true);

  // Even before persist(), live exportArchive() omits the stale Desktop timeline and projects full llmHistory.
  const liveExport = manager.exportArchive(created.sessionId) as {
    desktopMessageTimeline?: unknown[];
    presentation: { sequence: number; entries: unknown[] };
    projectedMessages: Array<{ role: string; content: string }>;
  };
  expect(liveExport.desktopMessageTimeline).toBeUndefined();
  expect(liveExport.presentation.entries).toEqual([]);
  expect(liveExport.projectedMessages.map((m) => `${m.role}:${m.content}`)).toEqual([
    "user:Desktop turn 1",
    "assistant:Desktop reply 1",
    "user:CLI turn 2",
    "assistant:CLI reply 2",
  ]);

  // After persist() and close, stored timeline is cleared and session.loadStored projects full llmHistory.
  await cliSession.runtimeResult.persist({ initialized: true });
  await manager.closeSession(created.sessionId);
  expect(store.readTimeline(created.sessionId)).toBeUndefined();

  const storedDoc = (await executeStoredSessionCommand(
    "session.loadStored",
    { sessionId: created.sessionId },
    { spiritDataDir: dataDir, sessions: manager },
  )) as {
    desktopMessageTimeline: unknown[];
    projectedMessages: Array<{ role: string; content: string }>;
  };
  expect(storedDoc.desktopMessageTimeline).toEqual([]);
  expect(storedDoc.projectedMessages.map((m) => `${m.role}:${m.content}`)).toEqual([
    "user:Desktop turn 1",
    "assistant:Desktop reply 1",
    "user:CLI turn 2",
    "assistant:CLI reply 2",
  ]);

  // Direct projection sanity check with cleared timeline + empty entries also preserves all turns.
  const directProjected = projectConversationMessagesFromSession({
    timeline: store.readTimeline(created.sessionId)?.turns,
    presentationEntries: store.readPresentation(created.sessionId).entries,
    llmHistory: store.readArchive(created.sessionId).llmHistory,
  });
  expect(directProjected.map((m) => `${m.role}:${m.content}`)).toEqual([
    "user:Desktop turn 1",
    "assistant:Desktop reply 1",
    "user:CLI turn 2",
    "assistant:CLI reply 2",
  ]);
});

it("replays the foreground placeholder and completed summary without partial deltas", () => {
  const journal = new PresentationJournal();
  const begin = { kind: "begin-assistant-response", auxKind: "compacting" } as const;
  const progress = { kind: "update-pending-assistant-compaction", text: "Working" } as const;
  const final = { ...progress, text: "Completed summary", finalized: true } as const;
  for (const event of [begin, progress, final]) journal.append({ kind: "runtime", event });
  expect(journal.snapshot().entries).toEqual([
    { kind: "runtime", sequence: 1, event: begin },
    { kind: "runtime", sequence: 3, event: final },
  ]);
});
