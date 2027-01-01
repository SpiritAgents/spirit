import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, vi } from "vitest";

import {
  createLlmMessageContentFromText,
  setLlmFetchTransportOverrideForTests,
  type ChatArchive,
} from "@spiritagent/agent-core";
import { sessionsDatabasePath } from "@spiritagent/config/data-paths";
import { nestedThreadCallId } from "@spiritagent/sessions";
import { DesktopMessageTimeline } from "@spiritagent/sessions/host/message-timeline";
import { normalizeTimelineSnapshotForPersistence } from "@spiritagent/sessions/host/chat-schema";
import { closeSessionStore, openSessionStore } from "@spiritagent/sessions/store/session-store";

import { HostService } from "../src/host-service.js";
import type {
  StoredSessionDocument,
  StoredSessionListItem,
} from "@spiritagent/api/stored-sessions";

import { forkSession } from "../src/session-fork.js";
import { executeStoredSessionCommand } from "../src/stored-session-service.js";

import { isTitleRequest, titleResponse, response } from "./model-responses.js";
import { sessionFixture, sessionManager, turnManager } from "./session-fixture.js";

async function fixture() {
  const { dataDir, workspaceRoot } = await sessionFixture();
  setLlmFetchTransportOverrideForTests(async (_url, init) =>
    isTitleRequest(JSON.parse(String(init?.body))) ? titleResponse() : response("Reply."),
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
    { sessionId, messageId: 3, view: "conversation" },
    { spiritDataDir: dataDir, sessions: restarted },
  )) as {
    todos: { title: string; status: string }[];
    turnCount: number;
    projectedMessages: unknown[];
  };
  assert.ok(Array.isArray(result.projectedMessages));
  assert.ok(Number.isInteger(result.turnCount));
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
    presentationSequence: number;
  }>("session.rewind", { sessionId, messageId: 3 });
  assert.ok(Number.isInteger(result.presentationSequence));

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

test("an in-memory fork inherits routing and isolates nested provider data", () => {
  const messages = [{ role: "assistant", providerState: { data: { values: [1] } } }];
  const branch = forkSession({
    sourceSessionId: randomUUID(),
    target: "ephemeral",
    promptCacheKey: "spirit:parent",
    snapshot: () => ({ messages }),
  });
  branch.snapshot.messages[0]!.providerState.data.values.push(2);
  assert.deepEqual(messages[0]!.providerState.data.values, [1]);
  assert.notEqual(branch.sessionId, branch.sourceSessionId);
  assert.equal(branch.promptCacheKey, "spirit:parent");
});

test("session forks keep complete provider history, approval level and cache lineage after parent deletion", async () => {
  const { call, dataDir, workspaceRoot } = await fixture();
  const store = openSessionStore(dataDir);
  for (const approvalLevel of ["default", "bypass-approval"] as const) {
    const sessionId = randomUUID();
    store.createSession({
      id: sessionId,
      workspaceRoot,
      approvalLevel,
      title: "Plan",
      modelRef: { providerId: "fixture", name: "fixture-model" },
      clientState: {
        contextUsage: { tokens: 800 },
        paneId: "original",
        queuedUserTurns: [{ text: "Unsent" }],
      },
    });
    const archive = {
      messages: [],
      assistantAux: [],
      llmHistory: [
        { role: "user" as const, content: createLlmMessageContentFromText("Question") },
        {
          role: "assistant" as const,
          content: createLlmMessageContentFromText("Answer"),
          providerState: {
            producer: { instanceId: "fixture", model: "fixture-model" },
            data: { responseId: "a" },
          },
        },
        { role: "user" as const, content: createLlmMessageContentFromText("Interrupted") },
      ],
    };
    store.saveArchive(sessionId, archive);
    const first = await call<StoredSessionListItem>("session.fork", { sessionId });
    const second = await call<StoredSessionListItem>("session.fork", {
      sessionId: first.sessionId,
    });
    await store.deleteSession(first.sessionId);
    await store.deleteSession(sessionId);
    const copy = store.requireSession(second.sessionId);
    assert.equal(copy.origin?.promptCacheKey, "spirit:" + sessionId);
    assert.equal(copy.approvalLevel, approvalLevel);
    assert.equal(copy.modelRef?.name, "fixture-model");
    assert.equal(copy.title, "(2) Plan");
    assert.deepEqual(copy.clientState, { contextUsage: { tokens: 800 } });
    assert.deepEqual(store.readArchive(copy.id).llmHistory, archive.llmHistory);
    await assert.rejects(
      call("session.fork", { sessionId: copy.id, anchor: { messageId: 99 } }),
      /invalid fork anchor/i,
    );
  }
});

test("forking a manual summary restores its own compacted history and side state", async () => {
  const { call, dataDir, workspaceRoot, manager, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const store = openSessionStore(dataDir);
  const host = new HostService(dataDir, manager);
  await turn(sessionId, { text: "Inspect" });
  let summarizing = false;
  setLlmFetchTransportOverrideForTests(async (_url, init) =>
    isTitleRequest(JSON.parse(String(init?.body)))
      ? titleResponse()
      : response(summarizing ? JSON.stringify({ summary: "Reply." }) : "Reply."),
  );
  const compact = async () => {
    summarizing = true;
    await manager.compactHistory(sessionId);
    await vi.waitFor(() => assert.equal(manager.snapshot(sessionId).isBusy, false));
    summarizing = false;
  };
  await compact();
  const history = store.readArchive(sessionId).llmHistory;
  await host.handle("host.replaceSessionTodos", {
    sessionId,
    records: [{ id: "later", title: "Later", status: "pending" }],
  });
  await turn(sessionId, { text: "Review" });
  await compact();
  await turn(sessionId, { text: "Continue" });
  await manager.closeSession(sessionId);
  const document = await call<StoredSessionDocument>("session.loadStored", { sessionId });
  const rows = document.projectedMessages!;
  const card = { compaction: "Reply.", manualCompaction: true };
  assert.deepEqual(
    rows.map((row) => row.aux ?? row.content),
    ["Inspect", "Reply.", card, "Review", "Reply.", card, "Continue", "Reply."],
  );
  const branch = await call<StoredSessionListItem>("session.fork", {
    sessionId,
    anchor: { messageId: rows[2]!.id },
  });
  assert.deepEqual(store.readArchive(branch.sessionId).llmHistory, history);
  assert.deepEqual(store.readTodos(branch.sessionId), []);
  const copy = await call<StoredSessionDocument>("session.loadStored", {
    sessionId: branch.sessionId,
  });
  assert.deepEqual(copy.projectedMessages!.at(-1)?.aux, card);
});

test("historical forks retain the source turn's history and todos across compaction and repeated answers", async () => {
  const { call, dataDir, workspaceRoot, manager, turn } = await fixture();
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const store = openSessionStore(dataDir);
  const host = new HostService(dataDir, manager);
  await host.handle("host.replaceSessionTodos", {
    sessionId,
    records: [{ id: "a", title: "Earlier", status: "pending" }],
  });
  await turn(sessionId, {
    text: "First",
    rewind: { messageId: 1, messageIndex: 0, timelineTurns: 0 },
  });
  const firstHistory = store.readArchive(sessionId).llmHistory;
  await host.handle("host.replaceSessionTodos", { sessionId, records: [] });
  await turn(sessionId, {
    text: "Second",
    rewind: { messageId: 3, messageIndex: 2, timelineTurns: 1 },
  });
  await manager.closeSession(sessionId);
  const projected = (await call<StoredSessionDocument>("session.loadStored", { sessionId }))
    .projectedMessages!;
  let id = 1;
  const timeline = DesktopMessageTimeline.fromMessages(projected, {
    allocateMessageId: () => id++,
  });
  store.replaceTimeline(sessionId, normalizeTimelineSnapshotForPersistence(timeline.snapshot()), {
    presentationSequence: store.readPresentation(sessionId).sequence,
  });
  const selected = projected.find((message) => message.content.trim() === "Reply.")!;
  store.saveArchive(sessionId, {
    messages: [],
    assistantAux: [],
    llmHistory: [{ role: "user", content: createLlmMessageContentFromText("Summary") }],
  });
  const full = await call<StoredSessionListItem>("session.fork", { sessionId });
  await store.deleteSession(sessionId);
  const answer = await call<StoredSessionListItem>("session.fork", {
    sessionId: full.sessionId,
    anchor: { messageId: selected.id },
  });
  assert.deepEqual(store.readArchive(answer.sessionId).llmHistory, firstHistory);
  assert.equal(store.readTodos(answer.sessionId)[0]?.title, "Earlier");
  assert.deepEqual(
    userTexts(
      await call<StoredSessionDocument>("session.loadStored", { sessionId: full.sessionId }),
    ),
    ["Summary"],
  );
});

test("a historical tool fork after compaction keeps the whole call batch and stops before its answer", async () => {
  const { call, dataDir, workspaceRoot } = await fixture();
  const store = openSessionStore(dataDir);
  const sessionId = randomUUID();
  store.createSession({ id: sessionId, workspaceRoot });
  const toolCalls = ["first", "second"].map((id) => ({
    id,
    name: "shell",
    argumentsJson: JSON.stringify({ command: "pwd" }),
  }));
  const batch = [
    { role: "user" as const, content: createLlmMessageContentFromText("Inspect") },
    { role: "assistant" as const, content: createLlmMessageContentFromText(""), toolCalls },
    ...toolCalls.map(({ id }) => ({
      role: "tool" as const,
      toolCallId: id,
      content: createLlmMessageContentFromText(JSON.stringify({ exitCode: 0 })),
    })),
  ];
  store.saveArchive(sessionId, {
    messages: [],
    assistantAux: [],
    llmHistory: [...batch, { role: "assistant", content: createLlmMessageContentFromText("Done") }],
    nestedAgentsSeen: { "/workspace/later/AGENTS.md": "hash" },
  });
  store.saveForkPoint(sessionId, "Done");
  const projected = (await call<StoredSessionDocument>("session.loadStored", { sessionId }))
    .projectedMessages!;
  let id = 1;
  const timeline = DesktopMessageTimeline.fromMessages(projected, {
    allocateMessageId: () => id++,
  });
  store.replaceTimeline(sessionId, normalizeTimelineSnapshotForPersistence(timeline.snapshot()));
  const selected = projected.find((message) => message.tool?.toolCallId === "first")!;
  store.saveArchive(sessionId, {
    messages: [],
    assistantAux: [],
    llmHistory: [{ role: "user", content: createLlmMessageContentFromText("Summary") }],
  });
  const fork = await call<StoredSessionListItem>("session.fork", {
    sessionId,
    anchor: { messageId: selected.id },
  });
  assert.deepEqual(store.readArchive(fork.sessionId).llmHistory, batch);
  assert.equal(store.readArchive(fork.sessionId).nestedAgentsSeen, undefined);
});

test("forks freeze native child and nested histories without linking live sessions", async () => {
  const { call, dataDir, workspaceRoot } = await fixture();
  const store = openSessionStore(dataDir);
  const sessionId = randomUUID();
  store.createSession({ id: sessionId, workspaceRoot });
  function child(parentSessionId: string, parentToolCallId: string) {
    const id = randomUUID();
    store.createSession({
      id,
      workspaceRoot,
      kind: "subagent",
      origin: { subagentOrigin: { parentSessionId, parentToolCallId } },
    });
    store.updateSession(id, { initialized: true });
    return id;
  }
  function save(id: string, text: string, callId?: string) {
    const llmHistory: ChatArchive["llmHistory"] = [
      { role: "user", content: createLlmMessageContentFromText("Inspect") },
    ];
    if (callId) {
      llmHistory.push(
        {
          role: "assistant",
          content: [],
          toolCalls: [{ id: callId, name: "tool_call", argumentsJson: "{}" }],
        },
        { role: "tool", toolCallId: callId, content: createLlmMessageContentFromText("Created") },
      );
    }
    llmHistory.push({ role: "assistant", content: createLlmMessageContentFromText(text) });
    store.saveArchive(id, { messages: [], assistantAux: [], llmHistory });
    return llmHistory;
  }
  const direct = child(sessionId, "first");
  const nested = child(direct, "inner");
  save(sessionId, "Done", "first");
  const directHistory = save(direct, "Child", "inner");
  const early = save(nested, "Earlier");
  store.saveForkPoint(sessionId, "Done");
  const late = save(nested, "Later");
  const full = await call<StoredSessionListItem>("session.fork", { sessionId });
  for (const id of [sessionId, direct, nested]) await store.deleteSession(id);
  const document = await call<StoredSessionDocument>("session.loadStored", {
    sessionId: full.sessionId,
  });
  const selected = document.projectedMessages!.find(
    (message) => message.tool?.toolCallId === "first",
  )!;
  const historical = await call<StoredSessionListItem>("session.fork", {
    sessionId: full.sessionId,
    anchor: { messageId: selected.id },
  });
  for (const [fork, expected] of [
    [full, late],
    [historical, early],
  ] as const) {
    const entries = store.readArchive(fork.sessionId).subagentSessions!;
    assert.equal(entries.length, 2);
    assert.deepEqual(
      entries.find(({ summary }) => summary.parentToolCallId === "first")?.llmHistory,
      directHistory,
    );
    assert.deepEqual(
      entries.find(
        ({ summary }) => summary.parentToolCallId === nestedThreadCallId(direct, "inner"),
      )?.llmHistory,
      expected,
    );
  }
  assert.deepEqual(store.listSessions({ kinds: ["subagent"] }), []);
});

test("historical forks resolve task notices and provider tool cards to their model messages", async () => {
  const { call, dataDir, workspaceRoot } = await fixture();
  const store = openSessionStore(dataDir);
  const sessionId = randomUUID();
  store.createSession({ id: sessionId, workspaceRoot });
  const notice = "Background task completed.";
  const archive: ChatArchive = {
    messages: [],
    assistantAux: [],
    backgroundTaskNotifications: [
      {
        content: notice,
        restored: true,
        task: {
          version: 1,
          id: "task",
          runtimeId: "main",
          toolCallId: "run",
          kind: "execute",
          input: "inspect",
          argumentsJson: "{}",
          owner: { id: "owner", pid: 1 },
          ownerSessionId: sessionId,
          status: "completed",
          background: true,
          outputPath: "output",
          startedAtUnixMs: 1,
          updatedAtUnixMs: 2,
          elapsedMs: 1,
          terminalEventId: "complete",
        },
      },
    ],
    llmHistory: [
      { role: "user", content: createLlmMessageContentFromText(notice) },
      {
        role: "assistant",
        content: [{ type: "provider-tool", id: "lookup", name: "lookup", status: "done" }],
      },
      { role: "assistant", content: createLlmMessageContentFromText("Done") },
    ],
  };
  store.saveArchive(sessionId, archive);
  store.saveForkPoint(sessionId, "Done");
  const projected = (await call<StoredSessionDocument>("session.loadStored", { sessionId }))
    .projectedMessages!;
  const timeline = DesktopMessageTimeline.fromMessages(
    [
      projected[0]!,
      {
        id: 3,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "lookup",
          toolName: "lookup",
          phase: "succeeded",
          headline: "Lookup",
          detailLines: [],
        },
      },
      projected.at(-1)!,
    ],
    { allocateMessageId: () => 4 },
  );
  store.replaceTimeline(sessionId, normalizeTimelineSnapshotForPersistence(timeline.snapshot()));
  for (const [id, count] of [
    [projected[0]!.id, 1],
    [3, 2],
  ] as const) {
    const fork = await call<StoredSessionListItem>("session.fork", {
      sessionId,
      anchor: { messageId: id },
    });
    const snapshot = store.readArchive(fork.sessionId);
    assert.deepEqual(snapshot.llmHistory, archive.llmHistory.slice(0, count));
    assert.deepEqual(snapshot.backgroundTaskNotifications, archive.backgroundTaskNotifications);
  }
});

test("checks stored list metadata even when a limit excludes the damaged session", async () => {
  const { dataDir, workspaceRoot, call } = await fixture();
  const store = openSessionStore(dataDir);
  const older = randomUUID();
  const newer = randomUUID();
  for (const [index, id] of [older, newer].entries()) {
    store.createSession({ id, workspaceRoot, updatedAtUnixMs: index });
    store.updateSession(id, { initialized: true });
  }

  const database = new DatabaseSync(sessionsDatabasePath(dataDir));
  try {
    for (const [modelRef, clientState] of [
      ["{", null],
      [null, "{}\0suffix"],
    ] as const) {
      database
        .prepare("UPDATE sessions SET model_ref = ?, client_state = ? WHERE id = ?")
        .run(modelRef, clientState, older);
      await assert.rejects(call("session.listStored", { limit: 1 }), SyntaxError);
      assert.deepEqual(await call("session.listStored", { kinds: ["automation"] }), []);
    }
  } finally {
    database.close();
  }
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
  store.updateSession(idA, {
    kind: "automation",
    updatedAtUnixMs: 1_000,
    pinnedAtUnixMs: 0,
    origin: { automationId: "job", automationRunId: "run" },
    clientState: { paneId: "pane" },
  });
  store.saveArchive(idA, archive, {
    model: { providerId: "local", name: "base" },
    start: 1,
    end: 2,
    knobs: { thinking: true },
    instanceHash: "private",
  });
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
  const header = await call<{ session: StoredSessionListItem }>("session.loadStored", {
    sessionId: idA,
    view: "header",
  });
  assert.deepEqual(byBranch, [header.session]);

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
