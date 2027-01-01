import { expect, it } from "vitest";
import {
  createLlmMessageContentFromText,
  setLlmFetchTransportOverrideForTests,
  type RuntimeSubagentSessionArchiveEntry,
} from "@spiritagent/agent-core";
import { createSessionId, nestedThreadCallId } from "@spiritagent/sessions";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { executeStoredSessionCommand } from "../src/stored-session-service.js";
import { sessionFixture, sessionManager, turnManager } from "./session-fixture.js";
import { isTitleRequest, titleResponse, response } from "./model-responses.js";

const waitFor = (condition: () => boolean) =>
  expect.poll(condition, { timeout: 8000, interval: 20 }).toBe(true);

function scriptedModel(reply: (request: Record<string, unknown>) => Response | Promise<Response>) {
  const calls: Record<string, unknown>[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const req = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (isTitleRequest(req)) return titleResponse();
    calls.push(req);
    return reply(req);
  });
  return calls;
}

function internalSession(manager: ReturnType<typeof sessionManager>, sessionId: string) {
  return (manager as unknown as { sessions: Map<string, any> }).sessions.get(sessionId);
}

it("keeps idle sessions unpumped, wakes on user turn and thread message, and disarms once settled", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const finished: string[] = [];
  const manager = sessionManager(dataDir, {
    broadcastTurnFinished: (id) => finished.push(id),
  });
  scriptedModel(() => response("Done."));

  const a = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const b = await manager.createSession({ workspaceRoot, hostKind: "desktop" });

  // Newly opened idle sessions must not arm a 25ms interval.
  expect(internalSession(manager, a.sessionId).pump).toBeUndefined();
  expect(internalSession(manager, b.sessionId).pump).toBeUndefined();

  // Submitting a user turn wakes the pump and disarms it after completion.
  await manager.submitUserTurn(a.sessionId, { text: "Hello" });
  await waitFor(() => finished.filter((id) => id === a.sessionId).length === 1);
  await waitFor(() => internalSession(manager, a.sessionId).pump === undefined);

  // Sending a thread message to an idle recipient wakes it immediately and disarms once settled.
  await manager.sendMessage(a.sessionId, b.sessionId, "Wake up");
  await waitFor(() => finished.filter((id) => id === b.sessionId).length === 1);
  await waitFor(() => internalSession(manager, b.sessionId).pump === undefined);
});

it("omits full subagent archive on incremental streaming drains and sends it on initial, attach, user-turn, and finish boundaries", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const observedDrains: Array<{
    events: unknown[];
    hasArchive: boolean;
    userTurn?: { text: string };
  }> = [];
  const manager = sessionManager(dataDir, {
    broadcastSubagentEvents: (_parentId, drains) => {
      for (const drain of drains) {
        observedDrains.push({
          events: drain.events,
          hasArchive: drain.archive !== undefined,
          ...(drain.userTurn ? { userTurn: drain.userTurn } : {}),
        });
      }
    },
  });

  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const child = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    sessionKind: "subagent",
    origin: {
      threadRootId: parent.sessionId,
      subagentOrigin: { parentSessionId: parent.sessionId, parentToolCallId: "call-1" },
    },
  });
  const childInternal = internalSession(manager, child.sessionId);
  childInternal.runtimeResult.runtime.replaceHistory([
    { role: "user", content: createLlmMessageContentFromText("Subagent prompt") },
  ]);
  await childInternal.runtimeResult.persist({ initialized: true });

  // Count SQLite getSession calls during live streaming drains.
  const store = (manager as unknown as { store: any }).store;
  const origGetSession = store.getSession.bind(store);
  let getSessionCalls = 0;
  store.getSession = (id: string) => {
    getSessionCalls += 1;
    return origGetSession(id);
  };

  const broadcast = (
    manager as unknown as {
      broadcastNativeSubagentEvents: (
        target: any,
        events: unknown[],
        userTurn?: { text: string },
        options?: { includeArchive?: boolean },
      ) => void;
    }
  ).broadcastNativeSubagentEvents.bind(manager);

  // First drain to parent includes archive; subsequent incremental deltas omit it.
  broadcast(childInternal, [{ kind: "assistant-chunk", text: "a" }]);
  broadcast(childInternal, [{ kind: "assistant-chunk", text: "b" }]);
  broadcast(childInternal, [{ kind: "assistant-chunk", text: "c" }]);
  expect(observedDrains.map((d) => d.hasArchive)).toEqual([true, false, false]);
  expect(getSessionCalls).toBe(0);

  // New client attaching resets archive announcement so the newly attached client receives it once.
  manager.attachSession("client-2", { sessionId: parent.sessionId });
  broadcast(childInternal, [{ kind: "assistant-chunk", text: "d" }]);
  broadcast(childInternal, [{ kind: "assistant-chunk", text: "e" }]);
  expect(observedDrains.slice(3).map((d) => d.hasArchive)).toEqual([true, false]);

  // Follow-up user turn boundary and explicit archive boundary include archive.
  broadcast(childInternal, [], { text: "Follow up" });
  broadcast(childInternal, [], undefined, { includeArchive: true });
  expect(observedDrains.slice(5).map((d) => d.hasArchive)).toEqual([true, true]);
  expect(getSessionCalls).toBe(0);
});

it("resolves senders once per child broadcast while isolating each ancestor archive", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const sender = createSessionId();
  const store = openSessionStore(dataDir);
  store.createSession({ id: sender, workspaceRoot, title: "Author" });
  const archives: RuntimeSubagentSessionArchiveEntry[] = [];
  const manager = sessionManager(dataDir, {
    broadcastSubagentEvents: (_parent, [drain]) => {
      const archive = drain?.archive as RuntimeSubagentSessionArchiveEntry;
      archives.push(archive);
      if (archives.length === 1) {
        archive.externalSenders![sender]!.title = "Edited by first recipient";
        archive.llmHistory.pop();
      }
    },
  });
  const root = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const createChild = (parentSessionId: string, parentToolCallId: string) =>
    manager.createSession({
      workspaceRoot,
      hostKind: "desktop",
      sessionKind: "subagent",
      origin: {
        threadRootId: root.sessionId,
        subagentOrigin: { parentSessionId, parentToolCallId },
      },
    });
  const parent = await createChild(root.sessionId, "parent");
  const target = await createChild(parent.sessionId, "child");
  const child = internalSession(manager, target.sessionId);
  child.runtimeResult.runtime.replaceHistory(
    [sender, root.sessionId, sender].map((id) => ({
      role: "user",
      content: createLlmMessageContentFromText(
        `<dispatched_from_thread_id>${id}</dispatched_from_thread_id>\n<user_message_at>2026-01-01</user_message_at>\nHello`,
      ),
    })),
  );
  const title = manager.threadTitle.bind(manager);
  let titleReads = 0;
  manager.threadTitle = (id) => {
    titleReads++;
    return title(id);
  };

  child.turns.host.onUserTurnBroadcast({ text: "Continue" });
  expect(titleReads).toBe(1);
  expect(archives.map((a) => a.summary.parentToolCallId)).toEqual([
    "child",
    nestedThreadCallId(parent.sessionId, "child"),
  ]);
  expect(archives[1]!.llmHistory).toHaveLength(3);
  expect(archives[1]!.externalSenders).toEqual({ [sender]: { threadId: sender, title: "Author" } });

  store.updateSession(sender, { title: "Renamed" });
  child.turns.host.onUserTurnBroadcast({ text: "Again" });
  expect(titleReads).toBe(2);
  expect(archives[2]!.externalSenders![sender]!.title).toBe("Renamed");
  expect(archives[1]!.externalSenders![sender]!.title).toBe("Author");
});

it("drains terminal abort events from an aborted subagent before stopping its pump", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const observedEvents: Array<{ kind: string }> = [];
  const manager = sessionManager(dataDir, {
    broadcastSubagentEvents: (_parentId, drains) => {
      for (const drain of drains) {
        for (const event of drain.events) {
          observedEvents.push({ kind: event.kind });
        }
      }
    },
  });

  let releaseModel!: () => void;
  const blocked = new Promise<Response>((resolve) => {
    releaseModel = () => resolve(response("Never completes."));
  });
  scriptedModel(() => blocked);

  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const child = await manager.createThread(parent.sessionId, "abort-call", {
    kind: "subagent",
    title: "Abortable Worker",
    message: "Wait indefinitely",
  });

  await waitFor(() => manager.getSession(child.sessionId)?.isBusy === true);
  await manager.abort(child.sessionId);
  releaseModel();

  expect(
    observedEvents.some(
      (event) =>
        event.kind === "remove-pending-assistant" || event.kind === "assistant-response-completed",
    ),
  ).toBe(true);
  await waitFor(() => internalSession(manager, child.sessionId).pump === undefined);
});

it("serves snapshot subagent summaries from an indexed cache without rescanning SQLite and updates on create/rename/delete", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const store = openSessionStore(dataDir);
  const parentId = createSessionId();
  store.createSession({ id: parentId, workspaceRoot, kind: "default" });
  store.updateSession(parentId, { initialized: true });

  // Seed historical subagents in SQLite before SessionManager initializes its cache.
  const existingChildId = createSessionId();
  store.createSession({
    id: existingChildId,
    workspaceRoot,
    kind: "subagent",
    title: "Seeded Child",
    origin: {
      threadRootId: parentId,
      subagentOrigin: { parentSessionId: parentId, parentToolCallId: "seed-call" },
    },
  });
  store.updateSession(existingChildId, { initialized: true });

  const manager = sessionManager(dataDir);
  await manager.createSession({
    sessionId: parentId,
    workspaceRoot,
    hostKind: "desktop",
    requireExisting: true,
  });

  const mgrStore = (manager as unknown as { store: any }).store;
  const origListSessions = mgrStore.listSessions.bind(mgrStore);
  let subagentListCalls = 0;
  mgrStore.listSessions = (filter: { kinds?: readonly string[] } | undefined) => {
    if (filter?.kinds?.includes("subagent")) {
      subagentListCalls += 1;
    }
    return origListSessions(filter);
  };

  // First snapshot populates the index once; repeated snapshots perform zero SQLite scans.
  for (let i = 0; i < 20; i += 1) {
    const snap = manager.snapshot(parentId);
    expect(snap.childSessions?.map((c) => c.sessionId)).toEqual([existingChildId]);
  }
  expect(subagentListCalls).toBe(1);

  // Resume the seeded child and create a nested subagent; index updates without full rescan.
  scriptedModel(() => response("Nested done."));
  await manager.resumeSession(existingChildId, workspaceRoot, "desktop");
  const created = await manager.createThread(existingChildId, "nested-call", {
    kind: "subagent",
    title: "Nested Worker",
    message: "Check",
  });
  await waitFor(() => !manager.getSession(created.sessionId)?.isBusy);

  const afterCreate = manager.snapshot(parentId);
  expect(afterCreate.childSessions?.map((c) => c.sessionId)).toEqual(
    expect.arrayContaining([existingChildId, created.sessionId]),
  );
  expect(subagentListCalls).toBe(1);

  // Renaming updates cached summary cleanly.
  await manager.rename(created.sessionId, "Renamed Nested Worker");
  const afterRename = manager.snapshot(parentId);
  expect(afterRename.childSessions?.find((c) => c.sessionId === created.sessionId)?.title).toBe(
    "Renamed Nested Worker",
  );
  expect(subagentListCalls).toBe(1);

  // Discarding an uninitialized draft subagent removes it from caches cleanly.
  const draft = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    sessionKind: "subagent",
    origin: {
      threadRootId: parentId,
      subagentOrigin: { parentSessionId: parentId, parentToolCallId: "draft-call" },
    },
  });
  const discarded = await manager.discardDraft(draft.sessionId);
  expect(discarded).toEqual({ discarded: true });
  expect(
    manager.snapshot(parentId).childSessions?.some((c) => c.sessionId === draft.sessionId),
  ).toBe(false);
  expect(subagentListCalls).toBe(1);

  // Offline stored-session updates and deletes immediately sync cached subagent summaries.
  await manager.closeSession(existingChildId);
  await executeStoredSessionCommand(
    "session.updateStored",
    { sessionId: existingChildId, title: "Offline Renamed Child" },
    { spiritDataDir: dataDir, sessions: manager },
  );
  expect(
    manager.snapshot(parentId).childSessions?.find((c) => c.sessionId === existingChildId)?.title,
  ).toBe("Offline Renamed Child");
  await executeStoredSessionCommand(
    "session.deleteStored",
    { sessionId: existingChildId },
    { spiritDataDir: dataDir, sessions: manager },
  );
  expect(
    manager.snapshot(parentId).childSessions?.some((c) => c.sessionId === existingChildId),
  ).toBe(false);
  expect(subagentListCalls).toBe(1);

  // Self-heals if a closed subagent row was deleted externally from SessionStore.
  await manager.closeSession(created.sessionId);
  await openSessionStore(dataDir).deleteSession(created.sessionId);
  expect(await manager.subagentSessionArchive(parentId, created.sessionId)).toBeNull();
  expect(
    manager.snapshot(parentId).childSessions?.some((c) => c.sessionId === created.sessionId),
  ).toBe(false);
});

it("replays only the open response over imported history while a reply is streaming", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const snapshots: { sequence: number | undefined; desktop: unknown; cli: unknown }[] = [];
  const { manager, turn } = turnManager(dataDir, {
    broadcastRuntimeEvent(id, event, sequence) {
      if (event.kind !== "assistant-chunk") return;
      snapshots.push({
        sequence,
        desktop: manager.readPresentation(id),
        cli: manager.readConversation(id),
      });
    },
  });
  scriptedModel(() => response("Reply"));
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  await manager.replaceFromArchive(sessionId, {
    messages: [],
    assistantAux: [],
    subagentSessions: [],
    llmHistory: [
      { role: "user", content: createLlmMessageContentFromText("Imported") },
      { role: "assistant", content: createLlmMessageContentFromText("Original") },
    ],
  });
  await turn(sessionId, { text: "First" });
  await turn(sessionId, { text: "Second" });

  const committed = ["Imported", "Original", "First", "Reply", "Second"].map((content) => ({
    content,
  }));
  const complete = [...committed, { content: "Reply" }];
  expect(snapshots.at(-1)).toMatchObject({
    desktop: {
      projectedMessages: committed,
      presentation: {
        sequence: snapshots.at(-1)?.sequence,
        entries: [
          { event: { kind: "begin-assistant-response" } },
          { event: { kind: "assistant-chunk", text: "Reply" } },
        ],
      },
    },
    cli: {
      presentationSequence: snapshots.at(-1)?.sequence,
      storedMessageCount: 0,
      projectedMessages: complete,
    },
  });
  expect(manager.readPresentation(sessionId)).toMatchObject({
    projectedMessages: complete,
    presentation: { entries: [] },
  });
  expect(manager.readConversation(sessionId).projectedMessages).toMatchObject(complete);
});

it("restores each client from its own view and invalidates stale presentation cursors", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const manager = sessionManager(dataDir);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const live = internalSession(manager, sessionId).runtimeResult;
  live.runtime.replaceHistory([
    {
      role: "user",
      content: createLlmMessageContentFromText("Question"),
      providerState: { opaque: "private" },
    },
  ]);
  expect(manager.readReplay(sessionId)).toEqual({
    llmHistory: [
      {
        role: "user",
        content: createLlmMessageContentFromText("Question"),
      },
    ],
  });
  const timeline = [
    {
      turnId: 1,
      createdOrder: 1,
      segments: [],
      userRow: {
        rowId: "user-1",
        messageId: 1,
        turnId: 1,
        kind: "user",
        createdOrder: 1,
        content: "Displayed",
        pending: false,
      },
    },
  ];
  const { revision } = await manager.pushDesktopTimeline(sessionId, {
    turnCount: 1,
    turns: [{ position: 0, turn: timeline[0] }],
    presentationSequence: 0,
  });
  const sequence = live.presentation.append({
    kind: "runtime",
    event: { kind: "assistant-chunk", text: "Answer" },
  });
  const current = manager.readPresentation(sessionId, revision);
  expect(current.presentation.sequence).toBe(sequence);
  expect(current.presentation.entries).toHaveLength(1);
  expect(current).not.toHaveProperty("desktopMessageTimeline");
  expect(manager.readPresentation(sessionId, revision - 1)).toMatchObject({
    desktopMessageTimeline: timeline,
  });
  const conversation = manager.readConversation(sessionId);
  expect(conversation.projectedMessages.map((m) => m.content)).toEqual(["Displayed", "Answer"]);
  expect(conversation).toMatchObject({ storedMessageCount: 1 });
  expect(conversation.turnCount).toBe(1);
  expect(conversation.presentationSequence).toBe(sequence);
  const next = {
    ...timeline[0],
    turnId: 2,
    createdOrder: 2,
    userRow: {
      ...timeline[0]!.userRow,
      messageId: 2,
      turnId: 2,
      rowId: "user-2",
      content: "Follow up",
    },
  };
  await manager.pushDesktopTimeline(sessionId, {
    turnCount: 2,
    turns: [{ position: 1, turn: next }],
    presentationSequence: sequence,
  });
  expect(manager.readConversation(sessionId, revision)).toMatchObject({
    retainThrough: 1,
    revision: revision + 1,
    turnCount: 2,
    projectedMessages: [{ id: 2, content: "Follow up" }],
  });
  expect(
    manager.readConversation(sessionId, revision - 1).projectedMessages.map((m) => m.content),
  ).toEqual(["Displayed", "Follow up"]);
});
