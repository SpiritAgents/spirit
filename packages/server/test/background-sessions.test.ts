import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createLlmMessageContentFromTextAndImages,
  setLlmFetchTransportOverrideForTests,
  type ChatArchive,
  type BackgroundTaskRecord,
  type JsonValue,
  type RuntimeEvent,
} from "@spiritagent/agent-core";
import { createBackgroundTaskOwner, isSessionId } from "@spiritagent/sessions";
import { SessionBackgroundTaskStore } from "@spiritagent/sessions/store/background-task-store";
import { RuntimeSessionStore } from "@spiritagent/sessions/store/runtime-session-store";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { SessionManager } from "../src/session-manager.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "bs-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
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
          models: [{ name: "fixture-model" }, { name: "next-model" }],
        },
      ],
      activeModel: { providerId: "fixture", name: "fixture-model" },
    }),
  );
  return { root, dataDir, workspaceRoot };
}

function managerFor(dataDir: string) {
  const events: RuntimeEvent<JsonValue>[] = [];
  const childEvents: RuntimeEvent<JsonValue>[] = [];
  const finished: string[] = [];
  const eventSessionIds: string[] = [];
  const finishedSessionIds: string[] = [];
  const snapshots: ReturnType<SessionManager["snapshot"]>[] = [];
  const manager = new SessionManager(dataDir, {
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
    broadcastTrustRequest: () => {},
    broadcastFileChange: () => {},
  });
  cleanups.push(() => manager.shutdown());
  return { manager, events, eventSessionIds, childEvents, finished, finishedSessionIds, snapshots };
}

function response(
  text: string,
  tool?: { name: string; arguments: object } | { name: string; arguments: object }[],
): Response {
  const tools = tool ? (Array.isArray(tool) ? tool : [tool]) : [];
  const delta = tools.length
    ? {
        tool_calls: tools.map((entry, index) => ({
          index,
          id: `call-${entry.name}${tools.length > 1 ? `-${index}` : ""}`,
          type: "function",
          function: { name: entry.name, arguments: JSON.stringify(entry.arguments) },
        })),
      }
    : { content: text };
  const chunk = {
    id: "fixture-completion",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function jsonSchemaResponse(payload: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      id: "fixture-json-schema",
      object: "chat.completion",
      created: 0,
      model: "fixture-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: JSON.stringify(payload) },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}

function isWorktreeNamingRequest(request: Record<string, unknown>): boolean {
  const format = request.response_format as { json_schema?: { name?: string } } | undefined;
  return format?.json_schema?.name === "worktree_names";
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
    requests.push(request);
    return Promise.resolve(answer(request, requests.length - 1, init?.signal));
  });
  return requests;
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
  args: { prompt: string; worktree?: boolean; model?: string; session_id?: string },
  background?: { type?: boolean; delay?: number },
) {
  return {
    name: "execute",
    arguments: {
      code: `return await tools.subagent(${JSON.stringify(args)});`,
      ...(background !== undefined ? { background } : {}),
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

it("rejects a second host opening an idle session with no task records", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const first = managerFor(dataDir).manager;
  const second = managerFor(dataDir).manager;
  const input = {
    workspaceRoot,
    hostKind: "desktop" as const,
    sessionId: randomUUID(),
  };
  const session = await first.createSession(input);
  expect(first.snapshot(session.sessionId).backgroundTasks).toEqual([]);
  await expect(second.createSession(input)).rejects.toThrow("active in another runtime");
  await first.closeSession(session.sessionId);
  await expect(second.createSession(input)).resolves.toHaveProperty("sessionId");
});

async function waitUntil(predicate: () => boolean | Promise<boolean>) {
  await expect.poll(predicate, { timeout: 8_000, interval: 20 }).toBe(true);
}

async function parallelInputFixture(kind: "approval" | "questions", rounds = 1) {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager, events, eventSessionIds } = managerFor(dataDir);
  let inputRequests = 0;
  scriptedModel((body) => {
    const messages = body["messages"] as { role: string; content: unknown }[];
    const child = JSON.stringify(
      messages.find((message) => message.role === "user")?.content,
    ).includes("Parallel child");
    const results = messages.filter((message) => message.role === "tool").length;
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
  const tasks = () =>
    manager.snapshot(sessionId).backgroundTasks?.filter((task) => task.kind === "execute") ?? [];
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

it.each(["approval", "questions"] as const)(
  "rejects a stale %s reply instead of answering the next parallel child",
  async (kind) => {
    const { pending, reply, tasks, requests } = await parallelInputFixture(kind);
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
  },
);

it.each(["approval", "questions"] as const)(
  "settles all parallel and subsequent %s requests after the last client disconnects",
  async (kind) => {
    const { manager, pending, tasks, inputRequests } = await parallelInputFixture(kind, 2);
    manager.handleNoClientsRemaining();
    await waitUntil(() => tasks().every((task) => task.status === "completed"));
    expect(pending()).toBeUndefined();
    expect(inputRequests()).toBe(4);
  },
);

it("starts two streamed default-delay execute tasks before either hands off", async () => {
  const { root, dataDir, workspaceRoot } = await fixture();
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
  const { root, dataDir, workspaceRoot } = await fixture();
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
  const { root, dataDir, workspaceRoot } = await fixture();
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
  const { root, dataDir, workspaceRoot } = await fixture();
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
  const { root, dataDir, workspaceRoot } = await fixture();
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
  const { root, dataDir, workspaceRoot } = await fixture();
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

it("reset and explicit close stop work while reset preserves an intentionally empty archive", async () => {
  const { root, dataDir, workspaceRoot } = await fixture();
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
    title: "reset",
    approvalLevel: "bypass-approval" as const,
  };
  const { sessionId } = await manager.createSession(params);
  await manager.submitUserTurn(sessionId, { text: "Start the check." });
  await waitUntil(() => finished.length === 1);
  await manager.reset(sessionId);
  expect(manager.snapshot(sessionId).backgroundTasks![0]!.status).toBe("stopped");
  expect((manager.exportArchive(sessionId, [], []) as ChatArchive).llmHistory).toHaveLength(0);
  await manager.closeSession(sessionId);
  const restored = await manager.createSession(params);
  expect(restored.restoredFromDisk).toBe(true);
  expect(
    (manager.exportArchive(restored.sessionId, [], []) as ChatArchive).llmHistory,
  ).toHaveLength(0);
  await manager.submitUserTurn(restored.sessionId, { text: "Start another check." });
  await waitUntil(() => finished.length === 2);
  const task = manager
    .snapshot(restored.sessionId)
    .backgroundTasks!.find((entry) => entry.status === "running")!;
  await manager.closeSession(restored.sessionId);
  const record = openSessionStore(dataDir).getBackgroundTask(task.ownerSessionId, task.id);
  expect(record?.status).toBe("stopped");
});

it("restores interrupted work and its UI timeline without invoking the model or duplicating notices", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const storageKey = randomUUID();
  const owner = await createBackgroundTaskOwner(dataDir);
  new RuntimeSessionStore(dataDir, storageKey).save({
    sessionId: storageKey,
    kind: "default",
    workspaceRoot,
    agentMode: "plan",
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
  expect(snapshot.backgroundTaskNotifications).toHaveLength(1);
  expect(manager.getDesktopTimeline(first.sessionId)).toEqual({
    revision: 1,
    timeline: [{ id: "existing-turn" }],
  });
  await manager.replaceConfig(first.sessionId);
  expect(JSON.stringify(await manager.exportState(first.sessionId))).toContain(
    "You are in Plan mode",
  );
  await manager.closeSession(first.sessionId);
  const second = await manager.createSession(params);
  expect(manager.snapshot(second.sessionId).backgroundTaskNotifications).toHaveLength(1);
  await new Promise((resolve) => setTimeout(resolve, 75));
  expect(requests).toHaveLength(0);
});

it("retains an imported UI baseline and offline replies before the first checkpoint", async () => {
  const { dataDir, workspaceRoot } = await fixture();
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
    llmHistory: [{ role: "user", content: "Imported context." }],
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

it("runs a worktree child with scoped instructions, branch, filesystem, and isolated reply events", async () => {
  const { dataDir, workspaceRoot } = await fixture();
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
  await writeFile(path.join(workspaceRoot, "tracked.txt"), "dirty");
  await writeFile(path.join(workspaceRoot, "local-only.txt"), "untracked");
  const { manager, events, eventSessionIds, snapshots } = managerFor(dataDir);
  const namingRequests: Record<string, unknown>[] = [];
  const chatRequests: Record<string, unknown>[] = [];
  setLlmFetchTransportOverrideForTests((_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (isWorktreeNamingRequest(body)) {
      namingRequests.push(body);
      return Promise.resolve(
        jsonSchemaResponse({
          worktreeName: "spirit-inspect-fixture",
          branchName: "spirit/inspect-fixture",
        }),
      );
    }
    chatRequests.push(body);
    const index = chatRequests.length - 1;
    if (index === 0)
      return Promise.resolve(
        response(
          "",
          executeSubagent(
            { prompt: "Inspect the fixture worktree.", worktree: true },
            { type: false },
          ),
        ),
      );

    if (index === 1)
      return Promise.resolve(
        response(
          "",
          executeShell(
            nodeCommand(
              "const fs=require('node:fs');console.log(JSON.stringify({cwd:process.cwd(),tracked:fs.readFileSync('tracked.txt','utf8'),local:fs.existsSync('local-only.txt')}));",
            ),
            "Inspect the fixture worktree.",
            { type: false },
          ),
        ),
      );
    return Promise.resolve(
      response(index === 2 ? "Child final response." : "Parent final response."),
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
  await expect
    .poll(
      () =>
        manager.snapshot(sessionId).backgroundTasks?.find((task) => task.kind === "execute")
          ?.status,
    )
    .toBe("blocked");
  await manager.replyPendingApproval(sessionId, { kind: "allow" });
  await waitUntil(() => chatRequests.length === 4);
  expect(chatRequests).toHaveLength(4);
  expect(namingRequests).toHaveLength(1);
  expect(JSON.stringify(namingRequests[0])).toContain("Inspect the fixture worktree.");
  const snapshot = manager.snapshot(sessionId);
  const child = snapshot.childSessions![0]!;
  expect(child.status).toBe("completed");
  expect(path.basename(child.worktreePath!)).toBe("spirit-inspect-fixture");
  expect(child.worktreeBranch).toBe("spirit/inspect-fixture");
  expect(JSON.stringify(chatRequests[1])).toContain(child.worktreePath!);
  expect(JSON.stringify(chatRequests[1])).toContain(child.worktreeBranch!);
  expect(JSON.stringify(chatRequests[1])).toContain("Use the fixture marker.");
  expect(JSON.stringify(chatRequests[3])).toContain(
    `<subagent_worktree_at>path=${child.worktreePath!},branch=${child.worktreeBranch!}</subagent_worktree_at>`,
  );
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

it("keeps target background work on its original model and mode without waking the parent", async () => {
  const { root, dataDir, workspaceRoot } = await fixture();
  const { manager, finishedSessionIds } = managerFor(dataDir);
  const gate = path.join(root, "release-child");
  const childRequests: Record<string, unknown>[] = [];
  let parentRequests = 0;
  scriptedModel((request) => {
    const tools = request.tools as { function: { name: string; description?: string } }[];
    const executeTool = tools.find((tool) => tool.function.name === "execute");
    const isChild = !String(executeTool?.function.description ?? "").includes("tools.subagent(");
    if (isChild) {
      childRequests.push(request);
      return childRequests.length === 1
        ? response("", executeShell(gatedShell(gate), "Run the child fixture.", { delay: 0 }))
        : response("Child progress.");
    }
    return ++parentRequests === 1
      ? response("", executeSubagent({ prompt: "Run the child fixture." }, { delay: 0 }))
      : response("Parent progress.");
  });
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    title: "child-lifecycle",
    approvalLevel: "bypass-approval",
  });
  await manager.submitUserTurn(sessionId, { text: "Delegate the fixture." });
  await waitUntil(
    () =>
      finishedSessionIds.filter((id) => id === sessionId).length === 1 &&
      childRequests.length === 2,
  );
  const targetId = manager.snapshot(sessionId).childSessions[0]?.sessionId;
  expect(targetId).toBeTruthy();
  // The caller's own Subagent task notification still wakes the parent once.
  await waitUntil(() => finishedSessionIds.filter((id) => id === sessionId).length === 2);
  await manager.setAgentMode(sessionId, "ask");
  await manager.replaceConfig(sessionId, { providerId: "fixture", name: "next-model" });
  const parentCompletionsAfterReconfigure = finishedSessionIds.filter(
    (id) => id === sessionId,
  ).length;
  await writeFile(gate, "");
  await waitUntil(() => childRequests.length === 3);
  expect(childRequests).toHaveLength(3);
  expect(childRequests.every((request) => request.model === "fixture-model")).toBe(true);
  expect(
    (childRequests[2]!.tools as { function: { name: string; description?: string } }[]).some(
      (tool) =>
        tool.function.name === "execute" &&
        String(tool.function.description ?? "").includes("tools.shell("),
    ),
  ).toBe(true);
  expect(
    manager.snapshot(targetId!).backgroundTasks!.every((task) => task.status === "completed"),
  ).toBe(true);
  expect(finishedSessionIds.filter((id) => id === sessionId)).toHaveLength(
    parentCompletionsAfterReconfigure,
  );
});

function delegatedContext() {
  const updates: Array<Partial<BackgroundTaskRecord>> = [];
  const outputs: string[] = [];
  return {
    updates,
    outputs,
    context: {
      taskId: "task_delegate",
      signal: new AbortController().signal,
      update: async (metadata: Partial<BackgroundTaskRecord>) => {
        updates.push(metadata);
      },
      writeOutput: async (text: string) => {
        outputs.push(text);
      },
    },
  };
}

async function writeModelSelectionConfig(dataDir: string) {
  await writeFile(
    path.join(dataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "alpha",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://alpha.invalid/v1" },
          credentials: { apiKey: { value: "fixture-key" } },
          models: [
            { name: "shared", profile: { capabilities: ["languageModel"] } },
            { name: "vendor/reasoning", profile: { capabilities: ["languageModel"] } },
            { name: "image-only", profile: { capabilities: ["imageGeneration"] } },
          ],
        },
        {
          id: "beta",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://beta.invalid/v1" },
          credentials: { apiKey: { value: "fixture-key" } },
          models: [
            { name: "shared", profile: { capabilities: ["languageModel"] } },
            { name: "image-only", profile: { capabilities: ["imageGeneration"] } },
          ],
        },
      ],
      activeModel: { providerId: "alpha", name: "shared" },
    }),
  );
}

function subagentModelDescription(request: Record<string, unknown>): string {
  const tools = request.tools as Array<{
    function: {
      name: string;
      description?: string;
    };
  }>;
  const executeTool = tools.find((tool) => tool.function.name === "execute");
  if (!executeTool?.function.description) throw new Error("Missing execute tool definition.");
  return executeTool.function.description;
}

function captureModelCalls() {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  setLlmFetchTransportOverrideForTests((url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url: String(url), body });
    return Promise.resolve(response(`Reply ${calls.length}`));
  });
  return calls;
}

async function writeActiveModel(dataDir: string, modelRef: { providerId: string; name: string }) {
  const configPath = path.join(dataDir, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  config.activeModel = modelRef;
  await writeFile(configPath, JSON.stringify(config));
}

it("refreshes the subagent language-model catalog in live tool definitions", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  await writeModelSelectionConfig(dataDir);
  const { manager, finished } = managerFor(dataDir);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const requests = scriptedModel(() => response("Catalog response."));

  await manager.submitUserTurn(sessionId, { text: "Inspect the initial catalog." });
  await waitUntil(() => finished.length === 1);
  const initialDescription = subagentModelDescription(
    requests.find((request) => Array.isArray(request.tools))!,
  );
  expect(initialDescription).toContain(
    "Available language models: alpha::shared, alpha::vendor/reasoning, beta::shared.",
  );
  expect(initialDescription).not.toContain("image-only");

  const configPath = path.join(dataDir, "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as {
    providers: Array<Record<string, unknown>>;
  };
  config.providers = config.providers.filter((provider) => provider.id !== "beta");
  config.providers.push({
    id: "gamma",
    extensionId: "built-in/custom",
    provider: "custom",
    config: { protocol: "chat-completions", baseUrl: "https://gamma.invalid/v1" },
    credentials: { apiKey: { value: "fixture-key" } },
    models: [{ name: "latest", profile: { capabilities: ["languageModel"] } }],
  });
  await writeFile(configPath, JSON.stringify(config));

  await manager.submitUserTurn(sessionId, { text: "Inspect the updated catalog." });
  await waitUntil(() => finished.length === 2);
  const refreshedDescription = subagentModelDescription(
    requests.filter((request) => Array.isArray(request.tools))[1]!,
  );
  expect(refreshedDescription).toContain(
    "Available language models: alpha::shared, alpha::vendor/reasoning, gamma::latest.",
  );
  expect(refreshedDescription).not.toContain("beta::shared");
});

it("selects and preserves exact provider models across native subagent continuations", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  await writeModelSelectionConfig(dataDir);
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = captureModelCalls();

  const first = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "Use the duplicate model from the second provider",
    model: "beta::shared",
    parentToolCallId: "call-explicit-new",
    context: first.context,
  });
  const targetId = first.updates[0]?.sessionId;
  if (!targetId) throw new Error("Missing delegated session ID.");
  expect(first.updates[0]?.model).toBe("beta::shared");
  const delegatedTranscript = first.updates[0]?.sessionTranscript;
  if (!delegatedTranscript) throw new Error("Missing delegated session transcript.");
  expect(path.basename(delegatedTranscript)).toBe("transcript.jsonl");
  await waitUntil(async () =>
    (await readFile(delegatedTranscript, "utf8").catch(() => "")).includes(
      "Use the duplicate model from the second provider",
    ),
  );
  expect(calls[0]).toMatchObject({ body: { model: "shared" } });
  expect(calls[0]?.url).toContain("beta.invalid");

  const switched = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: targetId,
    prompt: "Switch to a slash-containing model on the first provider",
    model: "alpha::vendor/reasoning",
    parentToolCallId: "call-explicit-resume",
    context: switched.context,
  });
  expect(switched.updates[0]?.model).toBe("alpha::vendor/reasoning");
  expect(calls[1]).toMatchObject({ body: { model: "vendor/reasoning" } });
  expect(calls[1]?.url).toContain("alpha.invalid");
  expect(manager.getSession(targetId)?.model).toBe("vendor/reasoning");

  await manager.closeSession(targetId);
  const preserved = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: targetId,
    prompt: "Preserve the restored target model",
    parentToolCallId: "call-preserved-resume",
    context: preserved.context,
  });
  expect(preserved.updates[0]?.model).toBe("alpha::vendor/reasoning");
  expect(calls[2]).toMatchObject({ body: { model: "vendor/reasoning" } });
  expect(calls[2]?.url).toContain("alpha.invalid");

  const inherited = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "Inherit the parent model for a new child",
    parentToolCallId: "call-inherited-new",
    context: inherited.context,
  });
  expect(inherited.updates[0]?.model).toBe("alpha::shared");
  expect(calls[3]).toMatchObject({ body: { model: "shared" } });
  expect(calls[3]?.url).toContain("alpha.invalid");

  const sessionIds = manager
    .listSessions({ includeSubagents: true })
    .map((session) => session.sessionId)
    .sort();
  for (const [index, model] of ["shared", "missing::shared", "alpha::image-only"].entries()) {
    const invalid = delegatedContext();
    await expect(
      manager.delegateSubagentTurn(parent.sessionId, {
        prompt: "Reject before any worktree or turn",
        model,
        worktree: true,
        parentToolCallId: `call-invalid-${index}`,
        context: invalid.context,
      }),
    ).rejects.toThrow(/subagent model/i);
  }
  expect(calls).toHaveLength(4);
  expect(
    manager
      .listSessions({ includeSubagents: true })
      .map((session) => session.sessionId)
      .sort(),
  ).toEqual(sessionIds);
});

it("pins an inherited subagent model before a later active-model change", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  await writeModelSelectionConfig(dataDir);
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = captureModelCalls();

  const inherited = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "Inherit the current active model",
    parentToolCallId: "call-inherited-active",
    context: inherited.context,
  });
  const targetId = inherited.updates[0]?.sessionId;
  if (!targetId) throw new Error("Missing delegated session ID.");
  expect(calls[0]?.url).toContain("alpha.invalid");
  expect(inherited.updates[0]?.model).toBe("alpha::shared");

  await writeActiveModel(dataDir, { providerId: "beta", name: "shared" });
  await manager.closeSession(targetId);
  const continued = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: targetId,
    prompt: "Keep the inherited model after the global selection changes",
    parentToolCallId: "call-inherited-after-active-change",
    context: continued.context,
  });

  expect(continued.updates[0]?.model).toBe("alpha::shared");
  expect(calls[1]).toMatchObject({ body: { model: "shared" } });
  expect(calls[1]?.url).toContain("alpha.invalid");
});

it("pins an explicit resumed model that matches the current active model", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  await writeModelSelectionConfig(dataDir);
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const target = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = captureModelCalls();

  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Explicitly pin the current active model",
    model: "alpha::shared",
    parentToolCallId: "call-explicit-active",
    context: delegatedContext().context,
  });
  expect(calls[0]?.url).toContain("alpha.invalid");

  await writeActiveModel(dataDir, { providerId: "beta", name: "shared" });
  await manager.closeSession(target.sessionId);
  const continued = delegatedContext();
  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Keep the explicitly pinned model after the global selection changes",
    parentToolCallId: "call-explicit-after-active-change",
    context: continued.context,
  });

  expect(continued.updates[0]?.model).toBe("alpha::shared");
  expect(calls[1]).toMatchObject({ body: { model: "shared" } });
  expect(calls[1]?.url).toContain("alpha.invalid");
});

it("creates and continues native subagent sessions by ID", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager, childEvents } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  let replies = 0;
  setLlmFetchTransportOverrideForTests(async () => response(`Reply ${++replies}`));

  const first = delegatedContext();
  const created = await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "First continuation",
    parentToolCallId: "call-native",
    context: first.context,
  });
  const targetId = first.updates[0]?.sessionId;
  expect(targetId && isSessionId(targetId)).toBe(true);
  if (!targetId) throw new Error("Missing delegated session ID.");
  expect(created.output.summaryText).toContain("Reply 1");
  expect(created.output.summaryText).toContain(targetId);
  expect(JSON.stringify(childEvents)).toContain("Reply 1");
  expect(JSON.stringify(manager.exportArchive(parent.sessionId, [], []))).not.toContain(
    "First continuation",
  );
  const viewerArchive = await manager.subagentSessionArchive(parent.sessionId, targetId);
  expect(viewerArchive?.summary.parentToolCallId).toBe("call-native");
  expect(JSON.stringify(viewerArchive?.llmHistory)).toContain("First continuation");
  expect(JSON.stringify(viewerArchive?.llmHistory)).toContain("Reply 1");
  await manager.closeSession(targetId);
  const restoredViewerArchive = await manager.subagentSessionArchive(parent.sessionId, targetId);
  expect(JSON.stringify(restoredViewerArchive?.llmHistory)).toContain("Reply 1");

  const second = delegatedContext();
  const continued = await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: targetId,
    prompt: "Second continuation",
    parentToolCallId: "call-resume",
    context: second.context,
  });
  expect(continued.output.summaryText).toContain("Reply 2");
  expect(second.updates[0]?.sessionId).toBe(targetId);
  expect(
    (await manager.subagentSessionArchive(parent.sessionId, targetId, "call-native"))?.summary
      .parentToolCallId,
  ).toBe("call-native");
  expect(
    (await manager.subagentSessionArchive(parent.sessionId, targetId, "call-resume"))?.summary
      .parentToolCallId,
  ).toBe("call-resume");
  const archive = manager.exportArchive(targetId, [], []);
  expect(JSON.stringify(archive)).toContain("First continuation");
  expect(JSON.stringify(archive)).toContain("Second continuation");
  expect(JSON.stringify(archive)).toContain("Reply 2");
  expect(replies).toBe(2);
});

it("keeps the target session title in native continuation archives", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const target = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Human-created session title",
  });
  setLlmFetchTransportOverrideForTests(async () => response("Continued reply"));

  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: target.sessionId,
    prompt: "New prompt",
    parentToolCallId: "call-title",
    context: delegatedContext().context,
  });
  const archive = await manager.subagentSessionArchive(parent.sessionId, target.sessionId);
  expect(archive?.summary.title).toBe("Human-created session title");
  expect(archive?.summary.title).not.toBe("New prompt");
});

it("rejects a second agent while a target turn is active and allows the next one", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager } = managerFor(dataDir);
  const firstParent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const secondParent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const target = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    sessionKind: "subagent",
    origin: {
      subagentOrigin: { parentSessionId: firstParent.sessionId, parentToolCallId: "call-target" },
    },
  });
  let releaseFirst!: () => void;
  let calls = 0;
  setLlmFetchTransportOverrideForTests(async () => {
    calls += 1;
    if (calls === 1) {
      return new Promise<Response>((resolve) => {
        releaseFirst = () => resolve(response("First done"));
      });
    }
    return response("Next done");
  });
  const first = delegatedContext();
  const firstPromise = manager.delegateSubagentTurn(firstParent.sessionId, {
    sessionId: target.sessionId,
    prompt: "First writer",
    parentToolCallId: "call-first",
    context: first.context,
  });
  await waitUntil(() => calls === 1);
  await expect(
    manager.delegateSubagentTurn(secondParent.sessionId, {
      sessionId: target.sessionId,
      prompt: "Second writer",
      parentToolCallId: "call-second",
      context: delegatedContext().context,
    }),
  ).rejects.toThrow(/already being prompted by another agent/);
  releaseFirst();
  await firstPromise;

  await manager.delegateSubagentTurn(secondParent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Third writer",
    parentToolCallId: "call-third",
    context: delegatedContext().context,
  });
  const archive = manager.exportArchive(target.sessionId, [], []);
  expect(JSON.stringify(archive)).toContain("First writer");
  expect(JSON.stringify(archive)).not.toContain("Second writer");
  expect(JSON.stringify(archive)).toContain("Third writer");
});

it("interrupts an ordinary target turn before continuing it", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager, finished } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const secondParent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const target = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  let calls = 0;
  setLlmFetchTransportOverrideForTests(async () => {
    calls += 1;
    return response("Continued reply");
  });
  const internal = manager["sessions"].get(target.sessionId)!;
  internal.turnActive = true;
  let releaseOperations!: () => void;
  internal.operations = new Promise<void>((resolve) => {
    releaseOperations = resolve;
  });
  internal.runtimeResult.runtime.replaceHistory([
    ...internal.runtimeResult.runtime.history(),
    { role: "user", content: [{ type: "text", text: "Ordinary old turn" }] },
  ]);
  const continuation = manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Continued turn",
    parentToolCallId: "call-continue",
    context: delegatedContext().context,
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await expect(
    manager.delegateSubagentTurn(secondParent.sessionId, {
      sessionId: target.sessionId,
      prompt: "Must not interrupt the first writer",
      parentToolCallId: "call-second-during-interruption",
      context: delegatedContext().context,
    }),
  ).rejects.toThrow(/already being prompted by another agent/);
  releaseOperations();
  const result = await continuation;
  expect(result.output.summaryText).toContain("Continued reply");
  expect(finished).toContain("cancelled");
  const archive = manager.exportArchive(target.sessionId, [], []);
  expect(JSON.stringify(archive)).toContain("Ordinary old turn");
  expect(JSON.stringify(archive)).toContain("Continued turn");
});

it("persists and reuses a continued session worktree across restart", async () => {
  const { dataDir, workspaceRoot } = await fixture();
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
  const parent = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    agentMode: "debug",
    modelRef: { providerId: "fixture", name: "next-model" },
  });
  let replies = 0;
  const namingPrompts: string[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (isWorktreeNamingRequest(body)) {
      namingPrompts.push(JSON.stringify(body));
      return jsonSchemaResponse({
        worktreeName: "spirit-first-worktree-turn",
        branchName: "spirit/first-worktree-turn",
      });
    }
    return response(`Reply ${++replies}`);
  });

  const first = delegatedContext();
  const firstResult = await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "First worktree turn",
    parentToolCallId: "call-worktree-create",
    worktree: true,
    context: first.context,
  });
  const targetId = first.updates[0]?.sessionId;
  if (!targetId) throw new Error("Missing delegated session ID.");
  const created = manager.getSession(targetId)!;
  expect(created.workLocation).toBe("worktree");
  expect(created.workspaceRoot).toBe(created.worktreePath);
  expect(created.worktreePath).not.toBe(workspaceRoot);
  expect(path.basename(created.worktreePath!)).toBe("spirit-first-worktree-turn");
  expect(created.worktreeBranch).toBe("spirit/first-worktree-turn");
  expect(namingPrompts).toHaveLength(1);
  expect(namingPrompts[0]).toContain("First worktree turn");
  expect(created.model).toBe("next-model");
  expect(firstResult.output.summaryText).toContain(
    `<subagent_worktree_at>path=${created.worktreePath!},branch=${created.worktreeBranch!}</subagent_worktree_at>\n[subagent completed]`,
  );
  expect(first.updates[0]).toMatchObject({
    worktreePath: created.worktreePath,
    worktreeBranch: created.worktreeBranch,
  });

  const secondResult = await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: targetId,
    prompt: "Second worktree turn",
    parentToolCallId: "call-worktree-reuse",
    worktree: true,
    context: delegatedContext().context,
  });
  expect(secondResult.output.summaryText).toContain(
    `<subagent_worktree_at>path=${created.worktreePath!},branch=${created.worktreeBranch!}</subagent_worktree_at>\n[subagent completed]`,
  );
  expect(manager.getSession(targetId)?.worktreePath).toBe(created.worktreePath);
  const saved = new RuntimeSessionStore(dataDir, targetId).read();
  expect(saved).toMatchObject({
    workspaceRoot: created.worktreePath,
    workLocation: "worktree",
    worktreePath: created.worktreePath,
    worktreeBranch: created.worktreeBranch,
    agentMode: "debug",
  });
  await manager.shutdown();

  const restarted = managerFor(dataDir).manager;
  const restartedParent = await restarted.createSession({ workspaceRoot, hostKind: "desktop" });
  const thirdResult = await restarted.delegateSubagentTurn(restartedParent.sessionId, {
    sessionId: targetId,
    prompt: "Third worktree turn",
    parentToolCallId: "call-worktree-restored",
    worktree: true,
    context: delegatedContext().context,
  });
  expect(thirdResult.output.summaryText).toContain(
    `<subagent_worktree_at>path=${created.worktreePath!},branch=${created.worktreeBranch!}</subagent_worktree_at>\n[subagent completed]`,
  );
  const restored = restarted.getSession(targetId)!;
  expect(restored.workspaceRoot).toBe(created.worktreePath);
  expect(restored.worktreePath).toBe(created.worktreePath);
  expect(restored.worktreeBranch).toBe(created.worktreeBranch);
  expect(restored.model).toBe("next-model");
  const history = JSON.stringify(restarted.exportArchive(targetId, [], []));
  expect(history).toContain("First worktree turn");
  expect(history).toContain("Second worktree turn");
  expect(history).toContain("Third worktree turn");
  expect(namingPrompts).toHaveLength(1);
  expect(replies).toBe(3);
});

it("does not prompt or move a session when worktree creation fails", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const target = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    sessionKind: "subagent",
    origin: {
      subagentOrigin: {
        parentSessionId: parent.sessionId,
        parentToolCallId: "call-worktree-target",
      },
    },
  });
  let requests = 0;
  setLlmFetchTransportOverrideForTests(async () => {
    requests += 1;
    return response("Unexpected reply");
  });
  const delegated = delegatedContext();

  await expect(
    manager.delegateSubagentTurn(parent.sessionId, {
      sessionId: target.sessionId,
      prompt: "Must not enter history",
      parentToolCallId: "call-worktree-failure",
      worktree: true,
      context: delegated.context,
    }),
  ).rejects.toThrow();
  expect(requests).toBe(0);
  expect(delegated.outputs).toEqual([]);
  expect(manager.getSession(target.sessionId)).toMatchObject({
    workspaceRoot,
    workLocation: "local",
  });
  expect(manager.getSession(target.sessionId)?.worktreePath).toBeUndefined();
  expect(JSON.stringify(manager.exportArchive(target.sessionId, [], []))).not.toContain(
    "Must not enter history",
  );
  const recovery = await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Recovery after failure",
    parentToolCallId: "call-worktree-recovery",
    context: delegatedContext().context,
  });
  expect(recovery.output.summaryText).toContain("Unexpected reply");
  expect(recovery.output.summaryText).not.toContain("<subagent_worktree_at>");
  expect(requests).toBe(1);
  expect(JSON.stringify(manager.exportArchive(target.sessionId, [], []))).toContain(
    "Recovery after failure",
  );
});

it("keeps CLI target background work on its original checkout across a worktree switch", async () => {
  const { root, dataDir, workspaceRoot } = await fixture();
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
        jsonSchemaResponse({
          worktreeName: "spirit-switch-cli-target",
          branchName: "spirit/switch-cli-target",
        }),
      );
    }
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

  await manager.delegateSubagentTurn(parent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Start CLI background work",
    parentToolCallId: "call-cli-background-start",
    context: delegatedContext().context,
  });
  const running = manager
    .snapshot(target.sessionId)
    .backgroundTasks?.find((task) => task.kind === "execute");
  expect(running?.status).toBe("running");

  await manager.delegateSubagentTurn(secondParent.sessionId, {
    sessionId: target.sessionId,
    prompt: "Switch CLI target to a worktree",
    parentToolCallId: "call-cli-background-worktree",
    worktree: true,
    context: delegatedContext().context,
  });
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

it("attributes multiple inner subagents to their own inner toolCallIds in server snapshots and across reload", async () => {
  const { dataDir, workspaceRoot } = await fixture();
  const { manager } = managerFor(dataDir);
  const parent = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  let replies = 0;
  setLlmFetchTransportOverrideForTests(async () => response(`Reply ${++replies}`));

  await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "Audit package alpha",
    parentToolCallId: "call_exec_1#cm1",
    context: delegatedContext().context,
  });
  await manager.delegateSubagentTurn(parent.sessionId, {
    prompt: "Audit package beta",
    parentToolCallId: "call_exec_1#cm2",
    context: delegatedContext().context,
  });

  const liveChildren = manager.snapshot(parent.sessionId).childSessions;
  expect(liveChildren).toHaveLength(2);
  expect(liveChildren.map((child) => child.parentToolCallId)).toEqual([
    "call_exec_1#cm1",
    "call_exec_1#cm2",
  ]);
  expect(liveChildren.map((child) => child.title)).toEqual([
    "Audit package alpha",
    "Audit package beta",
  ]);

  await manager.closeSession(parent.sessionId);
  const reopened = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    sessionId: parent.sessionId,
  });
  const restoredChildren = manager.snapshot(reopened.sessionId).childSessions;
  expect(restoredChildren).toHaveLength(2);
  expect(new Set(restoredChildren.map((child) => child.parentToolCallId))).toEqual(
    new Set(["call_exec_1#cm1", "call_exec_1#cm2"]),
  );
});
