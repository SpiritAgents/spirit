import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  createLlmMessageContentFromText,
  createLlmMessageContentFromTextAndImages,
  createToolExecutionTextOutput,
  setLlmFetchTransportOverrideForTests,
  type ChatArchive,
  type JsonValue,
  type RuntimeEvent,
} from "@spiritagent/agent-core";
import { createBackgroundTaskOwner } from "@spiritagent/sessions";

import { SessionBackgroundTaskStore } from "@spiritagent/sessions/store/background-task-store";
import { RuntimeSessionStore } from "@spiritagent/sessions/store/runtime-session-store";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import type { SessionManager } from "../src/session-manager.js";
import {
  isTitleRequest,
  isWorktreeNamingRequest,
  titleResponse,
  worktreeResponse,
  response,
} from "./model-responses.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";

function managerFor(dataDir: string) {
  const events: RuntimeEvent<JsonValue>[] = [];
  const childEvents: RuntimeEvent<JsonValue>[] = [];
  const finished: string[] = [];
  const eventSessionIds: string[] = [];
  const finishedSessionIds: string[] = [];
  const snapshots: ReturnType<SessionManager["snapshot"]>[] = [];
  const manager = sessionManager(dataDir, {
    broadcastRuntimeEvent: (id, event) => {
      events.push(event);
      eventSessionIds.push(id);
    },
    broadcastSubagentEvents: (_id, drains) =>
      childEvents.push(...drains.flatMap((drain) => drain.events)),
    broadcastTurnFinished: (id, reason) => {
      finished.push(reason);
      finishedSessionIds.push(id);
    },
    broadcastSnapshot: (_id, snapshot) => snapshots.push(snapshot),
  });
  return { manager, events, eventSessionIds, childEvents, finished, finishedSessionIds, snapshots };
}

function scriptedModel(
  answer: (
    request: Record<string, unknown>,
    index: number,
    signal?: AbortSignal | null,
  ) => Response | Promise<Response>,
) {
  const requests: Record<string, unknown>[] = [];
  setLlmFetchTransportOverrideForTests((_url, init) => {
    const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (isTitleRequest(request)) {
      return Promise.resolve(titleResponse());
    }
    requests.push(request);
    return Promise.resolve(answer(request, requests.length - 1, init?.signal));
  });
  return requests;
}

function threadRequest(body: Record<string, unknown>, parentId: string) {
  const messages = body.messages as { role: string; content: unknown }[];
  const initialPrompt = messages.find((message) => message.role === "user");
  return {
    child: JSON.stringify(initialPrompt?.content ?? "").includes(
      `<dispatched_from_thread_id>${parentId}</dispatched_from_thread_id>`,
    ),
    results: messages.filter((message) => message.role === "tool").length,
    lastMessage: messages.at(-1),
  };
}

const nodeCommand = (script: string) =>
  `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`;

function gatedShell(gate: string) {
  return nodeCommand(
    `const fs=require('node:fs'); console.log('started'); const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(gate)})){console.log('done');clearInterval(timer);}},20);`,
  );
}

function executeShell(
  command: string,
  reason: string,
  background?: { type?: boolean; delay?: number },
) {
  return {
    name: "execute",
    arguments: {
      code: `return await tools.shell({ command: ${JSON.stringify(command)}, reason: ${JSON.stringify(reason)} });`,
      ...(background !== undefined ? { background } : {}),
    },
  };
}

function executeSubagent(
  args: { prompt: string; worktree?: boolean },
  background?: { type?: boolean; delay?: number },
) {
  return {
    name: "execute",
    arguments: {
      code:
        "return await tools.spirit.create_thread(" +
        JSON.stringify({ kind: "subagent", message: args.prompt, worktree: args.worktree }) +
        ")",
      ...(background ? { background } : {}),
    },
  };
}
function executeAskQuestions(questions: Array<{ id: string; title: string }>) {
  return {
    name: "execute",
    arguments: {
      code: `return await tools.ask_questions({ questions: ${JSON.stringify(questions)} });`,
    },
  };
}

function executeStopTask(taskId: string) {
  return {
    name: "execute",
    arguments: {
      code: `return await tools.stop_task({ task_id: ${JSON.stringify(taskId)} });`,
    },
  };
}

async function waitUntil(predicate: () => boolean | Promise<boolean>) {
  await expect.poll(predicate, { timeout: 8_000, interval: 20 }).toBe(true);
}

function backgroundRequest(workspaceRoot: string) {
  return {
    sessionId: randomUUID(),
    workspaceRoot,
    modelRef: { providerId: "fixture", name: "fixture-model" },
    title: "Scheduled check",
    prompt: "Run the scheduled check.",
  };
}

it.each([false, true])(
  "blocks a forced provider confirmation in a bypass background run (delegated = %s)",
  async (delegated) => {
    const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
    const file = path.join(dataDir, "config.json");
    const config = JSON.parse(await readFile(file, "utf8"));
    config.providers.push({ ...config.providers[0], id: "other" });
    await writeFile(file, JSON.stringify(config));
    const { manager, events, eventSessionIds } = managerFor(dataDir);
    const target = await manager.createSession({ workspaceRoot, hostKind: "cli", title: "Target" });
    const request = backgroundRequest(workspaceRoot);
    const requests = scriptedModel((body, index) => {
      if (!index) return response("Private history.");
      const { child, results } = threadRequest(body, request.sessionId);
      if (delegated && !child) {
        if (results) return new Promise<Response>(() => {});
        return response("", executeSubagent({ prompt: "Send a message." }, { type: false }));
      }
      if (results) return response("Sent.");
      return response("", {
        name: "execute",
        arguments: {
          code: `return await tools.spirit.send_message({thread_id:"${target.sessionId}",message:"Check",model:"other::fixture-model"})`,
          background: { type: false },
        },
      });
    });
    await manager.submitUserTurn(target.sessionId, { text: "Keep this private." });
    await waitUntil(() => !manager.getSession(target.sessionId)?.isBusy);
    const { result } = await manager.extensionHostBridge
      .createHostProxy("fixture")
      .background!.start({ ...request, approvalLevel: "bypass-approval" });
    expect(await result).toEqual({ status: "blocked" });
    const approval = events.findIndex((event) => event.kind === "approval-requested");
    expect(approval).toBeGreaterThanOrEqual(0);
    expect(eventSessionIds[approval] !== request.sessionId).toBe(delegated);
    expect(manager.getSession(target.sessionId)?.providerId).toBe("fixture");
    expect(
      requests
        .slice(1)
        .every((body) => !JSON.stringify(body.messages).includes("Private history.")),
    ).toBe(true);
  },
);

it.each([false, true])(
  "honors a live revocation of bypass approval during a background turn (delegated = %s)",
  async (delegated) => {
    const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: delegated });
    const { manager, events, eventSessionIds } = managerFor(dataDir);
    const request = backgroundRequest(workspaceRoot);
    const { sessionId } = request;
    let answer!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const requests = scriptedModel((body) => {
      const { child, results } = threadRequest(body, sessionId);
      if (!delegated || child) return pending;
      if (results) return new Promise<Response>(() => {});
      return response("", executeSubagent({ prompt: "Inspect a detail." }, { type: false }));
    });
    const { result } = await manager.extensionHostBridge
      .createHostProxy("fixture")
      .background!.start({
        ...request,
        approvalLevel: "bypass-approval",
      });
    await waitUntil(() =>
      requests.some((body) => threadRequest(body, sessionId).child === delegated),
    );
    expect(manager.attachSession("viewer", { sessionId }).session.configLocked).toBe(true);
    await expect(
      manager.replaceConfig(sessionId, { providerId: "fixture", name: "next-model" }),
    ).rejects.toThrow(/in use/u);
    expect(manager.getSession(sessionId)?.model).toBe("fixture-model");
    await manager.setApprovalLevel(sessionId, "default");
    expect(openSessionStore(dataDir).getSession(sessionId)?.approvalLevel).toBe("default");
    expect(manager.attachSession("second-viewer", { sessionId }).session).toMatchObject({
      configLocked: true,
      approvalLevel: "default",
    });
    answer(
      response(
        "",
        executeShell(nodeCommand("console.log('fixture')"), "Require review.", { type: false }),
      ),
    );
    expect(await result).toEqual({ status: "blocked" });
    const approval = events.findIndex((event) => event.kind === "approval-requested");
    expect(approval).toBeGreaterThanOrEqual(0);
    expect(eventSessionIds[approval] !== sessionId).toBe(delegated);
    expect(manager.getSession(sessionId)).toMatchObject({
      isBusy: false,
      approvalLevel: "default",
    });
    await manager.replaceConfig(sessionId, { providerId: "fixture", name: "next-model" });
    expect(manager.getSession(sessionId)?.model).toBe("next-model");
  },
);

it("keeps the first reply and leaves a queued client question for the client", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished } = managerFor(dataDir);
  const request = backgroundRequest(workspaceRoot);
  const { sessionId } = request;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  scriptedModel(async (_body, index) => {
    if (!index) {
      await blocked;
      return response("Background reply.");
    }
    if (index === 1)
      return response("", executeAskQuestions([{ id: "choice", title: "Which option?" }]));
    return response("Interactive reply.");
  });
  const { result } = await manager.extensionHostBridge
    .createHostProxy("fixture")
    .background!.start(request);
  manager.attachSession("viewer", { sessionId });
  await manager.submitUserTurn(sessionId, { text: "Ask me a question." });
  release();
  expect(await result).toEqual({ status: "completed", finalReply: "Background reply." });
  await waitUntil(() => manager.snapshot(sessionId).hasPendingQuestions);
  await manager.replyPendingQuestions(sessionId, { status: "skipped" });
  await waitUntil(() => finished.length === 2);
  expect(finished).toEqual(["completed", "completed"]);
});

it.each(["initial", "wakeup"] as const)(
  "preserves a queued client turn after the %s background turn fails",
  async (phase) => {
    const { root, dataDir, workspaceRoot } = await sessionFixture();
    const { manager, finished } = managerFor(dataDir);
    const gate = path.join(root, "release");
    const request = backgroundRequest(workspaceRoot);
    const { sessionId } = request;
    const failingRound = phase === "initial" ? 0 : 2;
    let fail!: () => void;
    const pending = new Promise<Response>((resolve) => {
      fail = () => resolve(new Response("Invalid fixture request", { status: 400 }));
    });
    const requests = scriptedModel((_body, index) => {
      if (index === failingRound) return pending;
      if (index > failingRound) return response("Interactive reply.");
      if (!index) return response("", executeShell(gatedShell(gate), "Wait.", { delay: 0 }));
      return response("Started.");
    });
    const { result } = await manager.extensionHostBridge
      .createHostProxy("fixture")
      .background!.start({ ...request, approvalLevel: "bypass-approval" });
    manager.attachSession("viewer", request);
    if (phase === "wakeup") {
      expect(await result).toEqual({ status: "completed", finalReply: "Started." });
      await writeFile(gate, "");
    }
    await waitUntil(() => requests.length === failingRound + 1);
    expect(
      await manager.submitUserTurn(sessionId, { text: "Continue.", clientTurnId: "next" }),
    ).toMatchObject({ queued: true });
    fail();
    if (phase === "initial") expect(await result).toMatchObject({ status: "failed" });
    await waitUntil(() => finished.length === (phase === "initial" ? 2 : 3));
    expect(finished.slice(-2)).toEqual(["failed", "completed"]);
    expect(JSON.stringify(openSessionStore(dataDir).readArchive(sessionId).llmHistory)).toContain(
      "Interactive reply.",
    );
  },
);

it.each([
  ["approval", "default", "blocked"],
  ["questions", "default", "blocked"],
  ["questions", "bypass-approval", "completed"],
] as const)(
  "routes delegated %s to a %s background run after disconnect",
  async (kind, approvalLevel, expected) => {
    const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
    const { manager, events, eventSessionIds } = managerFor(dataDir);
    const request = backgroundRequest(workspaceRoot);
    const requests = scriptedModel((body) => {
      const { child, results } = threadRequest(body, request.sessionId);
      if (!child) {
        if (!results)
          return response("", executeSubagent({ prompt: "Check a detail" }, { type: false }));
        // Keep the first turn open when the delegated input must block it.
        return expected === "blocked" ? new Promise<Response>(() => {}) : response("All done.");
      }
      if (results) return response("Detail checked.");
      return response(
        "",
        kind === "approval"
          ? executeShell(nodeCommand("console.log('fixture')"), "Inspect a detail.", {
              type: false,
            })
          : executeAskQuestions([{ id: "choice", title: "Which option?" }]),
      );
    });
    manager.handleNoClientsRemaining();
    const { result } = await manager.extensionHostBridge
      .createHostProxy("fixture")
      .background!.start({
        ...request,
        approvalLevel,
      });
    expect(await result).toMatchObject({ status: expected });
    // The parent's result can precede the child's input request.
    await waitUntil(() => events.some((event) => event.kind === `${kind}-requested`));
    const eventIndex = events.findIndex((event) => event.kind === `${kind}-requested`);
    expect(eventIndex).toBeGreaterThanOrEqual(0);
    const childId = eventSessionIds[eventIndex]!;
    expect(childId).not.toBe(request.sessionId);
    await waitUntil(
      () => !manager.getSession(childId)?.isBusy && !manager.getSession(request.sessionId),
    );
    expect(requests.filter((body) => threadRequest(body, request.sessionId).child)).toHaveLength(
      expected === "blocked" ? 1 : 2,
    );
  },
);

it("does not inherit resource grants from an extension-supplied parent identity", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  manager["mcpAccessGrantsBySession"].get(parent.sessionId)!.add("files", "folder", "private");
  const request = backgroundRequest(workspaceRoot);
  const origin = {
    sourceSessionId: parent.sessionId,
    subagentOrigin: { parentSessionId: parent.sessionId, parentToolCallId: "forged" },
  };
  scriptedModel(() => response("Done."));
  const { result } = await manager.extensionHostBridge
    .createHostProxy("fixture")
    .background!.start({
      ...request,
      origin,
    });
  manager.attachSession("viewer", request);
  expect(await result).toMatchObject({ status: "completed" });
  expect(openSessionStore(dataDir).getSession(request.sessionId)?.origin).toEqual({
    sourceSessionId: parent.sessionId,
  });
  expect(
    manager["mcpAccessGrantsBySession"].get(request.sessionId)?.has("files", "folder", "private"),
  ).toBe(false);
});

it.each(["complete", "cancel", "cancel with a viewer"] as const)(
  "keeps the daemon alive for detached work after a background result until %s",
  async (outcome) => {
    const { root, dataDir, workspaceRoot } = await sessionFixture();
    let holds = 0;
    const manager = sessionManager(dataDir, {
      keepAlive: () => {
        holds++;
        return () => {
          holds--;
        };
      },
    });
    const request = backgroundRequest(workspaceRoot);
    const { sessionId } = request;
    const gate = path.join(root, "release");
    const requests = scriptedModel((_body, index) =>
      index === 0
        ? response("", executeShell(gatedShell(gate), "Run the fixture.", { delay: 0 }))
        : response(index === 1 ? "Started." : "Finished."),
    );
    const controller = new AbortController();
    const { result } = await manager.extensionHostBridge
      .createHostProxy("fixture")
      .background!.start({
        ...request,
        approvalLevel: "bypass-approval",
        signal: controller.signal,
      });
    expect(await result).toEqual({ status: "completed", finalReply: "Started." });
    expect(holds).toBe(1);
    const task = manager.snapshot(sessionId).backgroundTasks![0]!;
    expect(task.status).toBe("running");
    if (outcome === "cancel with a viewer") manager.attachSession("viewer", { sessionId });
    if (outcome === "complete") await writeFile(gate, "");
    else controller.abort();
    await waitUntil(() => holds === 0);
    const store = openSessionStore(dataDir);
    if (outcome === "cancel with a viewer") {
      expect(manager.getSession(sessionId)).toMatchObject({ isBusy: false, attachmentCount: 1 });
      expect(store.getBackgroundTask(sessionId, task.id)?.notificationDelivered).toBe(true);
      expect(store.readArchive(sessionId).backgroundTaskNotifications).toMatchObject([
        { task: { id: task.id, status: "stopped" } },
      ]);
      await manager.submitUserTurn(sessionId, { text: "Continue." });
      await waitUntil(() => !manager.getSession(sessionId)?.isBusy);
      expect(requests).toHaveLength(3);
      expect(JSON.stringify(requests[2])).toContain("Continue.");
      return;
    }
    expect(manager.getSession(sessionId)).toBeUndefined();
    expect(store.getBackgroundTask(sessionId, task.id)?.status).toBe(
      outcome === "cancel" ? "stopped" : "completed",
    );
    expect(requests).toHaveLength(outcome === "cancel" ? 2 : 3);
    if (outcome === "complete") {
      expect(JSON.stringify(store.readArchive(sessionId).llmHistory)).toContain("Finished.");
      expect(store.readArchive(sessionId).backgroundTaskNotifications).toHaveLength(1);
    }
  },
);

async function parallelInputFixture(kind: "approval" | "questions", rounds = 1) {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  const { manager, events, eventSessionIds } = managerFor(dataDir);
  let inputRequests = 0;
  scriptedModel((body) => {
    const { child, results } = threadRequest(body, sessionId);
    if (!child) {
      return results
        ? response("Parent response.")
        : response(
            "",
            ["A", "B"].map((name) =>
              executeSubagent({ prompt: `Parallel child ${name}` }, { delay: 0 }),
            ),
          );
    }
    if (results >= rounds) return response("Child response.");
    inputRequests += 1;
    return kind === "approval"
      ? response(
          "",
          executeShell(nodeCommand("console.log('completed')"), "Inspect the fixture.", {
            type: false,
          }),
        )
      : response("", executeAskQuestions([{ id: "choice", title: "Which option?" }]));
  });
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    approvalLevel: "default",
  });
  await manager.submitUserTurn(sessionId, { text: "Run two independent tasks." });
  const tasks = () => manager.snapshot(sessionId).childSessions ?? [];
  await waitUntil(() => tasks().filter((task) => task.status === "blocked").length === 2);
  const pending = () => {
    const snapshot = manager.snapshot(sessionId);
    return kind === "approval" ? snapshot.currentPendingApproval : snapshot.currentPendingQuestions;
  };
  const reply = (requestId: string | undefined) =>
    kind === "approval"
      ? manager.replyPendingApproval(sessionId, { kind: "allow" }, requestId)
      : manager.replyPendingQuestions(sessionId, { status: "skipped" }, requestId);
  const requests = () =>
    events.flatMap<NonNullable<ReturnType<typeof pending>>>((event, index) => {
      if (eventSessionIds[index] === sessionId) return [];
      if (kind === "approval" && event.kind === "approval-requested") return [event.approval];
      if (kind === "questions" && event.kind === "questions-requested") return [event.questions];
      return [];
    });
  await waitUntil(() => requests().length === 2);
  return {
    manager,
    sessionId,
    tasks,
    pending,
    reply,
    requests,
    inputRequests: () => inputRequests,
  };
}

it("rejects a stale approval reply instead of answering the next parallel child", async () => {
  const { pending, reply, tasks, requests } = await parallelInputFixture("approval");
  const first = pending()!;
  expect(first.requestId).toBeTruthy();
  const second = requests().find((request) => request.requestId !== first.requestId)!;
  expect(second.toolCallId).toBe(first.toolCallId);
  await reply(second.requestId);
  expect(pending()?.requestId).toBe(first.requestId);
  await expect(reply(second.requestId)).rejects.toThrow("no longer pending");
  expect(pending()?.requestId).toBe(first.requestId);
  await reply(first.requestId);
  await waitUntil(() => tasks().every((task) => task.status === "completed"));
  await expect(reply(second.requestId)).rejects.toThrow("no longer pending");
});

it("settles all parallel and subsequent questions requests after the last client disconnects", async () => {
  const { manager, pending, tasks, inputRequests } = await parallelInputFixture("questions", 2);
  manager.handleNoClientsRemaining();
  await waitUntil(() => tasks().every((task) => task.status === "completed"));
  expect(pending()).toBeUndefined();
  expect(inputRequests()).toBe(4);
});

it("starts two streamed default-delay execute tasks before either hands off", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished } = managerFor(dataDir);
  const requests = scriptedModel(() =>
    response(
      "",
      [0, 1].map(() => executeShell(gatedShell(path.join(root, "never")), "Run the fixture.")),
    ),
  );
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "parallel-default",
    approvalLevel: "bypass-approval",
  });
  await manager.submitUserTurn(sessionId, { text: "Run independent checks." });
  await waitUntil(async () => {
    const tasks = manager.snapshot(sessionId).backgroundTasks ?? [];
    if (tasks.length !== 2) return false;
    const outputs = await Promise.all(tasks.map((task) => readFile(task.outputPath, "utf8")));
    return outputs.every((output) => output.includes("started"));
  });
  const tasks = manager.snapshot(sessionId).backgroundTasks!;
  expect(tasks.every((task) => !task.background && task.status === "running")).toBe(true);
  expect(finished).toEqual([]);
  expect(requests).toHaveLength(1);
  await manager.closeSession(sessionId);
  for (const task of tasks) {
    const record = openSessionStore(dataDir).getBackgroundTask(task.ownerSessionId, task.id);
    expect(record?.status).toBe("stopped");
  }
});

it("moves a foreground execute task to the background and resumes its caller", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished } = managerFor(dataDir);
  const requests = scriptedModel((_body, index) =>
    index === 0
      ? response("", executeShell(gatedShell(path.join(root, "never")), "Run the fixture."))
      : response("Shell moved to the background."),
  );
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "move-to-background",
    approvalLevel: "bypass-approval",
  });
  await manager.submitUserTurn(sessionId, { text: "Run the check." });
  await waitUntil(() => {
    const task = manager.snapshot(sessionId).backgroundTasks?.[0];
    return task?.status === "running" && !task.background;
  });
  const task = manager.snapshot(sessionId).backgroundTasks![0]!;
  const moved = await manager.moveToBackground(sessionId, task.toolCallId);
  expect(moved).toMatchObject({ id: task.id, background: true, status: "running" });
  await waitUntil(() => finished.length === 1);
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1])).toContain(task.id);
  expect(manager.snapshot(sessionId).backgroundTasks![0]).toMatchObject({
    id: task.id,
    background: true,
    status: "running",
  });
  await manager.closeSession(sessionId);
});

it("restores offline background replies after the acknowledged UI checkpoint without running the model", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished } = managerFor(dataDir);
  const gate = path.join(root, "release");
  const requests = scriptedModel((_body, index) =>
    index === 0
      ? response("", executeShell(gatedShell(gate), "Run the fixture.", { delay: 0 }))
      : response(index === 1 ? "The task is running." : "The offline task is complete."),
  );
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "presentation",
    approvalLevel: "bypass-approval",
  });
  await manager.submitUserTurn(sessionId, { text: "Start the task." });
  await waitUntil(() => finished.length === 1);
  const checkpoint = manager.exportArchive(sessionId, [], []) as ChatArchive & {
    presentation: { sequence: number; entries: unknown[] };
  };
  await manager.pushDesktopTimeline(sessionId, {
    turnCount: 0,
    turns: [],
    presentationSequence: checkpoint.presentation.sequence,
  });
  await writeFile(gate, "");
  await waitUntil(() => finished.length === 2);
  await manager.closeSession(sessionId);
  const resumed = managerFor(dataDir).manager;
  const reopened = await resumed.createSession({
    workspaceRoot,
    hostKind: "desktop",
    sessionId,
  });
  const archive = resumed.exportArchive(reopened.sessionId, [], []) as ChatArchive & {
    presentation: { sequence: number; entries: unknown[] };
    desktopPresentationSequence: number;
  };
  expect(archive.desktopPresentationSequence).toBe(checkpoint.presentation.sequence);
  const events = JSON.stringify(archive.presentation.entries);
  expect(events).toContain("The offline task is complete.");
  expect(events).toContain("background-task-notification");
  expect(events).not.toContain("The task is running.");
  expect(requests).toHaveLength(3);
  await expect(
    resumed.pushDesktopTimeline(reopened.sessionId, {
      turnCount: 0,
      turns: [],
      presentationSequence: checkpoint.presentation.sequence - 1,
    }),
  ).rejects.toThrow("older than the saved");
  await resumed.pushDesktopTimeline(reopened.sessionId, {
    turnCount: 0,
    turns: [],
    presentationSequence: archive.presentation.sequence,
  });
  expect(
    (resumed.exportArchive(reopened.sessionId, [], []) as typeof archive).presentation.entries,
  ).toEqual([]);
});

it("resolves streamed tool approvals while the foreground poll awaits their outcomes", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished, events } = managerFor(dataDir);
  const gate = path.join(root, "release");
  const requests = scriptedModel((_body, index) =>
    index === 0
      ? response("", executeShell(gatedShell(gate), "Run the local fixture.", { delay: 0 }))
      : response("response"),
  );
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    approvalLevel: "default",
    title: "approval",
  });
  manager.attachSession("client", { sessionId });
  await manager.submitUserTurn(sessionId, { text: "Run the check." });
  await waitUntil(() => events.some((event) => event.kind === "approval-requested"));
  expect(manager.snapshot(sessionId).backgroundTasks?.[0]).toMatchObject({
    kind: "execute",
    status: "blocked",
    background: true,
  });
  await manager.replyPendingApproval(sessionId, { kind: "allow" });
  await waitUntil(() => finished.length === 1);
  expect(manager.snapshot(sessionId).backgroundTasks?.[0]?.status).toBe("running");
  await writeFile(gate, "");
  await waitUntil(() => finished.length === 2);
  expect(requests).toHaveLength(3);
});

it("keeps detached tasks and output paths across promotion and model changes, then wakes once", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished, events } = managerFor(dataDir);
  const gate = path.join(root, "release");
  const requests = scriptedModel((_body, index) =>
    index === 0
      ? response("", executeShell(gatedShell(gate), "Run the local fixture.", { delay: 0 }))
      : response("parent response"),
  );
  const session = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "background",
    approvalLevel: "bypass-approval",
  });
  manager.attachSession("first", { sessionId: session.sessionId });
  await manager.submitUserTurn(session.sessionId, { text: "Run the requested check." });
  await waitUntil(() => finished.length === 1);
  const task = manager.snapshot(session.sessionId).backgroundTasks![0]!;
  expect(task.background).toBe(true);
  expect(task.status).toBe("running");
  expect(await manager.detachSession("first", session.sessionId)).toEqual({ closed: false });
  await manager.replaceConfig(session.sessionId, { providerId: "fixture", name: "next-model" });
  expect(manager.snapshot(session.sessionId).backgroundTasks![0]!.outputPath).toBe(task.outputPath);
  await writeFile(gate, "");
  await waitUntil(() => finished.length === 2);
  expect(requests).toHaveLength(3);
  expect(requests[2]!.model).toBe("next-model");
  expect(JSON.stringify(requests[2])).toContain(task.id);
  expect(await readFile(task.outputPath, "utf8")).toContain("done");
  expect(events.filter((event) => event.kind === "background-task-notification")).toHaveLength(1);
  expect(
    manager.attachSession("second", { sessionId: session.sessionId }).snapshot
      .backgroundTaskNotifications,
  ).toHaveLength(1);
});

it("foreground cancellation leaves detached work alive and stop_task delivers one terminal notification", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished, events } = managerFor(dataDir);
  let taskId = "";
  const requests = scriptedModel((_body, index, signal) => {
    if (index === 0)
      return response(
        "",
        executeShell(gatedShell(path.join(root, "never")), "Run the local fixture.", { delay: 0 }),
      );
    if (index === 2)
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    if (index === 3) return response("", executeStopTask(taskId));
    return response("finished");
  });
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "cancel",
    approvalLevel: "bypass-approval",
  });
  await manager.submitUserTurn(sessionId, { text: "Start the check." });
  await waitUntil(() => finished.length === 1);
  taskId = manager.snapshot(sessionId).backgroundTasks![0]!.id;
  await manager.submitUserTurn(sessionId, { text: "A different foreground request." });
  await waitUntil(() => requests.length === 3);
  manager.abort(sessionId);
  expect(manager.snapshot(sessionId).backgroundTasks![0]!.status).toBe("running");
  await manager.submitUserTurn(sessionId, { text: "Stop the check." });
  await waitUntil(() => finished.length === 3);
  expect(manager.snapshot(sessionId).backgroundTasks![0]!.status).toBe("stopped");
  expect(events.filter((event) => event.kind === "background-task-notification")).toHaveLength(1);
  expect(requests).toHaveLength(5);
});

it("explicit close stops background work", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished } = managerFor(dataDir);
  scriptedModel((_body, index) =>
    index % 2 === 0
      ? response(
          "",
          executeShell(gatedShell(path.join(root, "never")), "Run the local fixture.", {
            delay: 0,
          }),
        )
      : response("dispatched"),
  );
  const params = {
    workspaceRoot,
    hostKind: "desktop" as const,
    sessionId: randomUUID(),
    title: "close-stops-work",
    approvalLevel: "bypass-approval" as const,
  };
  const { sessionId } = await manager.createSession(params);
  await manager.submitUserTurn(sessionId, { text: "Start the check." });
  await waitUntil(() => finished.length === 1);
  const task = manager
    .snapshot(sessionId)
    .backgroundTasks!.find((entry) => entry.status === "running")!;
  await manager.closeSession(sessionId);
  const record = openSessionStore(dataDir).getBackgroundTask(task.ownerSessionId, task.id);
  expect(record?.status).toBe("stopped");
});

it("protects an unattached session while a nested runtime has unfinished work", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const manager = sessionManager(dataDir);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const { tasks } = manager["sessions"].get(sessionId)!.runtimeResult;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const taskId = await tasks.launch(
    {
      runtimeId: "child",
      kind: "execute",
      toolCallId: "work",
      input: "check",
      argumentsJson: "{}",
    },
    async (context) => {
      await context.update({}, "blocked");
      await gate;
      return { output: createToolExecutionTextOutput("done") };
    },
  );
  const cleanup = () => manager.detachSession("unattached", sessionId, { closeIfUnattached: true });
  try {
    await waitUntil(() => manager.snapshot(sessionId).backgroundTasks?.[0]?.status === "blocked");
    expect(manager.hasActiveBackgroundTasks(sessionId)).toBe(true);
    expect(await cleanup()).toEqual({ closed: false });
  } finally {
    finish();
  }
  await tasks.initialResult(taskId, { runtimeId: "main" }, { type: false });
  expect(manager.hasActiveBackgroundTasks(sessionId)).toBe(false);
  expect(await cleanup()).toEqual({ closed: true });
  expect(manager.hasActiveBackgroundTasks(sessionId)).toBe(false);
});

it("restores interrupted work and its UI timeline without invoking the model or duplicating notices", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const storageKey = randomUUID();
  const owner = await createBackgroundTaskOwner(dataDir);
  new RuntimeSessionStore(dataDir, storageKey).save({
    sessionId: storageKey,
    kind: "default",
    workspaceRoot,
    initialized: true,
    archive: {
      messages: [],
      assistantAux: [],
      llmHistory: [
        {
          role: "user",
          content: createLlmMessageContentFromTextAndImages("The original goal."),
        },
      ],
    },
  });
  openSessionStore(dataDir).replaceTimeline(storageKey, [{ id: "existing-turn" }]);
  const tasks = new SessionBackgroundTaskStore({
    spiritDataDir: dataDir,
    ownerSessionId: storageKey,
    owner: owner.owner,
  });
  const task = await tasks.create({
    ownerSessionId: storageKey,
    runtimeId: "main",
    toolCallId: "orphan",
    kind: "execute",
    input: "previous check",
    argumentsJson: "{}",
  });
  await tasks.save({ ...task, status: "running", background: true, elapsedMs: 175 });
  await owner.close();
  const requests = scriptedModel(() => response("unexpected"));
  const { manager } = managerFor(dataDir);
  const params = { workspaceRoot, hostKind: "desktop" as const, sessionId: storageKey };
  const first = await manager.createSession(params);
  const snapshot = manager.snapshot(first.sessionId);
  expect(snapshot.backgroundTasks![0]).toMatchObject({
    status: "interrupted",
    elapsedMs: 175,
    elapsedApproximate: true,
  });
  expect(manager.hasActiveBackgroundTasks(first.sessionId)).toBe(false);
  expect(snapshot.backgroundTaskNotifications).toHaveLength(1);
  expect(manager.getDesktopTimeline(first.sessionId)).toEqual({
    revision: 1,
    timeline: [{ id: "existing-turn" }],
    projectedMessages: [],
  });
  await manager.replaceConfig(first.sessionId);
  await manager.closeSession(first.sessionId);
  const second = await manager.createSession(params);
  expect(manager.snapshot(second.sessionId).backgroundTaskNotifications).toHaveLength(1);
  await new Promise((resolve) => setTimeout(resolve, 75));
  expect(requests).toHaveLength(0);
});

it("retains an imported UI baseline and offline replies before the first checkpoint", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finished } = managerFor(dataDir);
  const requests = scriptedModel(() => response("New reply."));
  const input = {
    workspaceRoot,
    hostKind: "cli" as const,
    sessionId: randomUUID(),
    title: "ui-baseline",
  };
  const { sessionId } = await manager.createSession(input);
  const timeline = [{ turnId: 1, createdOrder: 0, segments: [] }];
  await manager.replaceFromArchive(sessionId, {
    messages: [],
    assistantAux: [],
    llmHistory: [{ role: "user", content: createLlmMessageContentFromText("Imported context.") }],
    desktopMessageTimeline: timeline,
  });
  await manager.submitUserTurn(sessionId, { text: "New request." });
  await waitUntil(() => finished.length === 1);
  await manager.closeSession(sessionId);
  const restored = await manager.createSession(input);
  const archive = manager.exportArchive(restored.sessionId, [], []) as {
    desktopMessageTimeline: unknown[];
    presentation: { entries: unknown[] };
  };
  expect(archive.desktopMessageTimeline).toEqual(timeline);
  expect(archive.presentation.entries).toContainEqual(
    expect.objectContaining({
      kind: "user",
      text: "New request.",
    }),
  );
  expect(archive.presentation.entries).toContainEqual(
    expect.objectContaining({
      kind: "runtime",
      event: { kind: "assistant-chunk", text: "New reply." },
    }),
  );
  expect(requests).toHaveLength(1);
});

it("reopens an archived child once for concurrent viewing and messaging with its saved approval level", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finishedSessionIds } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const child = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    sessionKind: "subagent",
    approvalLevel: "bypass-approval",
    origin: {
      threadRootId: parent.sessionId,
      subagentOrigin: { parentSessionId: parent.sessionId, parentToolCallId: "worker" },
    },
  });
  await manager.closeSession(child.sessionId);
  const requests = scriptedModel(() => response("Local reply."));
  const [archive] = await Promise.all([
    manager.subagentSessionArchive(parent.sessionId, child.sessionId),
    manager.sendMessage(parent.sessionId, child.sessionId, "Continue."),
  ]);
  expect(archive).toBeTruthy();
  await waitUntil(() => finishedSessionIds.includes(child.sessionId));
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0]?.messages)).toContain("Continue.");
  expect(manager.getSession(child.sessionId)?.approvalLevel).toBe("bypass-approval");
  expect(openSessionStore(dataDir).getSession(child.sessionId)?.approvalLevel).toBe(
    "bypass-approval",
  );
});

it("inherits the restored parent's model when the global model differs", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const { manager, finishedSessionIds } = managerFor(dataDir);
  const parent = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    modelRef: { providerId: "fixture", name: "next-model" },
  });
  await manager.closeSession(parent.sessionId);
  const restored = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    sessionId: parent.sessionId,
  });
  expect(restored.model).toBe("next-model");
  const requests = scriptedModel(() => response("Done."));
  const child = await manager.createThread(parent.sessionId, "follow-up", {
    kind: "user",
    message: "Follow up.",
  });
  await waitUntil(() => finishedSessionIds.includes(child.sessionId));
  expect(requests[0]?.model).toBe("next-model");
});

async function initializeWorktreeFixture(workspaceRoot: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: workspaceRoot, stdio: "pipe" });
  git("init", "--quiet");
  await writeFile(path.join(workspaceRoot, "AGENTS.md"), "Use the fixture marker.\n");
  await writeFile(path.join(workspaceRoot, "tracked.txt"), "committed");
  git("add", "AGENTS.md", "tracked.txt");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  return git;
}

it.each(["denied", "cancelled"] as const)(
  "rolls back the worktree and session when the first prompt is %s",
  async (reason) => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    const git = await initializeWorktreeFixture(workspaceRoot);
    const before = git("worktree", "list", "--porcelain").toString();
    if (reason === "denied") {
      await writeFile(
        path.join(dataDir, "deny.sh"),
        `#!/bin/sh
cat > /dev/null
echo '{"permission":"deny","userMessage":"Denied by fixture."}'
`,
        { mode: 0o755 },
      );
      await writeFile(
        path.join(dataDir, "hooks.json"),
        JSON.stringify({
          version: 1,
          hooks: {
            submitPrompt: [{ command: "./deny.sh" }],
          },
        }),
      );
    }
    const controller = new AbortController();
    const manager = sessionManager(dataDir, {
      broadcastTitleUpdated: () => {
        if (reason === "cancelled") controller.abort(new Error("Cancelled before dispatch."));
      },
    });
    const parent = await manager.createSession({ workspaceRoot, hostKind: "cli" });
    let childId: string | undefined;
    const requests = scriptedModel((request) => {
      if (!isWorktreeNamingRequest(request)) return response("Unexpected reply.");
      childId = manager
        .listSessions({ includeSubagents: true })
        .find((session) => session.sessionKind === "subagent")?.sessionId;
      return worktreeResponse({ worktreeName: "spirit-rollback", branchName: "spirit/rollback" });
    });
    await expect(
      manager.createThread(
        parent.sessionId,
        "worker",
        {
          kind: "subagent",
          message: "Inspect.",
          worktree: true,
        },
        controller.signal,
      ),
    ).rejects.toThrow(reason === "denied" ? "Denied by fixture." : "Cancelled before dispatch.");
    expect(requests).toHaveLength(1);
    expect(childId).toBeDefined();
    expect(manager.getSession(childId!)).toBeUndefined();
    expect(openSessionStore(dataDir).getSession(childId!)).toBeUndefined();
    expect(git("worktree", "list", "--porcelain").toString()).toBe(before);
    expect(git("branch", "--list", "spirit/rollback").toString()).toBe("");
  },
);

it("runs a worktree child with scoped instructions, branch, filesystem, and isolated reply events", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  await initializeWorktreeFixture(workspaceRoot);
  await writeFile(path.join(workspaceRoot, "tracked.txt"), "dirty");
  await writeFile(path.join(workspaceRoot, "local-only.txt"), "untracked");
  const { manager, events, eventSessionIds, snapshots } = managerFor(dataDir);
  const requests = scriptedModel((body) => {
    if (isWorktreeNamingRequest(body)) {
      return worktreeResponse({
        worktreeName: "spirit-inspect-fixture",
        branchName: "spirit/inspect-fixture",
      });
    }
    const { child, results } = threadRequest(body, sessionId);
    if (results) return response(child ? "Child final response." : "Parent final response.");
    if (!child) {
      return response(
        "",
        executeSubagent(
          { prompt: "Inspect the fixture worktree.", worktree: true },
          { type: false },
        ),
      );
    }
    return response(
      "",
      executeShell(
        nodeCommand(
          "const fs=require('node:fs');console.log(JSON.stringify({cwd:process.cwd(),tracked:fs.readFileSync('tracked.txt','utf8'),local:fs.existsSync('local-only.txt')}));",
        ),
        "Inspect the fixture worktree.",
        { type: false },
      ),
    );
  });
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "worktree",
    approvalLevel: "default",
  });
  await manager.submitUserTurn(sessionId, { text: "Delegate the worktree inspection." });
  await waitUntil(() =>
    snapshots.some((snapshot) => Boolean(snapshot.currentPendingApproval?.subagentSessionId)),
  );
  await manager.replyPendingApproval(sessionId, { kind: "allow" });
  await waitUntil(
    () =>
      !manager.getSession(sessionId)?.isBusy &&
      manager.snapshot(sessionId).childSessions?.[0]?.status === "completed",
  );
  const namingRequests = requests.filter(isWorktreeNamingRequest);
  const chatRequests = requests.filter((body) => !isWorktreeNamingRequest(body));
  const childRequests = chatRequests.filter((body) => threadRequest(body, sessionId).child);
  expect(chatRequests).toHaveLength(4);
  expect(childRequests).toHaveLength(2);
  expect(namingRequests).toHaveLength(1);
  expect(JSON.stringify(namingRequests[0])).toContain("Inspect the fixture worktree.");
  const snapshot = manager.snapshot(sessionId);
  const child = snapshot.childSessions![0]!;
  expect(child.status).toBe("completed");
  expect(path.basename(child.worktreePath!)).toBe("spirit-inspect-fixture");
  expect(child.worktreeBranch).toBe("spirit/inspect-fixture");
  expect(JSON.stringify(childRequests[0])).toContain(child.worktreePath!);
  expect(JSON.stringify(childRequests[0])).toContain(child.worktreeBranch!);
  expect(JSON.stringify(childRequests[0])).toContain("Use the fixture marker.");
  expect(JSON.stringify(chatRequests)).toContain(child.worktreePath!);
  const childTask = manager
    .snapshot(child.sessionId)
    .backgroundTasks!.find((entry) => entry.kind === "execute")!;
  const firstLine = (await readFile(childTask.outputPath, "utf8")).trim().split("\n")[0]!;
  const output = JSON.parse(firstLine);
  expect(output).toEqual({ cwd: child.worktreePath, tracked: "committed", local: false });
  expect(await readFile(path.join(child.worktreePath!, "tracked.txt"), "utf8")).toBe("committed");
  expect(
    events
      .flatMap((event, index) =>
        event.kind === "assistant-chunk" && eventSessionIds[index] === sessionId
          ? [event.text]
          : [],
      )
      .join(""),
  ).not.toContain("Child final response.");
});

it.each([
  "complete",
  "cancel",
  "revoke",
  "revoke with a viewer",
  "take over",
  "parent takeover",
] as const)("owns a new background child's detached task and wakeup until %s", async (outcome) => {
  const { root, dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  let holds = 0;
  const manager = sessionManager(dataDir, {
    keepAlive: () => {
      holds++;
      return () => {
        holds--;
      };
    },
  });
  const gate = path.join(root, "release-child");
  const request = backgroundRequest(workspaceRoot);
  const controller = new AbortController();
  const requests = scriptedModel((body) => {
    const { child, results, lastMessage } = threadRequest(body, request.sessionId);
    if (JSON.stringify(lastMessage?.content ?? "").includes("Continue interactively."))
      return response("Interactive reply.");
    if (!child) {
      return results
        ? response("Parent done.")
        : response("", executeSubagent({ prompt: "Start work." }, { type: false }));
    }
    if (!results) return response("", executeShell(gatedShell(gate), "Wait.", { delay: 0 }));
    if (lastMessage?.role === "tool") return response("Child started.");
    if (outcome === "revoke" || outcome === "revoke with a viewer") {
      return response("", executeShell(nodeCommand("console.log('review')"), "Review."));
    }
    return response("Child woke up.");
  });
  const { result } = await manager.extensionHostBridge
    .createHostProxy("fixture")
    .background!.start({
      ...request,
      approvalLevel: "bypass-approval",
      signal: controller.signal,
    });
  expect(await result).toEqual({ status: "completed", finalReply: "Parent done." });
  await waitUntil(() => requests.length === 4);
  expect(holds).toBe(1);
  const childId = manager.snapshot(request.sessionId).childSessions[0]!.sessionId;
  await waitUntil(() => !manager.getSession(childId)?.isBusy);
  expect(manager.getSession(childId)?.configLocked).toBe(true);
  const task = manager.snapshot(childId).backgroundTasks![0]!;
  expect(task.status).toBe("running");
  const store = openSessionStore(dataDir);
  if (outcome === "parent takeover") {
    manager.attachSession("client", request);
    await manager.submitUserTurn(request.sessionId, { text: "Continue interactively." });
    await waitUntil(() => !manager.getSession(request.sessionId)?.isBusy);
    await writeFile(gate, "");
    await waitUntil(() => holds === 0);
    expect(manager.getSession(request.sessionId)?.attachmentCount).toBe(1);
    expect(manager.getSession(childId)).toBeUndefined();
    expect(JSON.stringify(store.readArchive(childId).llmHistory)).toContain("Child woke up.");
    const archive = await manager.subagentSessionArchive(request.sessionId, childId);
    expect(archive?.backgroundTaskNotifications).toMatchObject([{ task: { id: task.id } }]);
    return;
  }
  if (outcome === "take over") {
    manager.attachSession("client", { sessionId: childId });
    await manager.submitUserTurn(childId, { text: "Continue interactively." });
    controller.abort();
    await waitUntil(() => holds === 0);
    expect(manager.getSession(childId)?.configLocked).toBeFalsy();
    expect(store.getBackgroundTask(childId, task.id)?.status).toBe("running");
    await writeFile(gate, "");
    await waitUntil(() => requests.length === 6 && !manager.getSession(childId)?.isBusy);
    expect(JSON.stringify(store.readArchive(childId).llmHistory)).toContain("Child woke up.");
    return;
  }
  if (outcome === "revoke with a viewer") manager.attachSession("viewer", { sessionId: childId });
  if (outcome === "revoke" || outcome === "revoke with a viewer") {
    // The outer execute task can be running before its shell has passed authorization.
    // Revoke only after the shell starts so the next approval belongs to the wakeup.
    await waitUntil(async () => (await readFile(task.outputPath, "utf8")).includes("started"));
    await manager.setApprovalLevel(request.sessionId, "default");
    expect(manager.getSession(childId)?.approvalLevel).toBe("default");
    expect(store.getSession(childId)?.approvalLevel).toBe("default");
  }
  if (outcome === "cancel") controller.abort();
  else await writeFile(gate, "");
  await waitUntil(() => holds === 0);
  expect(manager.getSession(request.sessionId)).toBeUndefined();
  if (outcome === "revoke with a viewer") {
    expect(manager.getSession(childId)).toMatchObject({ isBusy: false, approvalLevel: "default" });
    expect(manager.getSession(childId)?.configLocked).toBeFalsy();
  } else {
    expect(manager.getSession(childId)).toBeUndefined();
  }
  expect(requests).toHaveLength(outcome === "cancel" ? 4 : 5);
  expect(store.getBackgroundTask(childId, task.id)?.status).toBe(
    outcome === "cancel" ? "stopped" : "completed",
  );
  if (outcome === "complete") {
    expect(JSON.stringify(store.readArchive(childId).llmHistory)).toContain("Child woke up.");
    expect(store.readArchive(childId).backgroundTaskNotifications).toHaveLength(1);
  }
});

it("keeps CLI target background work on its original checkout across a worktree switch", async () => {
  const { root, dataDir, workspaceRoot } = await sessionFixture();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: workspaceRoot, stdio: "pipe" });
  git("init", "--quiet");
  await writeFile(path.join(workspaceRoot, "tracked.txt"), "committed");
  git("add", "tracked.txt");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const secondParent = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const target = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    sessionKind: "subagent",
    origin: {
      subagentOrigin: {
        parentSessionId: parent.sessionId,
        parentToolCallId: "call-cli-background-target",
      },
    },
    approvalLevel: "bypass-approval",
  });
  const gate = path.join(root, "release-cli-worktree");
  const script = `const fs=require("node:fs");console.log(JSON.stringify({phase:"started",cwd:process.cwd()}));const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(gate)}))return;console.log(JSON.stringify({phase:"done",cwd:process.cwd()}));clearInterval(timer);},20);`;
  const requests: Record<string, unknown>[] = [];
  const namingRequests: Record<string, unknown>[] = [];
  setLlmFetchTransportOverrideForTests((_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (isWorktreeNamingRequest(body)) {
      namingRequests.push(body);
      return Promise.resolve(
        worktreeResponse({
          worktreeName: "spirit-switch-cli-target",
          branchName: "spirit/switch-cli-target",
        }),
      );
    }
    if (isTitleRequest(body)) return Promise.resolve(titleResponse("CLI"));
    requests.push(body);
    const index = requests.length - 1;
    if (index === 0)
      return Promise.resolve(
        response(
          "",
          executeShell(nodeCommand(script), "Run the original checkout fixture.", { delay: 0 }),
        ),
      );
    return Promise.resolve(
      response(
        index === 1 ? "Background started" : index === 2 ? "Worktree reply" : "Background finished",
      ),
    );
  });

  await manager.sendMessage(parent.sessionId, target.sessionId, "Start CLI background work");
  await waitUntil(() => requests.length === 2 && !manager.getSession(target.sessionId)?.isBusy);
  const running = manager
    .snapshot(target.sessionId)
    .backgroundTasks?.find((task) => task.kind === "execute");
  expect(running?.status).toBe("running");

  await manager.setSessionWorktree(target.sessionId, { task: "Switch CLI target to a worktree" });
  await manager.sendMessage(
    secondParent.sessionId,
    target.sessionId,
    "Switch CLI target to a worktree",
  );
  await waitUntil(() => requests.length === 3 && !manager.getSession(target.sessionId)?.isBusy);
  const moved = manager.getSession(target.sessionId)!;
  expect(moved.workLocation).toBe("worktree");
  expect(moved.worktreePath).not.toBe(workspaceRoot);
  expect(path.basename(moved.worktreePath!)).toBe("spirit-switch-cli-target");
  expect(moved.worktreeBranch).toBe("spirit/switch-cli-target");
  expect(namingRequests).toHaveLength(1);
  expect(JSON.stringify(namingRequests[0])).toContain("Switch CLI target to a worktree");
  const preserved = manager
    .snapshot(target.sessionId)
    .backgroundTasks?.find((task) => task.kind === "execute");
  expect(preserved).toMatchObject({ status: "running", outputPath: running!.outputPath });

  await writeFile(gate, "");
  await waitUntil(() => requests.length === 4);
  const output = await readFile(running!.outputPath, "utf8");
  const lines = output
    .trim()
    .split("\n")
    .slice(0, 2)
    .map((line) => JSON.parse(line));
  const originalCheckout = await realpath(workspaceRoot);
  expect(lines).toEqual([
    { phase: "started", cwd: originalCheckout },
    { phase: "done", cwd: originalCheckout },
  ]);
  expect(JSON.stringify(manager.exportArchive(target.sessionId, [], []))).toContain(
    "Switch CLI target to a worktree",
  );
});
