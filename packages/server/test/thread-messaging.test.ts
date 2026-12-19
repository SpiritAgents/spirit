import { it, expect } from "vitest";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { sessionFixture, sessionManager } from "./session-fixture.js";
import { jsonSchemaResponse, response } from "./model-responses.js";

interface Request {
  messages: { role: string; content: unknown }[];
  tools: unknown[];
  stream?: boolean;
}
function scriptedModel(reply: (request: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const req = JSON.parse(String(init?.body)) as Request;
    if (!req.stream) return jsonSchemaResponse({ title: "Generated title" });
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
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { fullCatalog: true });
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

it("lets nested and visible threads address siblings after restart without changing the navigation parent", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  const manager = sessionManager(dataDir);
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
    api.sendMessage(visible.sessionId, "invalid", nested.sessionId, "Report"),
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

it("asks for cross-tree approval before delivering and keeps the recipient's policy", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { fullCatalog: true });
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
            `return await tools.spirit.send_message({thread_id:"${b.sessionId}",message:"Hello"})`,
          ),
        )
      : response("Done"),
  );
  await manager.submitUserTurn(a.sessionId, { text: "Dispatch" });
  await waitFor(() => manager.snapshot(a.sessionId).hasPendingApproval);
  expect(calls).toHaveLength(1);
  await manager.replyPendingApproval(a.sessionId, { kind: "allow" });
  await waitFor(() => calls.length === 3);
  expect(manager.getSession(b.sessionId)?.approvalLevel).toBe("default");
  expect(
    calls.some((r) =>
      JSON.stringify(r.messages).includes("<dispatched_from_thread_id>" + a.sessionId),
    ),
  ).toBe(true);
});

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
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { fullCatalog: true });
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
