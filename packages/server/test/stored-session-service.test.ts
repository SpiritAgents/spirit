import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { closeSessionStore, openSessionStore } from "@spiritagent/sessions/store/session-store";

import { HostService } from "../src/host-service.js";
import { SessionManager } from "../src/session-manager.js";
import type {
  StoredSessionDocument,
  StoredSessionListItem,
} from "@spiritagent/api/stored-sessions";

import { executeStoredSessionCommand } from "../src/stored-session-service.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});

function sse(text: string): Response {
  const chunk = {
    id: "fixture-completion",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function fixture() {
  // Short names keep the task owner socket path within the platform limit.
  const root = await mkdtemp(path.join(tmpdir(), "ss-"));
  const dataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w");
  await Promise.all([mkdir(dataDir), mkdir(workspaceRoot)]);
  await writeFile(
    path.join(dataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "fixture-key" } },
          models: [{ name: "fixture-model" }],
        },
      ],
      activeModel: { providerId: "fixture", name: "fixture-model" },
    }),
  );
  setLlmFetchTransportOverrideForTests(() => Promise.resolve(sse("Reply.")));
  const finished: string[] = [];
  const manager = new SessionManager(dataDir, {
    broadcastRuntimeEvent: () => {},
    broadcastTurnFinished: (sessionId) => finished.push(sessionId),
    broadcastSnapshot: () => {},
    broadcastTrustRequest: () => {},
    broadcastFileChange: () => {},
  });
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  cleanups.push(() => closeSessionStore(dataDir));
  cleanups.push(() => manager.shutdown());
  const call = <T>(method: string, params: Record<string, unknown> = {}) =>
    executeStoredSessionCommand(method, params, {
      spiritDataDir: dataDir,
      sessions: manager,
    }) as Promise<T>;
  const turn = async (
    sessionId: string,
    text: string,
    rewind?: { messageId: number; messageIndex: number; timelineTurns: number },
  ) => {
    const before = finished.length;
    await manager.submitUserTurn(sessionId, { text, ...(rewind ? { rewind } : {}) });
    await assertEventually(() => finished.length > before);
  };
  return { dataDir, workspaceRoot, manager, call, turn };
}

async function assertEventually(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("condition was not met in time");
}

function userTexts(document: StoredSessionDocument): string[] {
  return document.llmHistory
    .filter((entry) => entry.role === "user")
    .map((entry) => {
      const part = Array.isArray(entry.content) ? entry.content[0] : undefined;
      const text = part && part.type === "text" ? part.text : "";
      return text.replace(/^<user_message_at>[^\n]*\n/u, "");
    });
}

test("lists a session by ID with a seed title once it has a turn, and not before", async () => {
  const { workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });

  assert.deepEqual(await call<StoredSessionListItem[]>("session.listStored"), []);
  await turn(sessionId, "Explain the storage layout");

  const listed = await call<StoredSessionListItem[]>("session.listStored");
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.sessionId, sessionId);
  assert.equal(listed[0]?.workspaceRoot, workspaceRoot);
  assert.ok(listed[0]?.displayName.startsWith("Explain the storage"));
  assert.ok(listed[0]?.transcriptPath.endsWith("transcript.jsonl"));
});

test("loads and exports a stored session after the daemon closed it", async () => {
  const { workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, "First question");
  await manager.pushDesktopTimeline(sessionId, {
    turnCount: 1,
    turns: [{ position: 0, turn: { turnId: 1 } }],
    presentationSequence: 1,
  });
  await manager.closeSession(sessionId);

  const document = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  assert.deepEqual(userTexts(document), ["First question"]);
  assert.deepEqual(document.desktopMessageTimeline, [{ turnId: 1 }]);
  const exported = await call<{ session: { id: string }; archive: { llmHistory: unknown[] } }>(
    "session.exportStored",
    { sessionId },
  );
  assert.equal(exported.session.id, sessionId);
  assert.equal(exported.archive.llmHistory.length, document.llmHistory.length);
  await assert.rejects(
    call("session.loadStored", { sessionId: "00000000-0000-4000-8000-000000000000" }),
    /Stored session not found/u,
  );
});

test("reopening a stored session by ID restores it and is idempotent while it is live", async () => {
  const { workspaceRoot, manager, turn } = await fixture();
  const created = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(created.sessionId, "Remember this");
  await manager.closeSession(created.sessionId);

  const [first, second] = await Promise.all([
    manager.createSession({ workspaceRoot, hostKind: "desktop", sessionId: created.sessionId }),
    manager.createSession({ workspaceRoot, hostKind: "desktop", sessionId: created.sessionId }),
  ]);

  assert.equal(first.sessionId, created.sessionId);
  assert.equal(second.sessionId, created.sessionId);
  assert.equal(first.restoredFromDisk, true);
  assert.equal(manager.getSession(created.sessionId)?.sessionId, created.sessionId);
});

test("renames and pins a session whether it is live or closed", async () => {
  const { workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, "Original");

  await call("session.updateStored", { sessionId, title: "Live Rename", pinned: true });
  assert.equal(manager.getSession(sessionId)?.title, "Live Rename");
  await manager.closeSession(sessionId);
  const closed = await call<StoredSessionListItem>("session.updateStored", {
    sessionId,
    title: "Closed Rename",
    pinned: false,
  });

  assert.equal(closed.displayName, "Closed Rename");
  assert.equal(closed.pinnedAtUnixMs, undefined);
});

test("imports a forked archive as a new stored session", async () => {
  const { workspaceRoot, call } = await fixture();
  const imported = await call<StoredSessionListItem>("session.importStored", {
    workspaceRoot,
    title: "Fork",
    archive: {
      messages: [],
      assistantAux: [],
      llmHistory: [{ role: "user", content: [{ type: "text", text: "Forked question" }] }],
    },
    desktopMessageTimeline: [{ turnId: 1 }],
  });

  const document = await call<StoredSessionDocument>("session.loadStored", {
    sessionId: imported.sessionId,
  });
  assert.equal(document.displayName, "Fork");
  assert.deepEqual(userTexts(document), ["Forked question"]);
  assert.deepEqual(document.desktopMessageTimeline, [{ turnId: 1 }]);
});

test("imports a session under a given ID with its kind and client state", async () => {
  const { dataDir, workspaceRoot, call } = await fixture();
  const sessionId = randomUUID();
  const imported = await call<StoredSessionListItem>("session.importStored", {
    sessionId,
    kind: "side-chat",
    workspaceRoot,
    title: "Side chat",
    sourceSessionId: "source-session",
    clientState: { paneId: "pane-a" },
    archive: { messages: [], assistantAux: [], llmHistory: [] },
  });
  assert.equal(imported.sessionId, sessionId);
  assert.equal(imported.kind, "side-chat");

  const document = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  assert.deepEqual(document.clientState, { paneId: "pane-a" });
  assert.equal(
    openSessionStore(dataDir).getSession(sessionId)?.origin?.sourceSessionId,
    "source-session",
  );
  // A side chat is stored but is not part of the session list.
  assert.deepEqual(await call("session.listStored"), []);

  const archive = { messages: [], assistantAux: [], llmHistory: [] };
  await assert.rejects(
    call("session.importStored", { sessionId, workspaceRoot, archive }),
    /already in use/u,
  );
  await assert.rejects(
    call("session.importStored", { sessionId: "not-a-session-id", workspaceRoot, archive }),
    /invalid or already in use/u,
  );
  await assert.rejects(
    call("session.importStored", { kind: "subagent", workspaceRoot, archive }),
    /invalid kind/u,
  );
});

test("todos are part of the stored session: a restart keeps them and a rewind restores them", async () => {
  const { dataDir, workspaceRoot, manager, turn } = await fixture();
  const host = new HostService(dataDir, manager);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, "First", { messageId: 1, messageIndex: 0, timelineTurns: 0 });
  await host.handle("host.replaceSessionTodos", {
    sessionId,
    records: [{ id: "a", title: "Before the second turn", status: "pending" }],
  });
  await turn(sessionId, "Second", { messageId: 3, messageIndex: 2, timelineTurns: 1 });
  await host.handle("host.replaceSessionTodos", {
    sessionId,
    records: [
      { id: "a", title: "Before the second turn", status: "completed" },
      { id: "b", title: "After the second turn", status: "pending" },
    ],
  });

  // A new daemon on the same data directory reads the same todos.
  await manager.shutdown();
  closeSessionStore(dataDir);
  const restarted = new SessionManager(dataDir, {
    broadcastRuntimeEvent: () => {},
    broadcastTurnFinished: () => {},
    broadcastSnapshot: () => {},
    broadcastTrustRequest: () => {},
    broadcastFileChange: () => {},
  });
  cleanups.push(() => restarted.shutdown());
  const restartedHost = new HostService(dataDir, restarted);
  assert.deepEqual(
    (
      (await restartedHost.handle("host.listSessionTodos", { sessionId })) as {
        todos: { title: string }[];
      }
    ).todos.map((todo) => todo.title),
    ["Before the second turn", "After the second turn"],
  );

  // A rewind applies to the live session, so the restarted daemon reopens it first.
  const reopened = await restarted.createSession({ workspaceRoot, hostKind: "cli", sessionId });
  assert.equal(reopened.restoredFromDisk, true);
  const result = (await executeStoredSessionCommand(
    "session.rewind",
    { sessionId, messageId: 3 },
    { spiritDataDir: dataDir, sessions: restarted },
  )) as { todos: { title: string; status: string }[] };
  assert.deepEqual(
    result.todos.map((todo) => [todo.title, todo.status]),
    [["Before the second turn", "pending"]],
  );
  assert.deepEqual(
    openSessionStore(dataDir)
      .readTodos(sessionId)
      .map((todo) => todo.title),
    ["Before the second turn"],
  );
});

test("deletes a stored session and refuses while it is busy", async () => {
  const { dataDir, workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, "Delete me");

  assert.deepEqual(await call("session.deleteStored", { sessionId }), { deleted: true });

  assert.equal(manager.getSession(sessionId), undefined);
  assert.equal(openSessionStore(dataDir).getSession(sessionId), undefined);
  assert.deepEqual(await call("session.listStored"), []);
});

test("rewinds a session to the state before a message and restores changed files", async () => {
  const { dataDir, workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, "First", { messageId: 1, messageIndex: 0, timelineTurns: 0 });
  await manager.pushDesktopTimeline(sessionId, {
    turnCount: 1,
    turns: [{ position: 0, turn: { turnId: 1 } }],
    presentationSequence: 1,
  });
  await turn(sessionId, "Second", { messageId: 3, messageIndex: 2, timelineTurns: 1 });
  const filePath = path.join(workspaceRoot, "note.txt");
  await writeFile(filePath, "after");
  await openSessionStore(dataDir).recordFileChange(sessionId, {
    kind: "edit_file",
    path: "note.txt",
    resolvedPath: filePath,
    toolName: "edit_file",
    request: { name: "edit_file", path: "note.txt" },
    before: { exists: true, file: true, content: "before" },
    after: { exists: true, file: true, content: "after" },
    createdAtUnixMs: Date.now(),
  });

  const loaded = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  assert.deepEqual(loaded.rewindableMessageIds, [1, 3]);
  const result = await call<{
    desktopMessageTimeline: unknown[];
    rewindableMessageIds: number[];
    restored: number;
  }>("session.rewind", { sessionId, messageId: 3 });

  assert.equal(result.restored, 1);
  assert.equal(await readFile(filePath, "utf8"), "before");
  assert.deepEqual(result.desktopMessageTimeline, [{ turnId: 1 }]);
  assert.deepEqual(result.rewindableMessageIds, [1]);
  const rewound = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  assert.deepEqual(userTexts(rewound), ["First"]);
  await assert.rejects(
    call("session.rewind", { sessionId, messageId: 3 }),
    /no rewind checkpoint/u,
  );
});

test("stored-session forks preserve every approval level", async () => {
  const { call } = await fixture();
  for (const approvalLevel of ["default", "auto-approval", "bypass-approval"] as const) {
    const result = await call<{ archive: { approvalLevel?: string } }>("session.fork", {
      archive: {
        messages: [
          { role: "user", content: "Question" },
          { role: "assistant", content: "Answer" },
        ],
        assistantAux: [],
        llmHistory: [
          { role: "user", content: "Question" },
          { role: "assistant", content: "Answer" },
        ],
        subagentSessions: [],
        loopEnabled: false,
        approvalLevel,
      },
      desktopMessages: [
        { id: 1, role: "user", content: "Question", pending: false },
        { id: 2, role: "assistant", content: "Answer", pending: false },
      ],
      anchorIndex: 1,
    });
    assert.equal(result.archive.approvalLevel, approvalLevel);
  }
});
