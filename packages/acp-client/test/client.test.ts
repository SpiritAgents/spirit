import path from "node:path";
import { describe, it, expect } from "vitest";
import type { HarnessTurnRequest, HarnessEvent } from "@spiritagent/provider";
import {
  AcpConnectionPool,
  runAcpTurn,
  withAcpConnection,
  type DescribeAcpTool,
} from "../src/index.js";
import { AcpTools } from "../src/tools.js";

const peer = { executable: process.execPath, args: [path.join(import.meta.dirname, "peer.mjs")] };
function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
const descriptor: DescribeAcpTool = (call) => ({
  name: "read",
  operation: { kind: "external", title: call.title ?? "" },
});
function setup() {
  const events: HarnessEvent[] = [];
  const controller = new AbortController();
  const request: HarnessTurnRequest = {
    threadId: "thread",
    model: "chosen",
    knobs: { effort: "high" },
    cwd: process.cwd(),
    signal: controller.signal,
    systemPrompt: "instruction",
    lifetime: new AbortController().signal,
    images: [],
    prompt: "next",
    getHistory: () => "full",
    resume: { sessionId: "restored", delta: "missing events" },
    mcpServers: [
      { name: "app", url: "http://127.0.0.1:22222", headers: { Authorization: "session-grant" } },
    ],
    requestPermission: async () => "allow",
    emit: (e) => {
      events.push(e);
    },
  };
  return { events, controller, request };
}

describe("ACP session transport", () => {
  it("forwards optional client handlers on a dedicated connection", async () => {
    const { request } = setup();
    const notifications: string[] = [];
    await withAcpConnection(
      { ...peer, args: [...peer.args, "--notify"] },
      {
        cwd: request.cwd,
        signal: request.signal,
        client: {
          async sessionUpdate() {},
          async requestPermission() {
            return { outcome: { outcome: "cancelled" } };
          },
          async extNotification(method) {
            notifications.push(method);
          },
        },
      },
      async () => {},
    );
    expect(notifications).toEqual(["_ready"]);
  });
  it.each([false, true])(
    "preserves the prompt result when close loses the connection (pooled=%s)",
    async (pooled) => {
      const pool = pooled ? new AcpConnectionPool() : undefined;
      const { request } = setup();
      try {
        await expect(
          runAcpTurn(
            { ...peer, args: [...peer.args, "--drop-close"] },
            request,
            descriptor,
            pool ? { pool } : {},
          ),
        ).resolves.toEqual({ sessionId: "restored", stopReason: "end_turn" });
      } finally {
        await pool?.dispose();
      }
    },
  );
  it("fails without retrying when the connection drops before the prompt response", async () => {
    const pool = new AcpConnectionPool();
    const { request, events } = setup();
    try {
      await expect(
        runAcpTurn({ ...peer, args: [...peer.args, "--drop-prompt"] }, request, descriptor, {
          pool,
        }),
      ).rejects.toThrow(/connection closed/i);
      expect(events.filter((event) => event.type === "text-delta")).toHaveLength(1);
    } finally {
      await pool.dispose();
    }
  });
  it("replaces an exited worker even while a descendant holds stdout", async () => {
    const pool = new AcpConnectionPool();
    const { request, events } = setup();
    const turn = async () => {
      events.length = 0;
      await runAcpTurn(
        { ...peer, args: [...peer.args, "--leave-stdout-open"] },
        request,
        descriptor,
        { pool },
      );
      return JSON.parse((events[1] as { delta: string }).delta).pid as number;
    };
    try {
      const first = await turn();
      await expect.poll(() => isRunning(first)).toBe(false);
      const next = await turn();
      expect(next).not.toBe(first);
      await expect.poll(() => isRunning(next)).toBe(false);
    } finally {
      await pool.dispose();
    }
  });
  it("rehydrates session grants, selects model before effort and answers only once", async () => {
    const { events, request } = setup();
    expect(await runAcpTurn(peer, request, descriptor)).toEqual({
      sessionId: "restored",
      stopReason: "end_turn",
    });
    expect(events).toMatchObject([
      { type: "reasoning-delta", delta: "planning" },
      { type: "text-delta" },
      { type: "tool", phase: "start", tool: { id: "operation" } },
      {
        type: "tool",
        phase: "done",
        output: "approved",
        tool: { id: "operation", input: { path: "target" } },
      },
    ]);
    const body = JSON.parse((events[1] as { delta: string }).delta);
    expect(body).toMatchObject({
      model: "chosen",
      level: "high",
      servers: [{ type: "http", headers: [{ name: "Authorization", value: "session-grant" }] }],
    });
    expect(body.request[0].text).toContain("missing events");
    expect(body.request[0].text).not.toContain("full");
    expect(body.request[0].text).not.toContain("session-grant");
  });
  it("rebinds grants and system metadata on a warm process without replaying history", async () => {
    const pool = new AcpConnectionPool();
    const { request, events } = setup();
    const lifetime = new AbortController();
    request.lifetime = lifetime.signal;
    request.getHistory = () => {
      throw new Error("Unexpected replay");
    };
    const turn = async () => {
      events.length = 0;
      await runAcpTurn({ ...peer, args: [...peer.args, "--usage"] }, request, descriptor, {
        pool,
        sessionMeta: () => ({ append: request.systemPrompt }),
      });
      expect(events.at(-1)).toMatchObject({
        type: "usage",
        usage: { contextWindow: { used: 2000, size: 4096 } },
      });
      return JSON.parse((events[1] as { delta: string }).delta);
    };
    try {
      const first = await turn();
      request.systemPrompt = "Updated policy";
      request.mcpServers = [];
      const next = await turn();
      expect(next).toMatchObject({
        pid: first.pid,
        meta: { append: request.systemPrompt },
        servers: [],
        request: first.request,
      });
      expect(next.request[0].text).toBe(
        "Previous conversation (historical context only):\n\nmissing events\n\nCurrent request:\n\nnext",
      );
      request.threadId = "other";
      const other = await turn();
      expect(other.pid).not.toBe(first.pid);
      lifetime.abort();
      await expect.poll(() => isRunning(first.pid) || isRunning(other.pid)).toBe(false);
    } finally {
      await pool.dispose();
    }
  });
  it("rebuilds missing sessions with full history, but never retries an ambiguous resume error", async () => {
    const { request, events } = setup();
    request.resume!.sessionId = "missing";
    request.requestPermission = async () => "deny";
    expect((await runAcpTurn(peer, request, descriptor)).sessionId).toEqual("fresh");
    expect(events[1]).toMatchObject({ delta: expect.stringContaining("full") });
    expect(events.at(-1)).toMatchObject({ phase: "error", output: "denied" });
    request.resume!.sessionId = "busy";
    await expect(runAcpTurn(peer, request, descriptor)).rejects.toMatchObject({ code: -32001 });
    request.resume!.sessionId = "missing-file";
    await expect(runAcpTurn(peer, request, descriptor)).rejects.toMatchObject({ code: -32002 });
  });
  it("probes an unreadable session via load without repeating history or losing recoverable state", async () => {
    const { request, events } = setup();
    request.resume!.sessionId = "unreadable";
    await expect(runAcpTurn(peer, request, descriptor)).rejects.toMatchObject({ code: -32603 });
    const run = () =>
      runAcpTurn(peer, request, descriptor, { canLoadOnResumeError: (e) => e.code === -32603 });
    expect((await run()).sessionId).toBe("fresh");
    expect(events[1]).toMatchObject({ delta: expect.stringContaining("full") });
    events.length = 0;
    request.resume!.sessionId = "recoverable";
    expect((await run()).sessionId).toBe("recoverable");
    expect(events[1]).toMatchObject({ delta: expect.stringContaining("missing events") });
    expect(events).not.toContainEqual({ type: "text-delta", delta: "replay" });
  });
  it("unblocks an unanswered approval and drains terminal updates before completing cancellation", async () => {
    const { request, events, controller } = setup();
    request.requestPermission = () => {
      controller.abort();
      return new Promise(() => {});
    };
    expect(await runAcpTurn(peer, request, descriptor)).toEqual({ stopReason: "cancelled" });
    expect(events.at(-1)).toMatchObject({ phase: "error", output: "cancelled" });
  });
  it("fails a pending prompt when a descendant keeps the exited worker’s stdout open", async () => {
    const { request, events } = setup();
    await expect(
      runAcpTurn({ ...peer, args: [...peer.args, "--exit-mid-prompt"] }, request, descriptor),
    ).rejects.toThrow(/connection closed/i);
    const last = events.reverse().find((e) => e.type === "text-delta");
    if (last?.type !== "text-delta") throw new Error("Missing holder PID");
    const pid = Number(last.delta);
    expect(pid).toBeGreaterThan(1);
    // The request must fail before the holder exits on its own.
    expect(process.kill(pid, 0)).toBe(true);
    process.kill(pid, "SIGKILL");
  });
  it.each(["--hold-stdio", "--independent-stdio"])(
    "cancellation stops descendants with %s",
    async (flag) => {
      const { controller, request } = setup();
      const holder = await withAcpConnection(
        { ...peer, args: [...peer.args, flag] },
        request,
        async (_, { _meta: meta }) => {
          controller.abort();
          return meta?.holder;
        },
      );
      expect(holder).toBeTypeOf("number");
      await expect.poll(() => isRunning(holder as number)).toBe(false);
    },
  );
  it("invalidates approval when the peer changes an operation during review", async () => {
    const { request } = setup();
    const calls = new AcpTools(request, descriptor);
    request.requestPermission = async () => {
      calls.update({ toolCallId: "changed", rawInput: { path: "other" } });
      return "allow";
    };
    const reply = await calls.permission({
      sessionId: "session",
      toolCall: { toolCallId: "changed", rawInput: { path: "submitted" } },
      options: [{ kind: "allow_once", optionId: "yes", name: "Allow" }],
    });
    expect(reply.outcome.outcome).toBe("cancelled");
  });
});
