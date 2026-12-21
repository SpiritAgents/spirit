import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";

import {
  createLlmMessageContentFromText,
  setLlmFetchTransportOverrideForTests,
} from "@spiritagent/agent-core";
import { closeSessionStore, openSessionStore } from "@spiritagent/sessions/store/session-store";

import { HostService } from "../src/host-service.js";
import type {
  StoredSessionDocument,
  StoredSessionListItem,
} from "@spiritagent/api/stored-sessions";

import { executeStoredSessionCommand } from "../src/stored-session-service.js";

import { jsonSchemaResponse, response } from "./model-responses.js";
import { sessionFixture, sessionManager, turnManager } from "./session-fixture.js";

async function fixture() {
  const { dataDir, workspaceRoot } = await sessionFixture();
  setLlmFetchTransportOverrideForTests(async (_url, init) =>
    JSON.parse(String(init?.body)).stream ? response("Reply.") : jsonSchemaResponse({ title: "" }),
  );
  const { manager, turn } = turnManager(dataDir);
  const call = <T>(method: string, params: Record<string, unknown> = {}) =>
    executeStoredSessionCommand(method, params, {
      spiritDataDir: dataDir,
      sessions: manager,
    }) as Promise<T>;
  return { dataDir, workspaceRoot, manager, call, turn };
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

test("lists a draft after its first turn, exports it offline and reopens it once before deletion", async () => {
  const { dataDir, workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });

  assert.deepEqual(await call<StoredSessionListItem[]>("session.listStored"), []);
  await turn(sessionId, { text: "Explain the storage layout" });

  const listed = await call<StoredSessionListItem[]>("session.listStored");
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.sessionId, sessionId);
  assert.equal(listed[0]?.workspaceRoot, workspaceRoot);
  assert.ok(listed[0]?.displayName.startsWith("Explain the storage"));
  await manager.pushDesktopTimeline(sessionId, {
    turnCount: 1,
    turns: [{ position: 0, turn: { turnId: 1 } }],
    presentationSequence: 1,
  });
  await manager.closeSession(sessionId);

  const document = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  assert.deepEqual(userTexts(document), ["Explain the storage layout"]);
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

  const [first, second] = await Promise.all([
    manager.createSession({ workspaceRoot, hostKind: "desktop", sessionId }),
    manager.createSession({ workspaceRoot, hostKind: "desktop", sessionId }),
  ]);

  assert.equal(first.sessionId, sessionId);
  assert.equal(second.sessionId, sessionId);
  assert.equal(first.restoredFromDisk, true);
  assert.deepEqual(await call("session.deleteStored", { sessionId }), { deleted: true });
  assert.equal(manager.getSession(sessionId), undefined);
  assert.equal(openSessionStore(dataDir).getSession(sessionId), undefined);
  assert.deepEqual(await call("session.listStored"), []);
});

test("replays only journal entries after a timeline saved before acknowledgement", async () => {
  const { dataDir, workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, { text: "First" });
  await manager.closeSession(sessionId);
  const store = openSessionStore(dataDir);
  const first = store.readPresentation(sessionId).entries.find((entry) => entry.kind === "user");
  assert.ok(first);
  store.replaceTimeline(
    sessionId,
    [
      {
        turnId: 1,
        createdOrder: 0,
        userRow: {
          turnId: 1,
          rowId: 1,
          messageId: 1,
          createdOrder: 0,
          kind: "user",
          content: "First",
        },
        segments: [],
      },
    ],
    { presentationSequence: first.sequence },
  );

  const document = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  assert.deepEqual(
    document.projectedMessages?.map((message) => message.content),
    ["First", "Reply."],
  );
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
  await turn(sessionId, {
    text: "First",
    rewind: { messageId: 1, messageIndex: 0, timelineTurns: 0 },
  });
  await host.handle("host.replaceSessionTodos", {
    sessionId,
    records: [{ id: "a", title: "Before the second turn", status: "pending" }],
  });
  await turn(sessionId, {
    text: "Second",
    rewind: { messageId: 3, messageIndex: 2, timelineTurns: 1 },
  });
  await host.handle("host.replaceSessionTodos", {
    sessionId,
    records: [
      { id: "a", title: "Before the second turn", status: "completed" },
      { id: "b", title: "After the second turn", status: "pending" },
    ],
  });

  await manager.shutdown();
  closeSessionStore(dataDir);
  const restarted = sessionManager(dataDir);
  const restartedHost = new HostService(dataDir, restarted);
  assert.deepEqual(
    (
      (await restartedHost.handle("host.listSessionTodos", { sessionId })) as {
        todos: { title: string }[];
      }
    ).todos.map((todo) => todo.title),
    ["Before the second turn", "After the second turn"],
  );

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

test("rewinds a session to the state before a message and restores changed files", async () => {
  const { dataDir, workspaceRoot, manager, call, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await turn(sessionId, {
    text: "First",
    rewind: { messageId: 1, messageIndex: 0, timelineTurns: 0 },
  });
  await manager.pushDesktopTimeline(sessionId, {
    turnCount: 1,
    turns: [{ position: 0, turn: { turnId: 1 } }],
    presentationSequence: 1,
  });
  await turn(sessionId, {
    text: "Second",
    rewind: { messageId: 3, messageIndex: 2, timelineTurns: 1 },
  });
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

test("stored-session forks preserve every approval level and reject invalid anchorIndex", async () => {
  const { call } = await fixture();
  for (const approvalLevel of ["default", "bypass-approval"] as const) {
    const result = await call<{ archive: { approvalLevel?: string }; desktopMessages: unknown[] }>(
      "session.fork",
      {
        archive: {
          messages: [
            { role: "user", content: "Question" },
            { role: "assistant", content: "Answer" },
          ],
          assistantAux: [],
          llmHistory: [
            { role: "user", content: createLlmMessageContentFromText("Question") },
            { role: "assistant", content: createLlmMessageContentFromText("Answer") },
          ],
          subagentSessions: [],
          approvalLevel,
        },
        desktopMessages: [
          { id: 1, role: "user", content: "Question", pending: false },
          { id: 2, role: "assistant", content: "Answer", pending: false },
        ],
        anchorIndex: 1,
      },
    );
    assert.equal(result.archive.approvalLevel, approvalLevel);
    assert.equal(result.desktopMessages.length, 2);
  }
  await assert.rejects(
    call("session.fork", {
      archive: { messages: [], assistantAux: [], llmHistory: [] },
      desktopMessages: [],
      anchorIndex: -1,
    }),
    /invalid anchorIndex/u,
  );
});

test("supports includeProjectedMessages=false on loadStored, push-down filters on listStored, and explicit gitBranch on importStored", async () => {
  const { dataDir, workspaceRoot, call } = await fixture();
  const otherWorkspace = path.join(path.dirname(workspaceRoot), "other-ws");
  const archive = { messages: [], assistantAux: [], llmHistory: [] };

  const idA = randomUUID();
  const idB = randomUUID();
  const idC = randomUUID();
  const importedA = await call<StoredSessionListItem>("session.importStored", {
    sessionId: idA,
    workspaceRoot,
    title: "Session A",
    gitBranch: "feat/a",
    archive,
    desktopMessageTimeline: [{ turnId: 1 }],
  });
  assert.equal(importedA.gitBranch, "feat/a");

  const importedB = await call<StoredSessionListItem>("session.importStored", {
    sessionId: idB,
    workspaceRoot,
    title: "Session B",
    gitBranch: null,
    archive,
  });
  assert.equal(importedB.gitBranch, undefined);

  await call<StoredSessionListItem>("session.importStored", {
    sessionId: idC,
    workspaceRoot: otherWorkspace,
    title: "Session C",
    gitBranch: "feat/a",
    archive,
  });

  const store = openSessionStore(dataDir);
  store.updateSession(idA, { updatedAtUnixMs: 1_000 });
  store.updateSession(idB, { updatedAtUnixMs: 2_000 });
  store.updateSession(idC, { updatedAtUnixMs: 3_000 });

  // Filter by workspaceRoot, gitBranch, modifiedSinceUnixMs, and limit.
  const byWorkspace = await call<StoredSessionListItem[]>("session.listStored", {
    workspaceRoot,
  });
  assert.deepEqual(
    byWorkspace.map((s) => s.sessionId),
    [idB, idA],
  );

  const byBranch = await call<StoredSessionListItem[]>("session.listStored", {
    workspaceRoot,
    gitBranch: "feat/a",
  });
  assert.deepEqual(
    byBranch.map((s) => s.sessionId),
    [idA],
  );

  const byModifiedSince = await call<StoredSessionListItem[]>("session.listStored", {
    modifiedSinceUnixMs: 2_000,
  });
  assert.deepEqual(
    byModifiedSince.map((s) => s.sessionId),
    [idC, idB],
  );

  const limited = await call<StoredSessionListItem[]>("session.listStored", { limit: 1 });
  assert.deepEqual(
    limited.map((s) => s.sessionId),
    [idC],
  );

  // includeProjectedMessages: false omits projectedMessages while default keeps it.
  const withoutProjection = await call<StoredSessionDocument>("session.loadStored", {
    sessionId: idA,
    includeProjectedMessages: false,
  });
  assert.equal("projectedMessages" in withoutProjection, false);
  assert.deepEqual(withoutProjection.desktopMessageTimeline, [{ turnId: 1 }]);

  const withDefault = await call<StoredSessionDocument>("session.loadStored", {
    sessionId: idA,
  });
  assert.ok(Array.isArray(withDefault.projectedMessages));
});
