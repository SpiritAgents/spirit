import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { afterEach, expect, it } from "vitest";

import { SpiritAcpAgent } from "../src/acp-agent.js";
import { AuthState } from "../src/auth/auth-state.js";
import { SessionManager } from "../src/session-manager.js";
import { createDaemonTestFixture, type DaemonTestFixture } from "./fixtures/daemon-fixture.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
});

async function fixture(options?: { configJson?: Record<string, unknown> | null }) {
  const f = await createDaemonTestFixture(options);
  cleanups.push(() => f.dispose());
  return f;
}

function connect(f: DaemonTestFixture, clientId?: string) {
  let agentInbox: ReadableStreamDefaultController<Uint8Array>;
  let clientInbox: ReadableStreamDefaultController<Uint8Array>;
  const agentInput = new ReadableStream<Uint8Array>({
    start(controller) {
      agentInbox = controller;
    },
  });
  const clientInput = new ReadableStream<Uint8Array>({
    start(controller) {
      clientInbox = controller;
    },
  });
  const daemon = f.createConnection(clientId);
  let agent: SpiritAcpAgent;
  const server = new acp.AgentSideConnection(
    (connection) => {
      agent = new SpiritAcpAgent(connection, f.config, new AuthState(true), daemon);
      return agent;
    },
    acp.ndJsonStream(
      new WritableStream({
        write(chunk) {
          clientInbox.enqueue(chunk);
        },
      }),
      agentInput,
    ),
  );
  const updates: acp.SessionNotification[] = [];
  const permissionRequests: acp.RequestPermissionRequest[] = [];
  const client = new acp.ClientSideConnection(
    () => ({
      async sessionUpdate(update) {
        updates.push(update);
      },
      async requestPermission(request) {
        permissionRequests.push(request);
        return { outcome: { outcome: "selected", optionId: "allow" } };
      },
    }),
    acp.ndJsonStream(
      new WritableStream({
        write(chunk) {
          agentInbox.enqueue(chunk);
        },
      }),
      clientInput,
    ),
  );
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await agent!.shutdown();
    daemon.close();
    agentInbox.close();
    clientInbox.close();
    await Promise.all([server.closed, client.closed]);
  };
  cleanups.push(close);
  return { client, updates, permissionRequests, close };
}

function response(tool?: { name: string; arguments: object }, content = "Response."): Response {
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: `call-${tool.name}`,
            type: "function",
            function: { name: tool.name, arguments: JSON.stringify(tool.arguments) },
          },
        ],
      }
    : { content };
  return new Response(
    `data: ${JSON.stringify({
      id: "fixture",
      object: "chat.completion.chunk",
      created: 0,
      model: "fixture-model",
      choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function shell(gate: string) {
  const command = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
    `const fs=require('node:fs');console.log('started');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(gate)})){console.log('done');clearInterval(t);}},20);`,
  )}`;
  return {
    name: "execute",
    arguments: {
      code: `const res = await tools.shell({ reason: "Run the local fixture.", command: ${JSON.stringify(command)} }); return res.output;`,
      background: { delay: 0 },
    },
  };
}

async function createClientSession(client: acp.ClientSideConnection, f: DaemonTestFixture) {
  const initialized = await client.initialize({ protocolVersion: 1 });
  expect(initialized.agentCapabilities?.loadSession).toBe(true);
  return client.newSession({ cwd: f.config.workspaceRoot, mcpServers: [] });
}

const prompt = (sessionId: string, text: string): acp.PromptRequest => ({
  sessionId,
  prompt: [{ type: "text", text }],
});

function isTitleRequest(init?: RequestInit): boolean {
  try {
    const body = JSON.parse(String(init?.body ?? "")) as { response_format?: unknown };
    return body.response_format !== undefined;
  } catch {
    return false;
  }
}

it("reports output and completion after the prompt response using stable task IDs", async () => {
  const f = await fixture();
  const { client, updates } = connect(f, "bg-1");
  let requests = 0;
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    if (isTitleRequest(init)) {
      return response(undefined, JSON.stringify({ title: "Background Fixture" }));
    }
    return ++requests === 1 ? response(shell(path.join(f.root, "release"))) : response();
  });
  const { sessionId } = await createClientSession(client, f);
  expect(await client.prompt(prompt(sessionId, "Run the fixture."))).toEqual({
    stopReason: "end_turn",
  });
  const task = updates.find(
    (entry) =>
      entry.update.sessionUpdate === "tool_call" && entry.update.toolCallId.startsWith("task_"),
  )!.update;
  expect(task.sessionUpdate).toBe("tool_call");
  if (task.sessionUpdate !== "tool_call") throw new Error("Missing task announcement.");
  const metadata = task.rawOutput as { output_path: string };
  await writeFile(path.join(f.root, "release"), "");
  await expect
    .poll(
      () => updates.filter((entry) => entry.update.sessionUpdate === "agent_message_chunk").length,
      { timeout: 10_000 },
    )
    .toBe(2);
  expect(requests).toBe(3);
  expect(await readFile(metadata.output_path, "utf8")).toContain("done");
  expect(
    updates.some(
      (entry) =>
        entry.update.sessionUpdate === "tool_call_update" &&
        entry.update.toolCallId === task.toolCallId &&
        (JSON.stringify(entry.update.content) ?? "").includes("done"),
    ),
  ).toBe(true);
  expect(
    updates.some(
      (entry) =>
        entry.update.sessionUpdate === "tool_call_update" &&
        entry.update.toolCallId === task.toolCallId &&
        entry.update.status === "completed",
    ),
  ).toBe(true);
  expect(
    updates.some(
      (entry) => "toolCallId" in entry.update && entry.update.toolCallId.startsWith("bg_"),
    ),
  ).toBe(false);
});

it("cancels foreground work independently and reloads a closed session without model execution", async () => {
  const f = await fixture();
  const first = connect(f, "cancel-1");
  let requests = 0;
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    if (isTitleRequest(init)) {
      return response(undefined, JSON.stringify({ title: "Cancel Fixture" }));
    }
    if (++requests === 1) return response(shell(path.join(f.root, "never")));
    if (requests === 3)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    return response();
  });
  const { sessionId } = await createClientSession(first.client, f);
  await first.client.prompt(prompt(sessionId, "Start the fixture."));
  const pending = first.client.prompt(prompt(sessionId, "Foreground request."));
  await expect.poll(() => requests, { timeout: 10_000 }).toBe(3);
  await first.client.cancel({ sessionId });
  expect(await pending).toEqual({ stopReason: "cancelled" });
  expect(
    first.updates.some(
      (entry) =>
        entry.update.sessionUpdate === "tool_call_update" &&
        (entry.update.rawOutput as { status?: string } | undefined)?.status === "stopped",
    ),
  ).toBe(false);
  await first.client.closeSession({ sessionId });
  await first.close();

  const second = connect(f, "cancel-2");
  await second.client.initialize({ protocolVersion: 1 });
  const loaded = await second.client.loadSession({
    sessionId,
    cwd: f.config.workspaceRoot,
    mcpServers: [],
  });
  expect(loaded.modes?.currentModeId).toBe("agent");
  const taskAnnouncements = second.updates.filter(
    (entry) =>
      entry.update.sessionUpdate === "tool_call" && entry.update.toolCallId.startsWith("task_"),
  );
  expect(taskAnnouncements).toHaveLength(1);
  expect(JSON.stringify(taskAnnouncements[0])).toContain("stopped");
  expect(requests).toBe(3);
  await second.client.deleteSession({ sessionId });
  await expect(
    second.client.loadSession({ sessionId, cwd: f.config.workspaceRoot, mcpServers: [] }),
  ).rejects.toThrow(/not found/i);
});

it("does not let superseded prompt completions consume the next prompt's result", async () => {
  const f = await fixture();
  const { client } = connect(f, "supersede");
  let requests = 0;
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    if (isTitleRequest(init)) {
      return response(undefined, JSON.stringify({ title: "Supersede Fixture" }));
    }
    if (++requests === 1)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    return response();
  });
  const { sessionId } = await createClientSession(client, f);
  const first = client.prompt(prompt(sessionId, "First."));
  await expect.poll(() => requests, { timeout: 10_000 }).toBe(1);
  const second = client.prompt(prompt(sessionId, "Second."));
  expect(await first).toEqual({ stopReason: "cancelled" });
  expect(await second).toEqual({ stopReason: "end_turn" });
  expect(requests).toBe(2);
});

it("shares one daemon across multiple ACP clients and protects active background tasks from deletion", async () => {
  const f = await fixture();
  const first = connect(f, "shared-1");
  let requests = 0;
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    if (isTitleRequest(init)) {
      return response(undefined, JSON.stringify({ title: "Shared Fixture" }));
    }
    return ++requests === 1 ? response(shell(path.join(f.root, "never"))) : response();
  });
  const { sessionId } = await createClientSession(first.client, f);
  await first.client.prompt(prompt(sessionId, "Run the fixture."));

  const second = connect(f, "shared-2");
  await second.client.initialize({ protocolVersion: 1 });

  // Second ACP client cannot delete a session with active background work.
  await expect(second.client.deleteSession({ sessionId })).rejects.toThrow(/busy|background/i);

  // Second ACP client CAN attach to the live shared session via the same Daemon.
  const loaded = await second.client.loadSession({
    sessionId,
    cwd: f.config.workspaceRoot,
    mcpServers: [],
  });
  expect(loaded.modes?.currentModeId).toBe("agent");

  // Closing the first client detaches without destroying while the second client is still attached.
  await first.client.closeSession({ sessionId });
  await expect(second.client.deleteSession({ sessionId })).resolves.toEqual({});
});

it("shares one restored session across concurrent loads and preserves its mode", async () => {
  const f = await fixture();
  const original = new SessionManager(f.config, f.createConnection("mode-1"));
  cleanups.push(() => original.shutdown());
  const { sessionId } = await original.createSession(f.config.workspaceRoot, () => {}, "plan");
  await original.closeSession(sessionId);

  const restored = new SessionManager(f.config, f.createConnection("mode-2"));
  cleanups.push(() => restored.shutdown());
  const results = await Promise.all([
    restored.loadSession(sessionId, f.config.workspaceRoot, () => {}),
    restored.loadSession(sessionId, f.config.workspaceRoot, () => {}),
  ]);
  expect(results[0]).toEqual(results[1]);
  expect(results[0]?.currentMode).toBe("plan");
  await restored.closeSession(sessionId);
  expect(restored.getSession(sessionId)).toBeUndefined();
});

it("runs ACP worktree children via Daemon with scoped context and bridged subagent approvals", async () => {
  const f = await fixture();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: f.config.workspaceRoot, stdio: "pipe" });
  git("init", "--quiet");
  await writeFile(path.join(f.config.workspaceRoot, "tracked.txt"), "committed");
  await writeFile(
    path.join(f.config.workspaceRoot, "AGENTS.md"),
    "Use the scoped fixture marker.\n",
  );
  git("add", "tracked.txt", "AGENTS.md");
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
  await writeFile(path.join(f.config.workspaceRoot, "tracked.txt"), "dirty");

  const requests: { messages: { role: string; content: string }[] }[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as {
      messages: { role: string; content: string }[];
      response_format?: { json_schema?: { name?: string } };
    };
    // Skip title-generation and worktree-naming utility calls from the main turn request log
    if (body.response_format) {
      const schemaName = body.response_format.json_schema?.name;
      const payload =
        schemaName === "worktree_names"
          ? { worktreeName: "spirit-inspect-worktree", branchName: "spirit/inspect-worktree" }
          : { title: "Worktree Inspection" };
      return new Response(
        JSON.stringify({
          id: "fixture-json",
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
    requests.push(body);
    if (requests.length === 1)
      return response({
        name: "execute",
        arguments: {
          code: 'return await tools.subagent({ prompt: "Inspect the worktree.", worktree: true });',
          background: { type: false },
        },
      });
    if (requests.length === 2)
      return response({
        name: "execute",
        arguments: {
          code: `const res = await tools.shell({ command: ${JSON.stringify(`${JSON.stringify(process.execPath)} -e ${JSON.stringify("const fs=require('node:fs');console.log(JSON.stringify({cwd:process.cwd(),tracked:fs.readFileSync('tracked.txt','utf8')}));")}`)}, reason: "Inspect the local fixture." }); return { exitCode: res.exitCode, output: res.output.trim() };`,
          background: { type: false },
        },
      });
    return response();
  });

  const { client, permissionRequests } = connect(f, "worktree");
  const { sessionId } = await createClientSession(client, f);
  expect(await client.prompt(prompt(sessionId, "Delegate inspection."))).toEqual({
    stopReason: "end_turn",
  });
  expect(requests).toHaveLength(4);
  expect(permissionRequests).toHaveLength(1);
  expect(permissionRequests[0]?.sessionId).toBe(sessionId);
  expect(UUID_PATTERN.test(permissionRequests[0]?.toolCall.toolCallId.split(":")[0] ?? "")).toBe(
    true,
  );
  // Verify Daemon injected ACP Server host info and provider display name into the parent prompt.
  expect(JSON.stringify(requests[0])).toContain("ACP Server");
  expect(JSON.stringify(requests[0])).toContain("The user's model is fixture-model from ");
  expect(JSON.stringify(requests[1])).toContain("Use the scoped fixture marker.");
  const result = JSON.parse(
    requests[2]!.messages.find((message) => message.role === "tool")!.content,
  );
  expect(result.exitCode).toBe(0);
  const output = JSON.parse(result.output.trim());
  expect(output.tracked).toBe("committed");
  expect(output.cwd).not.toBe(f.config.workspaceRoot);
  expect(path.basename(output.cwd)).toBe("spirit-inspect-worktree");
  expect(JSON.stringify(requests[3])).toContain(
    `<subagent_worktree_at>path=${output.cwd},branch=spirit/inspect-worktree</subagent_worktree_at>`,
  );
  await client.closeSession({ sessionId });
  expect(await readFile(path.join(output.cwd, "tracked.txt"), "utf8")).toBe("committed");
});

it("discovers workspace skills via Daemon and activates slash commands on prompt", async () => {
  const f = await fixture();
  const skillDir = path.join(f.config.workspaceRoot, ".spirit", "skills", "demo-skill");
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    `---\nname: demo-skill\ndescription: Demo ACP slash skill\n---\nAlways include MAGIC_SKILL_MARKER.\n`,
    "utf8",
  );

  const capturedBodies: string[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const raw = String(init?.body ?? "");
    const parsed = JSON.parse(raw) as { response_format?: unknown };
    if (parsed.response_format) {
      return response(undefined, JSON.stringify({ title: "Skill Demo" }));
    }
    capturedBodies.push(raw);
    return response();
  });

  const { client, updates } = connect(f, "skills");
  const { sessionId } = await createClientSession(client, f);

  await expect
    .poll(() =>
      updates.some(
        (entry) =>
          entry.update.sessionUpdate === "available_commands_update" &&
          entry.update.availableCommands.some((cmd) => cmd.name === "demo-skill"),
      ),
    )
    .toBe(true);

  expect(await client.prompt(prompt(sessionId, "/demo-skill say hi"))).toEqual({
    stopReason: "end_turn",
  });
  expect(capturedBodies[0]).toContain("MAGIC_SKILL_MARKER");
});

it("bridges Daemon workspace hooks trust prompts natively over ACP requestPermission", async () => {
  const f = await fixture();
  const hooksDir = path.join(f.config.workspaceRoot, ".spirit");
  const scriptPath = path.join(hooksDir, "start-hook.mjs");
  const markerPath = path.join(f.root, "hook-ran.txt");
  await mkdir(hooksDir, { recursive: true });
  await writeFile(
    scriptPath,
    `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerPath)}, "trusted");\nprocess.stdout.write("{}");\n`,
    "utf8",
  );
  await chmod(scriptPath, 0o755);
  await writeFile(
    path.join(hooksDir, "hooks.json"),
    JSON.stringify({
      version: 1,
      hooks: {
        sessionStart: [
          {
            command: "start-hook.mjs",
          },
        ],
      },
    }),
    "utf8",
  );

  const { client, permissionRequests } = connect(f, "hooks");
  await createClientSession(client, f);

  await expect
    .poll(() => permissionRequests.some((req) => req.toolCall.title === "Trust Workspace Hooks"))
    .toBe(true);
  await expect.poll(() => readFile(markerPath, "utf8").catch(() => "")).toBe("trusted");
});
