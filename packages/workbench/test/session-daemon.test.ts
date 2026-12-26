import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { afterEach, test, vi } from "vitest";

import {
  startDaemonHost,
  type DaemonHostHarness,
  type TestPage,
  type ScriptedModelRequest,
} from "./daemon-host-harness.js";

let host: DaemonHostHarness | undefined;
afterEach(async () => {
  await host?.close();
  host = undefined;
});

const activeId = (snapshot: any): string => snapshot.activeSession.sessionId;
const conversation = (snapshot: any): Array<[string, string]> =>
  snapshot.conversation.messages.map((message: any) => [message.role, message.content]);
const stored = (sessionId: string): Promise<any> =>
  host!.client.call("session.loadStored", { sessionId });

test("a disabled composer preference gates daemon sampling across runtime refresh", async () => {
  host = await startDaemonHost({
    model: (_request, index) => ({
      text: index === 0 ? "Ready." : JSON.stringify({ suggestion: "Run the checks." }),
    }),
  });
  const sessionId = activeId(host.snapshot);
  const activeModel = { providerId: "fixture", name: "fixture-model" };
  const disabled = await host.service.updateConfig({ activeModel, composerPredictions: false });
  assert.equal(disabled.config.composerPredictions, false);
  await host.turn("Prepare the change");
  await host.service.setComposerPredictionInterest({ sessionId, active: true });
  await host.tick();
  assert.equal((await host.service.poll()).conversation.composerPrediction, undefined);
  assert.equal(host.modelRequests.length, 1);
  const enabled = await host.service.updateConfig({ activeModel, composerPredictions: true });
  assert.equal(enabled.config.composerPredictions, true);
  await vi.waitFor(
    async () => {
      assert.equal(
        (await host!.service.poll()).conversation.composerPrediction?.suggestion,
        "Run the checks.",
      );
    },
    { timeout: 5000 },
  );
  assert.equal(host.modelRequests.length, 2);
});

test("multiple composer consumers share a prediction outside the stored transcript", async () => {
  host = await startDaemonHost({
    model: (_request, index) => ({
      text: index === 1 ? JSON.stringify({ suggestion: "Verify the change." }) : "Done.",
    }),
  });
  const sessionId = activeId(host.snapshot);
  await host.turn("Prepare the change");
  for (const consumerId of ["one", "two"]) {
    await host.service.setComposerPredictionInterest({ sessionId, active: true, consumerId });
  }
  await vi.waitFor(
    async () => {
      const { conversation } = await host!.service.poll();
      assert.equal(conversation.composerPrediction?.suggestion, "Verify the change.");
      assert.equal(conversation.messages.length, 2);
    },
    { timeout: 5000 },
  );
  assert.equal(host.modelRequests.length, 2);
  assert.equal((await stored(sessionId)).desktopMessageTimeline.length, 1);
  for (const consumerId of ["one", "two"]) {
    await host.service.setComposerPredictionInterest({ sessionId, active: false, consumerId });
  }
  await host.turn("Next change");
  assert.equal((await host.service.poll()).conversation.composerPrediction, undefined);
  assert.equal(host.modelRequests.length, 3);
});

test("a persist tick sends nothing for an unchanged timeline and only the turn that changed", async () => {
  host = await startDaemonHost();
  const sessionId = activeId(host.snapshot);
  await host.turn("First");

  let since = host.rpcCalls.length;
  await host.tick();
  await host.tick();
  assert.deepEqual(host.rpc("session.pushDesktopTimeline", since), []);
  assert.deepEqual(host.rpc("session.updateStored", since), []);

  since = host.rpcCalls.length;
  await host.turn("Second");
  const pushes = host.rpc("session.pushDesktopTimeline", since).map((entry) => entry.params);
  assert.ok(pushes.length > 0);
  assert.ok(pushes.every((push) => push.turnCount === 2));
  assert.deepEqual(
    [...new Set(pushes.flatMap((push) => push.turns.map((turn: any) => turn.position)))],
    [1],
  );

  const document = await stored(sessionId);
  assert.deepEqual(
    document.desktopMessageTimeline.map((turn: any) => turn.userRow.content),
    ["First", "Second"],
  );
});

test.each([false, true])(
  "switching workspaces during the first turn replays the detached session exactly once (preview: %s)",
  async (previewFirst) => {
    let finishTurn!: () => void;
    const reply = new Promise<void>((resolve) => {
      finishTurn = resolve;
    });
    host = await startDaemonHost({
      model: async (request) => {
        if (lastUserText(request).includes("First request")) {
          await reply;
          return { text: "First response" };
        }
        return { text: "ok" };
      },
    });
    await host.turn("Other conversation");
    const otherId = activeId(host.snapshot);
    const workspaceRoot = path.join(host.root, "second");
    mkdirSync(workspaceRoot);
    const sessionId = activeId(
      await host.service.bootstrap({ workspaceRoot, workspaceBinding: "project" }),
    );
    try {
      await host.service.submitUserTurn({ text: "First request" });
      assert.equal(host.bundle(sessionId).runtime.isBusy(), true);
      assert.equal(activeId(await host.service.openSession(otherId)), otherId);
      assert.equal(host.bundle(sessionId), undefined);
    } finally {
      finishTurn();
    }
    await vi.waitFor(
      async () => assert.equal((await stored(sessionId)).llmHistory.at(-1)?.role, "assistant"),
      { timeout: 5_000 },
    );
    assert.deepEqual((await stored(sessionId)).desktopMessageTimeline, []);

    const expected = [
      ["user", "First request"],
      ["assistant", "First response"],
    ];
    if (previewFirst) {
      const preview = await host.page().open(sessionId);
      assert.deepEqual(conversation(preview), expected);
      assert.deepEqual((await stored(sessionId)).desktopMessageTimeline, []);
    }
    assert.deepEqual(conversation(await host.service.openSession(sessionId)), expected);
    await host.settle(sessionId);
    assert.equal((await stored(sessionId)).desktopMessageTimeline.length, 1);
    await host.restart();
    assert.deepEqual(conversation(await host.service.openSession(sessionId)), expected);
    await host.turn("Follow up");
    assert.deepEqual(conversation(await host.service.poll()), [
      ...expected,
      ["user", "Follow up"],
      ["assistant", "ok"],
    ]);
  },
);

test("a draft that never ran a turn is discarded from the store", async () => {
  host = await startDaemonHost();
  const firstDraft = activeId(host.snapshot);
  const rows = () => host!.storedSessions().map((row) => [row.id, row.initialized]);
  assert.deepEqual(rows(), [[firstDraft, 0]]);

  const { sessionId: paneDraft } = await host.service.beginSplitPaneSession({ paneId: "pane-a" });
  assert.notEqual(paneDraft, firstDraft);
  await host.service.focusPaneSession({ sessionId: paneDraft });
  assert.deepEqual(rows(), [
    [firstDraft, 0],
    [paneDraft, 0],
  ]);
  const since = host.rpcCalls.length;
  await host.service.closeSplitPaneSession({ sessionId: paneDraft });
  assert.deepEqual(
    host.rpc("session.discardDraft", since).map((entry) => entry.params),
    [{ sessionId: paneDraft }],
  );
  assert.deepEqual(rows(), [[firstDraft, 0]]);

  await host.restart();
  const nextDraft = activeId(host.snapshot);
  assert.notEqual(nextDraft, firstDraft);
  assert.deepEqual(rows(), [[nextDraft, 0]]);
  assert.deepEqual(await host.service.listSessions(), []);
});

test("a session that is not loaded can be renamed, pinned and deleted", async () => {
  host = await startDaemonHost();
  const sessionId = activeId(host.snapshot);
  await host.turn("Stored session");
  await host.restart();
  assert.notEqual(activeId(host.snapshot), sessionId);
  assert.equal(host.bundle(sessionId), undefined);

  await host.service.renameSession(sessionId, "Renamed");
  await host.service.setSessionPinned(sessionId, true);
  assert.equal(host.bundle(sessionId), undefined);
  let listed = await host.service.listSessions();
  assert.deepEqual(
    listed.map((entry) => [entry.sessionId, entry.displayName, typeof entry.pinnedAtUnixMs]),
    [[sessionId, "Renamed", "number"]],
  );
  assert.equal((await stored(sessionId)).desktopMessageTimeline.length, 1);

  await host.service.setSessionPinned(sessionId, false);
  listed = await host.service.listSessions();
  assert.equal(listed[0]?.pinnedAtUnixMs, undefined);

  const sessionDir = path.join(host.dataDir, "sessions", sessionId);
  assert.equal(existsSync(sessionDir), true);
  await host.service.deleteSession(sessionId);
  assert.deepEqual(await host.service.listSessions(), []);
  assert.equal(existsSync(sessionDir), false);
  await assert.rejects(host.service.openSession(sessionId));
});

test("a draft keeps its ID through the first turn and supports rename, pin and delete", async () => {
  host = await startDaemonHost();
  const sessionId = activeId(host.snapshot);
  assert.equal(host.snapshot.activeSession?.draft, true);
  assert.deepEqual(await host.service.listSessions(), []);
  await host.turn("Loaded session");
  const snapshot = await host.service.poll();
  assert.equal(activeId(snapshot), sessionId);
  assert.notEqual(snapshot.activeSession?.draft, true);
  assert.deepEqual(
    (await host.service.listSessions()).map((entry) => [entry.sessionId, entry.displayName]),
    [[sessionId, "Loaded session"]],
  );

  const renamed = await host.service.renameSession(sessionId, "Renamed");
  assert.equal(renamed.activeSession?.displayName, "Renamed");
  await host.service.setSessionPinned(sessionId, true);
  assert.equal(typeof host.bundle(sessionId).pinnedAtUnixMs, "number");
  const [listed] = await host.service.listSessions();
  assert.equal(listed?.displayName, "Renamed");
  assert.equal(typeof listed?.pinnedAtUnixMs, "number");

  const afterDelete = await host.service.deleteSession(sessionId);
  assert.notEqual(activeId(afterDelete), sessionId);
  assert.equal(afterDelete.activeSession?.draft, true);
  assert.equal(host.bundle(sessionId), undefined);
  assert.deepEqual(await host.service.listSessions(), []);
  assert.deepEqual(
    host.storedSessions().map((row) => row.id),
    [activeId(afterDelete)],
  );
});

test("the daemon names a session, and a name the user chose is kept", async () => {
  host = await startDaemonHost();
  host.title = "Generated title";
  const sessionId = activeId(host.snapshot);
  await host.turn("First message of the session");

  const displayName = async () => (await host!.service.listSessions())[0]?.displayName;
  await vi.waitFor(async () => assert.equal(await displayName(), "Generated title"));
  await vi.waitFor(async () =>
    assert.equal((await host!.service.poll()).activeSession?.displayName, "Generated title"),
  );

  await host.service.renameSession(sessionId, "Chosen name");
  await host.turn("Second message");
  assert.equal(await displayName(), "Chosen name");
  assert.equal((await host.service.poll()).activeSession?.displayName, "Chosen name");
});

test("set_thread_title renames only the calling pane and survives a restart", async () => {
  host = await startDaemonHost({
    withSpirit: true,
    model: (request) => {
      if (answeredTool(request) || !lastUserText(request).includes("Rename this thread")) {
        return { text: "ok" };
      }
      return {
        tools: [
          {
            name: "execute",
            arguments: {
              code: 'return await tools.spirit.set_thread_title({ title: "  Release checklist  " });',
            },
          },
        ],
      };
    },
  });
  const foreground = activeId(host.snapshot);
  await host.turn("Other work");
  const caller = "1d2461ea-bcf0-40c5-90b8-bb844cbb6dc1";
  await host.service.syncSplitPaneSessions({
    sessionIds: [foreground, caller],
    focusSessionId: foreground,
  });
  host.title = "Generated title";
  await host.turn("Rename this thread to Release checklist", caller);
  const snapshot = await host.service.poll();
  assert.equal(snapshot.activeSession?.displayName, "Other work");
  assert.equal(snapshot.paneSessions?.[caller]?.activeSession?.displayName, "Release checklist");
  await host.restart();
  const reopened = await host.service.openSession(caller);
  assert.equal(reopened.activeSession?.displayName, "Release checklist");
});

test("a fork and a side chat are stored sessions that open by ID", async () => {
  host = await startDaemonHost();
  const sourceId = activeId(host.snapshot);
  await host.turn("One");
  await host.turn("Two");
  const source = await host.service.poll();
  const firstAnswer = source.conversation.messages[1];

  const forked = await host.service.forkSession({ messageId: firstAnswer.id });
  const forkId = activeId(forked);
  assert.notEqual(forkId, sourceId);
  assert.deepEqual(conversation(forked), [
    ["user", "One"],
    ["assistant", "ok"],
  ]);

  const { sessionId: paneDraft } = await host.service.beginSideChatPaneSession({
    paneId: "side-pane",
  });
  await host.service.forkSessionIntoSideChat({
    sourceSessionId: sourceId,
    targetPaneId: "side-pane",
    messageId: firstAnswer.id,
  });
  const sideChatId = paneDraft;
  const split = await host.service.syncSplitPaneSessions({
    sessionIds: [forkId, sideChatId],
    focusSessionId: forkId,
  });
  assert.equal(split.paneSessions?.[sideChatId]?.activeSession?.sideChat, true);
  assert.deepEqual(conversation(split.paneSessions?.[sideChatId]), [
    ["user", "One"],
    ["assistant", "ok"],
  ]);

  const kinds = Object.fromEntries(host.storedSessions().map((row) => [row.id, row.kind]));
  assert.equal(kinds[forkId], "default");
  assert.equal(kinds[sideChatId], "side-chat");
  assert.deepEqual(
    (await host.service.listSessions()).map((entry) => entry.sessionId).sort(),
    [sourceId, forkId].sort(),
  );

  await host.restart();
  const reopenedFork = await host.service.openSession(forkId);
  assert.equal(activeId(reopenedFork), forkId);
  assert.deepEqual(conversation(reopenedFork), [
    ["user", "One"],
    ["assistant", "ok"],
  ]);
  await host.turn("Continue the fork");
  assert.equal((await stored(forkId)).desktopMessageTimeline.length, 2);
  assert.equal((await stored(sourceId)).desktopMessageTimeline.length, 2);

  const reopenedSideChat = await host.service.openSession(sideChatId);
  assert.equal(activeId(reopenedSideChat), sideChatId);
  assert.equal(reopenedSideChat.activeSession?.sideChat, true);
  assert.deepEqual(conversation(reopenedSideChat), [
    ["user", "One"],
    ["assistant", "ok"],
  ]);
});

test("a rewind goes through the daemon and the session continues from the rewound state", async () => {
  host = await startDaemonHost({ model: (_request, index) => ({ text: `answer ${index + 1}` }) });
  const sessionId = activeId(host.snapshot);
  await host.turn("One");
  await host.turn("Two");
  const before = await host.service.poll();
  const secondQuestion = before.conversation.messages[2];
  assert.equal(secondQuestion.content, "Two");

  const since = host.rpcCalls.length;
  await host.service.rewindAndSubmitMessage({ messageId: secondQuestion.id, text: "Two again" });
  await host.settle();
  assert.deepEqual(
    host.rpc("session.rewind", since).map((entry) => entry.params),
    [{ sessionId, messageId: secondQuestion.id }],
  );

  const expected = [
    ["user", "One"],
    ["assistant", "answer 1"],
    ["user", "Two again"],
    ["assistant", "answer 3"],
  ];
  assert.deepEqual(conversation(await host.service.poll()), expected);
  const userTexts = (request: ScriptedModelRequest) =>
    request.messages
      .filter((message) => message.role === "user")
      .map((message) => JSON.stringify(message.content));
  const lastRequest = userTexts(host.modelRequests.at(-1)!).join("\n");
  assert.ok(lastRequest.includes("Two again"));
  assert.ok(!lastRequest.includes('"Two"') && !/Two(?! again)/u.test(lastRequest));

  await host.restart();
  assert.deepEqual(conversation(await host.service.openSession(sessionId)), expected);
});

test("a split layout that names an unknown session restores a draft under that ID", async () => {
  host = await startDaemonHost();
  const foreground = activeId(host.snapshot);
  const unknown = "5f0c2a53-3f0e-4f0b-9d0c-2b1c5a4f6e7d";

  const snapshot = await host.service.syncSplitPaneSessions({
    sessionIds: [foreground, unknown],
    focusSessionId: foreground,
  });
  assert.equal(snapshot.paneSessions?.[unknown]?.activeSession?.sessionId, unknown);
  assert.equal(snapshot.paneSessions?.[unknown]?.activeSession?.draft, true);
  assert.deepEqual(await host.service.listSessions(), []);
  await assert.rejects(host.service.openSession("9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"));

  await host.turn("Start in the restored pane", unknown);
  assert.deepEqual(
    (await host.service.listSessions()).map((entry) => entry.sessionId),
    [unknown],
  );
  assert.deepEqual(
    (await stored(unknown)).desktopMessageTimeline.map((turn: any) => turn.userRow.content),
    ["Start in the restored pane"],
  );
});

function lastUserText(request: ScriptedModelRequest): string {
  const user = request.messages.filter((message) => message.role === "user").at(-1);
  return JSON.stringify(user?.content ?? "");
}

const answeredTool = (request: ScriptedModelRequest): boolean =>
  request.messages.at(-1)?.role === "tool";

test("restores tool-managed todos across daemon restart and rewind", async () => {
  host = await startDaemonHost({
    model: (request) => {
      if (answeredTool(request)) {
        return { text: "noted" };
      }
      const text = lastUserText(request);
      if (text.includes("Plan the work")) {
        return {
          tools: [
            {
              name: "execute",
              arguments: {
                code: 'return await tools.todo_write({ todos: [{ title: "Write", status: "pending" }, { title: "Review", status: "pending" }] });',
              },
            },
          ],
        };
      }
      if (text.includes("Finish writing")) {
        return {
          tools: [
            {
              name: "execute",
              arguments: {
                code: 'return await tools.todo_write({ todos: [{ title: "Write", status: "completed" }, { title: "Review", status: "in_progress" }] });',
              },
            },
          ],
        };
      }
      return { text: "ok" };
    },
  });
  const sessionId = activeId(host.snapshot);
  const todos = (snapshot: any) =>
    (snapshot.conversation.todos?.items ?? []).map((item: any) => [item.title, item.status]);

  await host.turn("Plan the work");
  await host.turn("Finish writing");
  const finished = [
    ["Write", "completed"],
    ["Review", "in_progress"],
  ];
  assert.deepEqual(todos(await host.service.poll()), finished);

  await host.restart();
  const reopened = await host.service.openSession(sessionId);
  assert.deepEqual(todos(reopened), finished);

  const secondQuestion = reopened.conversation.messages.find(
    (message) => message.role === "user" && message.content === "Finish writing",
  );
  await host.service.rewindAndSubmitMessage({ messageId: secondQuestion!.id, text: "Wait" });
  await host.settle();
  assert.deepEqual(todos(await host.service.poll()), [
    ["Write", "pending"],
    ["Review", "pending"],
  ]);
});

test("subagent timelines are stored with the session and come back when it is reopened", async () => {
  host = await startDaemonHost({
    withSpirit: true,
    model: (request) => {
      if (lastUserText(request).includes("Child task")) {
        return { text: "Child answer" };
      }
      return answeredTool(request)
        ? { text: "Parent answer" }
        : {
            tools: [
              {
                name: "execute",
                arguments: {
                  code: 'return await tools.spirit.create_thread({kind:"subagent",message:"Child task"});',
                },
              },
            ],
          };
    },
  });
  const sessionId = activeId(host.snapshot);
  await host.turn("Delegate this");
  const snapshot = await host.service.setSubagentViewerTarget(null);
  const link = snapshot.conversation.messages.find((row) => row.tool?.toolName === "subagent")?.tool
    ?.toolCallId;
  assert.ok(link);
  await vi.waitFor(
    async () => {
      await host!.tick();
      const viewer = await host!.service.setSubagentViewerTarget(link);
      assert.deepEqual(
        viewer.subagentViewer?.messages.filter((m) => m.role === "user").map((m) => m.content),
        ["Child task"],
      );
      assert.equal(viewer.subagentViewer?.messages.at(-1)?.content, "Child answer");
    },
    { timeout: 5000 },
  );
  await host.service.setSubagentViewerTarget(null);
  await host.settle();

  const childConversations = (bundle: any) =>
    [...bundle.subagentDesktopMessagesBySessionId.values()].map((messages: any[]) =>
      messages.map((message) => [message.role, message.content]),
    );
  const live = childConversations(host.bundle(sessionId));
  assert.equal(live.length, 1);
  assert.ok(live[0].some(([role, content]) => role === "assistant" && content === "Child answer"));

  const document = await stored(sessionId);
  const childIds = Object.keys(document.subagentDesktopTimelines);
  assert.equal(childIds.length, 1);
  assert.ok(document.subagentDesktopTimelines[childIds[0]].length > 0);

  await host.restart();
  const reopened = await host.service.openSession(sessionId);
  assert.deepEqual(conversation(reopened).at(-1), ["assistant", "Parent answer"]);
  assert.deepEqual(childConversations(host.bundle(sessionId)), live);
  const restored = await host.service.setSubagentViewerTarget(link);
  assert.equal(restored.subagentViewer?.messages.at(-1)?.content, "Child answer");

  const since = host.rpcCalls.length;
  await host.settle(sessionId);
  assert.ok(
    host
      .rpc("session.pushDesktopTimeline", since)
      .every((entry) => entry.params.turns.length === 0 && !entry.params.subagentTimelines),
  );
});

test("pages open different subagents of the same threads, also after a restart", async () => {
  host = await startDaemonHost({
    withSpirit: true,
    model: (request) => {
      const text = lastUserText(request);
      if (text.includes("Child task")) return { text: `Answer to ${text.match(/Child task \w+/)}` };
      if (answeredTool(request)) return { text: "Delegated" };
      const code = `return await tools.spirit.create_thread({kind:"subagent",message:"Child task ${
        text.includes("Delegate first") ? "one" : "two"
      }"});`;
      return { tools: [{ name: "execute", arguments: { code } }] };
    },
  });
  const card = (snapshot: any): string | undefined =>
    snapshot.conversation.messages.find((row: any) => row.tool?.toolName === "subagent")?.tool
      .toolCallId;
  const answer = (snapshot: any): string | undefined =>
    snapshot.subagentViewer?.messages.at(-1)?.content;
  const open = async (page: TestPage, toolCallId: string, expected: string) =>
    vi.waitFor(
      async () => {
        await host!.tick();
        assert.equal(answer(await view(page, toolCallId)), expected);
      },
      { timeout: 5000 },
    );
  const view = (page: TestPage, parentToolCallId: string | null) =>
    page.invoke("setSubagentViewerTarget", { parentToolCallId });

  const first = activeId(host.snapshot);
  await host.turn("Delegate first");
  const second = activeId(await host.service.resetSession());
  await host.turn("Delegate second");
  const [one, two, reader] = [host.page(), host.page(), host.page()];
  const firstCard = card(await one.open(first));
  const secondCard = card(await two.open(second));
  await reader.open(first);
  assert.ok(firstCard && secondCard);

  await open(one, firstCard, "Answer to Child task one");
  assert.equal((await reader.poll()).subagentViewer, undefined);
  await open(two, secondCard, "Answer to Child task two");
  assert.equal(answer(await one.poll()), "Answer to Child task one");
  assert.equal((await host.service.poll()).subagentViewer, undefined);
  await view(two, null);
  assert.equal((await two.poll()).subagentViewer, undefined);
  assert.ok((await one.poll()).subagentViewer);
  // Another page opening the thread changes nothing here; opening it again on this page does.
  await two.open(first);
  assert.ok((await one.poll()).subagentViewer);
  assert.equal((await one.open(first)).subagentViewer, undefined);
  await host.settle();

  await host.restart();
  const later = host.page();
  const restored = await later.open(first);
  assert.equal(host.bundle(first).runtime, undefined);
  assert.equal(card(restored), firstCard);
  await open(later, firstCard, "Answer to Child task one");

  await host.settle();
  await host.restart();
  const last = host.page();
  await last.open(second);
  const { runtime } = host.service["controllers"];
  const attach = vi.spyOn(runtime, "refreshRuntimeForBundle").mockResolvedValue();
  await assert.rejects(view(last, secondCard), /not ready/);
  attach.mockRestore();
  assert.equal(last.state.view.subagentToolCallId, undefined);

  await last.open(first);
  const deleting = host.service.deleteSession(first);
  await assert.rejects(view(last, firstCard));
  await deleting;
  await assert.rejects(stored(first));
});

test("opens nested thread cards and renders follow-up messages in the original child", async () => {
  host = await startDaemonHost({
    withSpirit: true,
    model: (request) => {
      const text = lastUserText(request);
      if (text.includes("Grandchild")) return { text: "Nested result" };
      if (text.includes("Follow up")) return { text: "Updated" };
      if (answeredTool(request)) return { text: "Created" };
      const message = text.includes("First level") ? "Grandchild" : "First level";
      const follow =
        message === "First level"
          ? 'await tools.spirit.send_message({thread_id:child.thread_id,message:"Follow up"});'
          : "";
      return {
        tools: [
          {
            name: "execute",
            id: "same-outer-call",
            arguments: {
              code: `const child=await tools.spirit.create_thread({kind:"subagent",message:${JSON.stringify(message)}}); ${follow} return child`,
            },
          },
        ],
      };
    },
  });
  await host.turn("Begin");
  const card = (messages: any[]) =>
    messages.find((m) => m.tool?.toolName === "subagent")?.tool.toolCallId;
  await vi.waitFor(
    async () => {
      await host!.tick();
      const root = await host!.service.setSubagentViewerTarget(null);
      const first = card(root.conversation.messages);
      assert.ok(first);
      const child = (await host!.service.setSubagentViewerTarget(first)).subagentViewer!;
      assert.deepEqual(
        child.messages.filter((m) => m.role === "user").map((m) => m.content),
        ["First level", "Follow up"],
      );
      const second = card(child.messages);
      assert.ok(second);
      assert.notEqual(first, second);
      const grandchild = (await host!.service.setSubagentViewerTarget(second)).subagentViewer!;
      assert.equal(grandchild.messages.at(-1)?.content, "Nested result");
    },
    { timeout: 6000 },
  );
});
