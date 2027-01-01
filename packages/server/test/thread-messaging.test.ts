import { writeFile } from "node:fs/promises";
import path from "node:path";
import { it, expect, vi } from "vitest";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import type { ConversationMessageSnapshot, MessageSender } from "@spiritagent/api/types";
import { computeInstanceConfigHash } from "@spiritagent/provider-host";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { executeStoredSessionCommand } from "../src/stored-session-service.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";
import { isTitleRequest, titleResponse, response } from "./model-responses.js";

interface Request {
  model: string;
  messages: { role: string; content: unknown }[];
  tools: unknown[];
  stream?: boolean;
}
function scriptedModel(reply: (request: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const req = JSON.parse(String(init?.body)) as Request;
    if (isTitleRequest(req)) return titleResponse("Generated title");
    calls.push(req);
    return reply(req);
  });
  return calls;
}
const execute = (code: string) => ({
  name: "execute",
  arguments: { code, background: { type: false } },
});
const waitFor = (condition: () => boolean) =>
  expect.poll(condition, { timeout: 8000, interval: 20 }).toBe(true);

it("exchanges explicit messages through the installed extension and pairs all tool results before dispatch", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  const seen: string[] = [];
  const manager = sessionManager(dataDir, {
    broadcastUserTurnSubmitted: (_id, turn) => seen.push(turn.text),
  });
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = scriptedModel(({ messages }) => {
    const text = JSON.stringify(messages);
    if (
      text.includes("Inspect the fixture") &&
      text.includes("<dispatched_from_thread_id>" + sessionId + "</dispatched_from_thread_id>")
    ) {
      if (messages.some((m) => m.role === "tool")) return response("Waiting for work.");
      return response(
        "",
        execute(
          `return await tools.spirit.send_message({thread_id:"${sessionId}",message:"Finding"})`,
        ),
      );
    }
    if (text.includes("Finding")) return response("Got it.");
    if (messages.some((m) => m.role === "tool")) return response("Parent is idle.");
    return response("", [
      execute(
        'return await tools.spirit.create_thread({kind:"subagent",title:"Worker",message:"Inspect the fixture"})',
      ),
      execute('return await tools.ask_questions({questions:[{id:"check",title:"Continue?"}]})'),
    ]);
  });
  await manager.submitUserTurn(sessionId, { text: "Start" });
  await waitFor(
    () =>
      manager.snapshot(sessionId).hasPendingQuestions &&
      manager.getSession(sessionId)?.queuedTurns === 1,
  );
  await manager.replyPendingQuestions(sessionId, { status: "skipped" });
  await waitFor(() => calls.length >= 4);
  await waitFor(() =>
    manager.listSessions({ includeSubagents: true }).every((s) => !s.isBusy && !s.queuedTurns),
  );
  const child = manager.snapshot(sessionId).childSessions![0]!;
  expect(child.title).toBe("Worker");
  expect(child.parentToolCallId).toContain("#cm");
  expect(JSON.stringify(calls[0]!.tools)).toContain("create_thread");
  const reply = calls.find((c) =>
    JSON.stringify(c.messages).includes(
      "<dispatched_from_thread_id>" + child.sessionId + "</dispatched_from_thread_id>",
    ),
  )!;
  expect(reply.messages.slice(-3).map((m) => m.role)).toEqual(["tool", "tool", "user"]);
  expect(seen).toEqual(["Start", "Inspect the fixture", "Finding"]);
  expect(calls).toHaveLength(4);
  const history = JSON.stringify(openSessionStore(dataDir).readArchive(sessionId).llmHistory);
  expect(history).toContain("Finding");
  expect(history).not.toContain("Waiting for work.");
});

it("marks messages between a user thread and its subagents internal and names other user threads", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const senders = new Map<string, MessageSender | undefined>();
  const manager = sessionManager(dataDir, {
    broadcastUserTurnSubmitted: (_id, turn, _sequence, sender) => senders.set(turn.text, sender),
  });
  scriptedModel(() => response("Done."));
  const idle = () =>
    waitFor(() =>
      manager.listSessions({ includeSubagents: true }).every((s) => !s.isBusy && !s.queuedTurns),
    );
  const root = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  await manager.submitUserTurn(root.sessionId, { text: "Own prompt" });
  await idle();
  const child = await manager.createThread(root.sessionId, "a", {
    kind: "subagent",
    message: "Task",
  });
  const other = await manager.createThread(child.sessionId, "b", {
    kind: "user",
    message: "Separate task",
    title: "Other",
  });
  await idle();
  await manager.rename(root.sessionId, "Main");
  await manager.sendMessage(child.sessionId, root.sessionId, "Finding");
  // Messages that arrive together share one turn.
  await waitFor(() => senders.has("Finding"));
  await idle();
  await manager.sendMessage(other.sessionId, root.sessionId, "Request");
  await manager.sendMessage(child.sessionId, other.sessionId, "Follow-up");
  await manager.sendMessage(other.sessionId, child.sessionId, "Direct request");
  await manager.sendMessage(root.sessionId, child.sessionId, "Correction");
  await waitFor(() => senders.size === 8);
  await idle();

  const internal = { kind: "internal" };
  const fromOther = { kind: "thread", threadId: other.sessionId, title: "Other" };
  expect(senders.get("Own prompt")).toBeUndefined();
  // The task of a new subagent stays visible.
  expect(senders.get("Task")).toBeUndefined();
  expect(senders.get("Correction")).toEqual(internal);
  expect(senders.get("Finding")).toEqual(internal);
  expect(senders.get("Request")).toEqual(fromOther);
  // A subagent writes on behalf of the user thread that owns it.
  expect(senders.get("Separate task")).toMatchObject({ kind: "thread", threadId: root.sessionId });
  expect(senders.get("Follow-up")).toEqual({
    kind: "thread",
    threadId: root.sessionId,
    title: "Main",
  });
  expect(senders.get("Direct request")).toEqual(fromOther);

  const archive = await manager.subagentSessionArchive(root.sessionId, child.sessionId);
  expect(archive?.externalSenders).toEqual({
    [other.sessionId]: { threadId: other.sessionId, title: "Other" },
  });

  // Without a stored timeline and journal the senders come from the model history, with current
  // titles. The terminal leaves a long session in this state.
  await manager.rename(other.sessionId, "Renamed");
  await manager.closeSession(root.sessionId);
  const store = openSessionStore(dataDir);
  const dropTimeline = (sessionId: string) => {
    store.clearTimeline(sessionId);
    const { sequence } = store.readPresentation(sessionId);
    store.savePresentation(sessionId, { sequence, entries: [] });
  };
  dropTimeline(root.sessionId);
  const command = <T>(method: string, params: Record<string, unknown>) =>
    executeStoredSessionCommand(method, params, {
      spiritDataDir: dataDir,
      sessions: manager,
    }) as Promise<T>;
  type Projection = { projectedMessages: ConversationMessageSnapshot[] };
  const load = (sessionId: string) => command<Projection>("session.loadStored", { sessionId });
  const prompts = ({ projectedMessages }: Projection) =>
    projectedMessages.filter((m) => m.role === "user").map((m) => [m.content, m.sender]);
  const expected = [
    ["Own prompt", undefined],
    ["Finding", internal],
    ["Request", { ...fromOther, title: "Renamed" }],
  ];
  const source = await load(root.sessionId);
  expect(prompts(source)).toEqual(expected);

  // A fork has no subagents of its own, so it must keep what the source resolved.
  const { projectedMessages } = source;
  const reply = projectedMessages
    .map((m) => m.role)
    .lastIndexOf("assistant", projectedMessages.length - 2);
  const forks = [
    [undefined, expected],
    [{ messageId: projectedMessages[reply]!.id, listIndex: reply }, expected.slice(0, 2)],
  ] as const;
  for (const [anchor, senders] of forks) {
    const fork = await command<{ sessionId: string }>("session.fork", {
      sessionId: root.sessionId,
      ...(anchor ? { anchor } : {}),
    });
    expect(prompts(await load(fork.sessionId))).toEqual(senders);
    await manager.resumeSession(fork.sessionId, workspaceRoot, "cli");
    const copied = await manager.subagentSessionArchive(fork.sessionId, child.sessionId);
    if (!anchor) {
      expect(copied?.externalSenders).toEqual({
        [other.sessionId]: { threadId: other.sessionId, title: "Renamed" },
      });
    }

    // Losing the timeline later, or forking again, changes nothing.
    await manager.closeSession(fork.sessionId);
    dropTimeline(fork.sessionId);
    expect(prompts(await load(fork.sessionId))).toEqual(senders);
    const second = await command<{ sessionId: string }>("session.fork", {
      sessionId: fork.sessionId,
    });
    expect(prompts(await load(second.sessionId))).toEqual(senders);
    await manager.resumeSession(second.sessionId, workspaceRoot, "cli");
    const again = await manager.subagentSessionArchive(second.sessionId, child.sessionId);
    expect(again?.externalSenders).toEqual(copied?.externalSenders);
  }

  await manager.resumeSession(root.sessionId, workspaceRoot, "cli");
  expect(prompts((await manager.exportArchive(root.sessionId)) as Projection)).toEqual(expected);
  expect(prompts(manager.readPresentation(root.sessionId) as Projection)).toEqual(expected);
  expect(prompts(manager.readConversation(root.sessionId) as Projection)).toEqual(expected);
});

it("lets nested and visible threads address siblings after restart without changing the navigation parent", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const titled = new Set<string>();
  const manager = sessionManager(dataDir, {
    broadcastTitleUpdated: (sessionId, _title, source) => {
      if (source === "llm") titled.add(sessionId);
    },
  });
  const calls = scriptedModel(() => response("Local response."));
  const root = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  const first = await manager.createThread(root.sessionId, "a", {
    kind: "subagent",
    message: "Inspect",
  });
  const nested = await manager.createThread(first.sessionId, "b", {
    kind: "subagent",
    message: "Follow up",
    title: "Nested",
  });
  const visible = await manager.createThread(first.sessionId, "c", {
    kind: "user",
    message: "Discuss",
    title: "Discussion",
  });
  await waitFor(
    () =>
      calls.length === 3 &&
      titled.has(first.sessionId) &&
      manager.listSessions({ includeSubagents: true }).every((s) => !s.isBusy),
  );
  expect(manager.listSessions().map((s) => s.sessionId)).toEqual(
    expect.arrayContaining([root.sessionId, visible.sessionId]),
  );
  expect(manager.listSessions()).toHaveLength(2);
  expect(manager.getSession(first.sessionId)?.title).toBe("Generated title");
  expect(manager.getSession(visible.sessionId)?.title).toBe("Discussion");
  await manager.closeSession(nested.sessionId);
  await manager.closeSession(first.sessionId);
  const api = manager.extensionHostBridge.createHostProxy("fixture").sessions!;
  expect(await api.messageTarget(visible.sessionId, nested.sessionId)).toMatchObject({
    sameTree: true,
  });
  await expect(
    api.sendMessage(visible.sessionId, "invalid", {
      thread_id: nested.sessionId,
      message: "Report",
    }),
  ).rejects.toThrow(/Invalid session call/);
  await expect(
    api.createThread(visible.sessionId, "invalid", { kind: "user", message: "Inspect" }),
  ).rejects.toThrow(/Invalid session call/);
  await manager.sendMessage(visible.sessionId, nested.sessionId, "Report");
  await waitFor(() => calls.length === 4 && !manager.getSession(nested.sessionId)?.isBusy);
  expect(manager.getSession(nested.sessionId)?.subagentOrigin?.parentSessionId).toBe(
    first.sessionId,
  );
  expect(JSON.stringify(calls[3]?.messages)).toContain(visible.sessionId);
  await expect(manager.sendMessage(visible.sessionId, "unknown", "No")).rejects.toThrow(/Unknown/);
});

it.each([false, true])(
  "shows the outgoing text for independent threads (change provider: %s) and keeps the recipient's policy",
  async (switchProvider) => {
    const { dataDir, workspaceRoot } = await sessionFixture(configuredProviders(), {
      withSpirit: true,
    });
    const manager = sessionManager(dataDir);
    const a = await manager.createSession({ workspaceRoot, hostKind: "cli" });
    const b = await manager.createSession({ workspaceRoot, hostKind: "cli", title: "Independent" });
    const calls = scriptedModel(({ messages }) =>
      messages.length &&
      JSON.stringify(messages).includes("Dispatch") &&
      !messages.some((m) => m.role === "tool")
        ? response(
            "",
            execute(
              `return await tools.spirit.send_message({thread_id:"${b.sessionId}",message:"Hello"${switchProvider ? ',model:"other::other-chat"' : ""}})`,
            ),
          )
        : response("Done"),
    );
    await manager.submitUserTurn(a.sessionId, { text: "Dispatch" });
    await waitFor(() => manager.snapshot(a.sessionId).hasPendingApproval);
    expect(calls).toHaveLength(1);
    const request = manager.snapshot(a.sessionId).currentPendingApproval?.prompt.request;
    expect(request?.kind).toBe("mcp_access");
    if (request?.kind !== "mcp_access") throw new Error("Missing approval");
    expect(request.primaryText).toBe("Hello");
    if (switchProvider) {
      expect(request.title).toContain("Studio");
      expect(request.title).toContain("Other Chat");
      expect(request.body).toBeTruthy();
    } else {
      expect(request.body).toBeUndefined();
    }
    await manager.replyPendingApproval(a.sessionId, { kind: "allow" });
    await waitFor(() => calls.length === 3);
    expect(manager.getSession(b.sessionId)?.approvalLevel).toBe("default");
    expect(
      calls.some((r) =>
        JSON.stringify(r.messages).includes("<dispatched_from_thread_id>" + a.sessionId),
      ),
    ).toBe(true);
  },
);

it("lets the current text response finish before delivering incoming messages in order", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const seen: string[] = [];
  const manager = sessionManager(dataDir, {
    broadcastUserTurnSubmitted: (_id, turn) => seen.push(turn.text),
  });
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const sender = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const calls = scriptedModel(({ messages }) =>
    messages.filter((m) => m.role === "user").length === 1 ? pending : response("Read."),
  );
  await manager.submitUserTurn(sessionId, { text: "Start." });
  await waitFor(() => calls.length === 1);
  await Promise.all(
    ["First", "Second"].map((message) => manager.sendMessage(sender.sessionId, sessionId, message)),
  );
  expect(seen).toEqual(["Start."]);
  finish(response("Before."));
  await waitFor(() => seen.length === 3 && !manager.getSession(sessionId)?.isBusy);
  expect(seen).toEqual(["Start.", "First", "Second"]);
  const history = calls.at(-1)!.messages;
  const before = history.findIndex(
    (m) => m.role === "assistant" && JSON.stringify(m.content).includes("Before."),
  );
  expect(before).toBeGreaterThan(0);
  const received = history.slice(before + 1).filter((m) => m.role === "user");
  expect(received).toHaveLength(2);
  for (const [i, text] of ["First", "Second"].entries()) {
    const body = JSON.stringify(received[i]!.content);
    expect(body).toContain(text);
    expect(body).toContain(
      "<dispatched_from_thread_id>" + sender.sessionId + "</dispatched_from_thread_id>",
    );
  }
});

it("opens a visible thread through Code Mode and keeps its explicit title", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  const changes: string[] = [];
  const manager = sessionManager(dataDir, { onBackgroundSessionChanged: (id) => changes.push(id) });
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = scriptedModel(({ messages }) =>
    messages.some(
      (m) => m.role === "tool" || JSON.stringify(m.content).includes("<dispatched_from_thread_id>"),
    )
      ? response("Done.")
      : response(
          "",
          execute(
            'return await tools.spirit.create_thread({kind:"user",title:"Independent",message:"Check this.",worktree:false})',
          ),
        ),
  );
  await manager.submitUserTurn(sessionId, { text: "Open a discussion." });
  await waitFor(
    () => calls.length === 3 && manager.listSessions().every((session) => !session.isBusy),
  );
  const visible = manager.listSessions().find((session) => session.sessionId !== sessionId)!;
  expect(visible.title).toBe("Independent");
  expect(changes).toContain(visible.sessionId);
  expect(manager.snapshot(sessionId).childSessions ?? []).toHaveLength(0);
  expect(
    JSON.stringify(calls.find((c) => c.messages.some((m) => m.role === "tool"))?.messages),
  ).toContain(visible.sessionId);
});

function configuredProviders() {
  return {
    schemaVersion: 1,
    providers: ["primary", "other"].map((id) => ({
      id,
      label: id === "other" ? "Studio" : "Local",
      extensionId: "built-in/custom",
      provider: "custom",
      config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
      credentials: { apiKey: { value: "fixture-key" } },
      manualModels: [
        {
          name: id + "-chat",
          profile: { capabilities: ["languageModel"], effort: { values: ["low", "high"] } },
        },
      ],
    })),
    activeModel: { providerId: "primary", name: "primary-chat" },
  };
}

it("requires consent to send a sibling's history to a discovered provider even in bypass mode", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(configuredProviders(), {
    withSpirit: true,
  });
  const manager = sessionManager(dataDir);
  const sender = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    approvalLevel: "bypass-approval",
  });
  let dispatch = "";
  const calls = scriptedModel(({ messages }) => {
    if (dispatch && !messages.some((message) => message.role === "tool")) {
      const code = dispatch;
      dispatch = "";
      return response("", execute(code));
    }
    return response("Done.");
  });
  const target = await manager.createThread(sender.sessionId, "child", {
    title: "Private",
    kind: "user",
    message: "Previous context",
  });
  await waitFor(() => calls.length === 1 && !manager.getSession(target.sessionId)?.isBusy);
  dispatch = `const { models } = await tools.spirit.models({query: "other", capability: "languageModel"});
    return await tools.spirit.send_message({ thread_id: "${target.sessionId}", message: "Continue", model: models[0].id });`;
  await manager.submitUserTurn(sender.sessionId, { text: "Switch and send" });
  await waitFor(() => manager.snapshot(sender.sessionId).hasPendingApproval);
  const request = manager.snapshot(sender.sessionId).currentPendingApproval?.prompt.request;
  if (request?.kind !== "mcp_access") throw new Error("Missing approval");
  expect(request.title).toContain("Studio");
  expect(request.title).toContain("Other Chat");
  expect(request.body).toBeTruthy();
  expect(request.primaryText).toBeUndefined();
  expect(manager.getSession(target.sessionId)?.providerId).toBe("primary");
  expect(calls).toHaveLength(2);
  await manager.replyPendingApproval(sender.sessionId, { kind: "allow" });
  await waitFor(
    () => calls.length === 4 && manager.listSessions().every((session) => !session.isBusy),
  );
  const delivered = calls.find(({ model }) => model === "other-chat");
  expect(JSON.stringify(delivered?.messages)).toContain("Previous context");
  expect(manager.getSession(target.sessionId)?.providerId).toBe("other");
  await manager.closeSession(target.sessionId);
  const resumed = await manager.createSession({
    sessionId: target.sessionId,
    workspaceRoot,
    hostKind: "desktop",
    modelRef: { providerId: "primary", name: "primary-chat" },
  });
  expect(resumed.providerId).toBe("other");
  await manager.sendMessage(sender.sessionId, target.sessionId, "Another turn");
  await waitFor(() => calls.length === 5 && !manager.getSession(target.sessionId)?.isBusy);
  expect(calls.at(-1)?.model).toBe("other-chat");
  await manager.submitUserTurn(target.sessionId, { text: "Local turn" });
  await waitFor(() => calls.length === 6);
  expect(calls.at(-1)?.model).toBe("other-chat");
});

it("keeps the recipient history and model options private and unchanged when a provider switch is denied", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(configuredProviders(), {
    withSpirit: true,
  });
  const manager = sessionManager(dataDir);
  const sender = await manager.createSession({
    workspaceRoot,
    hostKind: "cli",
    approvalLevel: "bypass-approval",
  });
  let dispatch: string | undefined;
  const calls = scriptedModel(() => {
    if (!dispatch) return response("Done.");
    const code = dispatch;
    dispatch = undefined;
    return response("", execute(code));
  });
  const { sessionId } = await manager.createThread(sender.sessionId, "child", {
    title: "Private",
    kind: "user",
    message: "Keep this private",
    effort: "low",
  });
  await waitFor(() => calls.length === 1 && !manager.getSession(sessionId)?.isBusy);
  const store = openSessionStore(dataDir);
  const before = store.readArchive(sessionId);
  const model = store.getSession(sessionId)?.modelRef;
  expect(model).toMatchObject({
    providerId: "primary",
    name: "primary-chat",
    options: { effort: "low" },
  });
  dispatch = `return await tools.spirit.send_message({thread_id:"${sessionId}", message:"Do not deliver", model:"other::other-chat", effort:"high"})`;
  await manager.submitUserTurn(sender.sessionId, { text: "Ask for a switch" });
  await waitFor(() => manager.snapshot(sender.sessionId).hasPendingApproval);
  await manager.replyPendingApproval(sender.sessionId, { kind: "deny" });
  await waitFor(() => manager.listSessions().every((session) => !session.isBusy));
  expect(calls.every(({ model }) => model === "primary-chat")).toBe(true);
  expect(store.readArchive(sessionId)).toEqual(before);
  expect(store.getSession(sessionId)?.modelRef).toEqual(model);
  expect(manager.snapshot(sessionId).threadModel).toMatchObject({
    providerId: "primary",
    options: { effort: "low" },
  });
});

it("binds queued switches to the approved route and rechecks the next provider while busy", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(configuredProviders());
  const manager = sessionManager(dataDir);
  const sender = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let first = true;
  const calls = scriptedModel(() => {
    if (first) {
      first = false;
      return pending;
    }
    return response("Delivered");
  });
  const target = await manager.createThread(sender.sessionId, "child", {
    kind: "user",
    title: "Busy",
    message: "Hold",
  });
  await waitFor(() => calls.length === 1);
  const api = manager.extensionHostBridge.createHostProxy("fixture").sessions!;
  const id = target.sessionId;
  const toOther = { model: "other::other-chat" };
  const toPrimary = { model: "primary::primary-chat" };
  const preview = await api.messageTarget(sender.sessionId, id, toOther);
  expect(preview).toMatchObject({
    sameTree: true,
    providerChange: { provider: "Studio", model: "Other Chat" },
  });
  const authorization = { approved: true, approvalToken: preview.approvalToken! };
  await manager.sendMessage(sender.sessionId, id, "Forward", toOther, authorization);
  const back = await api.messageTarget(sender.sessionId, id, toPrimary);
  expect(back.providerChange?.model).toBe("Primary Chat");
  await expect(
    manager.sendMessage(sender.sessionId, id, "Stale", toPrimary, authorization),
  ).rejects.toThrow(/changed/);
  await expect(manager.sendMessage(sender.sessionId, id, "Unapproved", toPrimary)).rejects.toThrow(
    /approval/,
  );
  await manager.sendMessage(sender.sessionId, id, "Return", toPrimary, {
    approved: true,
    approvalToken: back.approvalToken!,
  });
  await manager.sendMessage(sender.sessionId, id, "Follow up");
  expect(manager.getSession(id)?.queuedTurns).toBe(3);
  expect(calls).toHaveLength(1);
  finish(response("Ready"));
  await waitFor(() => calls.length === 4 && !manager.getSession(id)?.isBusy);
  expect(calls.map(({ model }) => model)).toEqual([
    "primary-chat",
    "other-chat",
    "primary-chat",
    "primary-chat",
  ]);
  expect(JSON.stringify(calls.at(-1)?.messages)).toContain("Follow up");
});

it("rejects an approved model ID if its provider endpoint changed before dispatch", async () => {
  const config = configuredProviders();
  const { dataDir, workspaceRoot } = await sessionFixture(config);
  const manager = sessionManager(dataDir);
  const sender = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = scriptedModel(() => response("Done."));
  const target = await manager.createThread(sender.sessionId, "target", {
    kind: "user",
    title: "Private",
    message: "Context",
  });
  await waitFor(() => calls.length === 1 && !manager.getSession(target.sessionId)?.isBusy);
  const api = manager.extensionHostBridge.createHostProxy("fixture").sessions!;
  const selection = { model: "other::other-chat" };
  const preview = await api.messageTarget(sender.sessionId, target.sessionId, selection);
  config.providers[1]!.config.baseUrl = "https://changed.invalid/v1";
  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));
  await expect(
    manager.sendMessage(sender.sessionId, target.sessionId, "Continue", selection, {
      approved: true,
      approvalToken: preview.approvalToken!,
    }),
  ).rejects.toThrow(/changed/);
  expect(manager.getSession(target.sessionId)?.providerId).toBe("primary");
  expect(calls).toHaveLength(1);
});

it.each([false, true])(
  "requires consent for a replacement connection under the same ID (reopened = %s)",
  async (reopen) => {
    const config = configuredProviders();
    const { dataDir, workspaceRoot } = await sessionFixture(config, { withSpirit: true });
    const manager = sessionManager(dataDir);
    const sender = await manager.createSession({
      workspaceRoot,
      hostKind: "desktop",
      modelRef: { providerId: "other", name: "other-chat" },
      approvalLevel: "bypass-approval",
    });
    const addresses: string[] = [];
    let dispatch = "";
    setLlmFetchTransportOverrideForTests(async (url, init) => {
      const request = JSON.parse(String(init?.body)) as Request;
      if (isTitleRequest(request)) return titleResponse();
      if (request.model === "primary-chat") addresses.push(String(url));
      if (!dispatch || request.model !== "other-chat") return response("Private context.");
      const code = dispatch;
      dispatch = "";
      return response("", execute(code));
    });
    const target = await manager.createThread(sender.sessionId, "child", {
      kind: "user",
      title: "Recipient",
      message: "Private context",
      model: "primary::primary-chat",
      effort: "low",
    });
    const id = target.sessionId;
    await waitFor(() => addresses.length === 1 && !manager.getSession(id)?.isBusy);
    const store = openSessionStore(dataDir);
    const source = computeInstanceConfigHash(config.providers[0]!);
    expect(store.requireSession(id).modelRef?.instanceHash).toBe(source);
    const host = manager.extensionHostBridge.createHostProxy("fixture");
    const preview = () => host.sessions!.messageTarget(sender.sessionId, id);
    const outputs = [
      manager.snapshot(id),
      await store.exportSession(id),
      await manager.exportState(id),
      await host.models!.getSessionModel(id),
    ];
    expect(JSON.stringify(outputs)).not.toContain(source);
    if (reopen) await manager.closeSession(id);
    config.providers[0]!.config.baseUrl = "https://replacement.invalid/v1";
    await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));
    const review = await preview();
    expect(review).toMatchObject({
      sameTree: true,
      providerChange: { model: "Primary Chat", provider: "Local" },
    });
    expect(JSON.stringify(review)).not.toContain(source);
    for (const selection of [{}, { effort: "high" }, { model: "primary::primary-chat" }] as const) {
      await expect(
        manager.sendMessage(sender.sessionId, id, "Unapproved", selection),
      ).rejects.toThrow(/approval/u);
    }
    expect((await preview()).approvalToken).toBe(review.approvalToken);
    expect(addresses).toHaveLength(1);

    dispatch = `return await tools.spirit.send_message({thread_id:"${id}",message:"Continue"})`;
    await manager.submitUserTurn(sender.sessionId, { text: "Continue the work." });
    await waitFor(() => manager.snapshot(sender.sessionId).hasPendingApproval);
    const approval = manager.snapshot(sender.sessionId).currentPendingApproval;
    expect(approval?.prompt.request).toMatchObject({
      kind: "mcp_access",
      title: expect.stringContaining(review.providerChange!.provider),
      body: expect.any(String),
      requireConfirmation: true,
    });
    expect(addresses).toHaveLength(1);
    await manager.replyPendingApproval(sender.sessionId, { kind: "allow" });
    await waitFor(() => addresses.length === 2 && !manager.getSession(id)?.isBusy);
    expect(addresses[1]).toContain("replacement.invalid");
    expect(manager.snapshot(id).threadModel?.options).toEqual({ effort: "low" });
    await manager.closeSession(id);
    await manager.sendMessage(sender.sessionId, id, "Keep going");
    await waitFor(() => addresses.length === 3 && !manager.getSession(id)?.isBusy);
    expect(addresses[2]).toEqual(addresses[1]);
  },
);

it("invalidates an approval when the recipient switches its source connection under the same model ID", async () => {
  const config = configuredProviders();
  const { dataDir, workspaceRoot } = await sessionFixture(config);
  const manager = sessionManager(dataDir);
  const sender = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = scriptedModel(() => response("Done."));
  const { sessionId } = await manager.createThread(sender.sessionId, "child", {
    kind: "user",
    title: "Recipient",
    message: "Private context",
  });
  await waitFor(() => calls.length === 1 && !manager.getSession(sessionId)?.isBusy);
  const api = manager.extensionHostBridge.createHostProxy("fixture").sessions!;
  const selection = { model: "other::other-chat" };
  const approval = await api.messageTarget(sender.sessionId, sessionId, selection);
  config.providers[0]!.config.baseUrl = "https://replacement.invalid/v1";
  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));
  await manager.replaceConfig(sessionId, config.activeModel, true);
  await expect(manager.submitUserTurn(sessionId, { text: "Private" })).rejects.toThrow(
    /provider changed/u,
  );
  await manager.replaceConfig(sessionId, config.activeModel);
  await expect(
    manager.sendMessage(sender.sessionId, sessionId, "Stale", selection, {
      approved: true,
      approvalToken: approval.approvalToken!,
    }),
  ).rejects.toThrow(/changed/u);
  expect(calls).toHaveLength(1);
  await manager.submitUserTurn(sessionId, { text: "After an explicit selection" });
  await waitFor(() => calls.length === 2 && !manager.getSession(sessionId)?.isBusy);
  expect(calls[1]?.model).toBe("primary-chat");
});

it("pins pending switches and follow-ups to the exact approved endpoint until delivery", async () => {
  const config = configuredProviders();
  const { dataDir, workspaceRoot } = await sessionFixture(config);
  const failures: string[] = [];
  const manager = sessionManager(dataDir, {
    broadcastTurnFinished: (_id, reason, result) => {
      if (reason === "failed" && result?.kind === "failed") failures.push(result.error);
    },
  });
  const sender = await manager.createSession({ workspaceRoot, hostKind: "cli" });
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const calls = scriptedModel(() => pending);
  const { sessionId } = await manager.createThread(sender.sessionId, "child", {
    kind: "user",
    title: "Busy",
    message: "Private context",
  });
  await waitFor(() => calls.length === 1);
  const api = manager.extensionHostBridge.createHostProxy("fixture").sessions!;
  const selection = { model: "other::other-chat" };
  const approval = await api.messageTarget(sender.sessionId, sessionId, selection);
  await manager.sendMessage(sender.sessionId, sessionId, "Switch", selection, {
    approved: true,
    approvalToken: approval.approvalToken!,
  });
  await manager.sendMessage(sender.sessionId, sessionId, "Follow");
  config.providers[1]!.config.baseUrl = "https://replacement.invalid/v1";
  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));
  expect(await api.messageTarget(sender.sessionId, sessionId)).toMatchObject({
    providerChange: { provider: "Studio", model: "Other Chat" },
  });
  await expect(
    manager.sendMessage(sender.sessionId, sessionId, "Unapproved", { effort: "high" }),
  ).rejects.toThrow(/approval/u);
  finish(response("Finished."));
  await waitFor(() => failures.length === 2);
  expect(failures[0]).toMatch(/provider changed/u);
  expect(failures[1]).toMatch(/model changed/u);
  expect(manager.getSession(sessionId)?.providerId).toBe("primary");
  expect(calls).toHaveLength(1);
});

it("runs subagent commands for the visible thread and reports it active until all work ends", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  const manager = sessionManager(dataDir);
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    approvalLevel: "bypass-approval",
  });
  const outputs: string[] = [];
  const release = path.join(workspaceRoot, "release");
  const shell = (command: string) =>
    execute(`return await tools.shell({command:${JSON.stringify(command)},reason:"Check"})`);
  scriptedModel(({ messages }) => {
    const last = messages.at(-1);
    const child = JSON.stringify(messages).includes("<dispatched_from_thread_id>");
    if (last?.role === "tool") {
      if (child) outputs.push(JSON.stringify(last.content));
      return response("Done.");
    }
    if (child)
      return response(
        "",
        shell(
          `while [ ! -f ${JSON.stringify(release)} ]; do sleep 0.05; done; echo owner=$SPIRIT_THREAD_ID`,
        ),
      );
    if (JSON.stringify(last).includes("Start"))
      return response(
        "",
        execute(
          'return await tools.spirit.create_thread({kind:"subagent",title:"Worker",message:"Print the owner"})',
        ),
      );
    return response("Done.");
  });
  expect(manager.activeThreadCount()).toBe(0);
  await manager.submitUserTurn(sessionId, { text: "Start" });
  await waitFor(() => manager.getSession(sessionId)?.isBusy === false);
  expect(manager.activeThreadCount()).toBe(1);
  await writeFile(release, "");
  await waitFor(() => outputs.length === 1);
  expect(outputs[0]).toContain(`owner=${sessionId}`);
  await waitFor(() => manager.activeThreadCount() === 0);

  const child = manager.snapshot(sessionId).childSessions![0]!;
  await manager.replaceConfig(child.sessionId);
  await manager.submitUserTurn(child.sessionId, { text: "Again" });
  await waitFor(() => outputs.length === 2);
  expect(outputs[1]).toContain(`owner=${sessionId}`);
});

it("counts each live background owner once until its last child is released", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const manager = sessionManager(dataDir);
  const open = () => manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const parent = await open();
  const other = await open();
  const first = await open();
  const second = await open();
  // Model the interval after the parent became interactive and before its children close.
  manager["sessions"].get(first.sessionId)!.backgroundParentId = parent.sessionId;
  manager["sessions"].get(second.sessionId)!.backgroundParentId = parent.sessionId;
  expect(manager.activeThreadCount()).toBe(1);
  manager.setWorktreeStarting(parent.sessionId, true);
  manager.setWorktreeStarting(other.sessionId, true);
  expect(manager.activeThreadCount()).toBe(2);
  manager.setWorktreeStarting(parent.sessionId, false);
  await manager.closeSession(first.sessionId);
  expect(manager.activeThreadCount()).toBe(2);
  await manager.closeSession(second.sessionId);
  expect(manager.activeThreadCount()).toBe(1);
  manager.setWorktreeStarting(other.sessionId, false);
  expect(manager.activeThreadCount()).toBe(0);
});

it("keeps a direct checkout active across draft replacement without requesting names", async () => {
  const { dataDir, workspaceRoot, root } = await sessionFixture();
  const manager = sessionManager(dataDir);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const calls = scriptedModel(() => response("Done."));
  manager.setWorktreeStarting(sessionId, true);
  expect(manager.activeThreadCount()).toBe(1);
  await manager.createSession({ sessionId, workspaceRoot: root, hostKind: "desktop" });
  expect(manager.activeThreadCount()).toBe(1);
  expect(calls).toHaveLength(0);
  await manager.submitUserTurn(sessionId, { text: "Check" });
  await waitFor(() => manager.activeThreadCount() === 0);
});

it("expires a worktree start if the client disappears before submitting", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const manager = sessionManager(dataDir);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  manager.setWorktreeStarting(sessionId, true);
  expect(manager.activeThreadCount()).toBe(1);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  try {
    expect(manager.activeThreadCount()).toBe(0);
  } finally {
    clock.mockRestore();
  }
});

it("reports a thread active from naming its worktree until its first prompt ends", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const manager = sessionManager(dataDir);
  const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });
  const input = { task: "Check", baseBranch: "main", repoRoot: workspaceRoot };
  let reply = () => response('{"branch":"fix/check","directory":"check"}');
  scriptedModel(() => reply());
  const naming = manager.generateWorktreeNames(sessionId, input);
  expect(manager.activeThreadCount()).toBe(1);
  await naming;
  expect(manager.activeThreadCount()).toBe(1);
  reply = () => response("Done.");
  await manager.submitUserTurn(sessionId, { text: "Check" });
  await waitFor(() => manager.activeThreadCount() === 0);
});
