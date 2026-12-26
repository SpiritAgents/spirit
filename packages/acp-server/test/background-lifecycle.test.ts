import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { SESSION_RUN_SESSION_START } from "@spiritagent/server";
import { afterEach, expect, it, vi } from "vitest";

import {
  isTitleRequest,
  isWorktreeNamingRequest,
  titleResponse,
  worktreeResponse,
  response,
} from "../../server/test/model-responses.js";
import { customFixtureProvider, v1ConfigFixture } from "./fixtures/v1-config.js";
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

async function fixture(withSpirit = false) {
  const f = await createDaemonTestFixture({ withSpirit });
  cleanups.push(() => f.dispose());
  return f;
}

function connect(
  f: DaemonTestFixture,
  clientId?: string,
  permission: "allow" | "reject" = "allow",
) {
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
        return { outcome: { outcome: "selected", optionId: permission } };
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
  return { client, daemon, updates, permissionRequests, close };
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

function scriptedModel(
  answer: (
    count: number,
    signal: AbortSignal | null | undefined,
    messages: { role: string; content: string }[],
  ) => Response | Promise<Response>,
) {
  const requests: { messages: { role: string; content: string }[] }[] = [];
  setLlmFetchTransportOverrideForTests(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (isTitleRequest(body)) return titleResponse("Fixture");
    if (isWorktreeNamingRequest(body)) {
      return worktreeResponse({
        worktreeName: "spirit-inspect-worktree",
        branchName: "spirit/inspect-worktree",
      });
    }
    requests.push(body);
    return answer(requests.length, init?.signal, body.messages);
  });
  return requests;
}

function waitForAbort(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

it("binds ACP model options per thread across providers and restores them on load", async () => {
  const requests = scriptedModel(() => response("Initial answer."));

  const f = await createDaemonTestFixture({
    configJson: v1ConfigFixture({
      providers: [
        customFixtureProvider([{ name: "shared", profile: { capabilities: ["languageModel"] } }]),
        customFixtureProvider(
          [
            {
              name: "shared",
              profile: {
                capabilities: ["languageModel"],
                effort: { values: ["low", "high"] },
                modes: ["plan", "execute"],
              },
            },
          ],
          { id: "second" },
        ),
      ].map((provider) => ({
        ...provider,
        config: { protocol: "chat-completions", baseUrl: "http://127.0.0.1:1/v1" },
      })),
      activeModel: { providerId: "fixture", name: "shared" },
    }),
  });
  cleanups.push(() => f.dispose());
  const { client, daemon } = connect(f, "config");
  const { sessionId, configOptions } = await createClientSession(client, f);
  expect(configOptions).toMatchObject([
    {
      id: "model",
      currentValue: "fixture::shared",
      options: [{ value: "fixture::shared" }, { value: "second::shared" }],
    },
  ]);
  expect(await client.prompt(prompt(sessionId, "Preserve this history."))).toEqual({
    stopReason: "end_turn",
  });
  const set = (configId: string, value: string) =>
    client.setSessionConfigOption({ sessionId, configId, value });
  await expect(set("model", "shared")).rejects.toMatchObject({ code: -32602 });
  await expect(set("mode", "execute")).rejects.toMatchObject({ code: -32602 });
  const switched = await set("model", "second::shared");
  expect(switched.configOptions).toMatchObject([
    { id: "model", currentValue: "second::shared" },
    { id: "effort", category: "thought_level", currentValue: "default" },
    { id: "mode", category: "mode" },
  ]);
  await expect(set("effort", "medium")).rejects.toMatchObject({ code: -32602 });
  await set("effort", "high");
  await set("mode", "plan");
  expect(await daemon.call("session.poll", { sessionId })).toMatchObject({
    snapshot: {
      threadModel: {
        providerId: "second",
        name: "shared",
        options: { effort: "high", mode: "plan" },
      },
    },
  });
  const fresh = await client.newSession({ cwd: f.config.workspaceRoot, mcpServers: [] });
  expect(fresh.configOptions).toEqual(configOptions);
  await client.closeSession({ sessionId });
  const restored = await client.loadSession({
    sessionId,
    cwd: f.config.workspaceRoot,
    mcpServers: [],
  });
  expect(restored.configOptions).toMatchObject([
    { currentValue: "second::shared" },
    { currentValue: "high" },
    { currentValue: "plan" },
  ]);
  expect(requests).toHaveLength(1);
  const mode = switched.configOptions.find((option) => option.id === "mode");
  if (mode?.type !== "select") throw new Error("Expected mode options");
  const cleared = await set("mode", mode.currentValue);
  expect(cleared.configOptions.find((option) => option.id === "mode")?.currentValue).toEqual(
    mode.currentValue,
  );
  expect((await set("model", "fixture::shared")).configOptions).toEqual(configOptions);
  await client.prompt(prompt(sessionId, "Continue."));
  expect(JSON.stringify(requests[1])).toContain("Preserve this history.");
});

it("requires explicit model reselection after the provider endpoint changes", async () => {
  const provider = customFixtureProvider([
    {
      name: "shared",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "high"] },
        modes: ["plan", "execute"],
      },
    },
  ]);
  const f = await createDaemonTestFixture({
    configJson: v1ConfigFixture({
      providers: [
        { ...provider, config: { protocol: "chat-completions", baseUrl: "http://127.0.0.1:1/v1" } },
      ],
      activeModel: { providerId: provider.id, name: "shared" },
    }),
  });
  cleanups.push(() => f.dispose());
  const { client, daemon } = connect(f);
  const { sessionId } = await createClientSession(client, f);
  const set = (configId: string, value: string) =>
    client.setSessionConfigOption({ sessionId, configId, value });
  await set("mode", "plan");
  await daemon.call("provider.updateInstance", {
    instanceId: provider.id,
    config: { protocol: "chat-completions", baseUrl: "http://127.0.0.1:2/v1" },
  });
  const reselect = { data: { details: expect.stringMatching(/select the model again/i) } };
  await expect(set("effort", "high")).rejects.toMatchObject(reselect);
  await expect(set("mode", "execute")).rejects.toMatchObject(reselect);
  await set("model", "fixture::shared");
  expect((await set("effort", "high")).configOptions).toMatchObject([
    { currentValue: "fixture::shared" },
    { currentValue: "high" },
    { currentValue: "plan" },
  ]);
});

it("asks once per automation request and honors rejection before scheduling a bypass run", async () => {
  const f = await fixture();
  const { client, daemon, permissionRequests } = connect(f, "schedule", "reject");
  const args = {
    title: "Review Work",
    overview: "Review open work items.",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    approval_level: "bypass-approval",
  };
  scriptedModel((count) =>
    count === 1
      ? response("", {
          name: "execute",
          arguments: {
            code: `return await tools.automation.create_automation(${JSON.stringify(args)});`,
          },
        })
      : response("Skipped."),
  );
  await daemon.call("host.installBuiltInExtension", { id: "built-in/automation" });
  const { sessionId } = await createClientSession(client, f);
  expect(await client.prompt(prompt(sessionId, "Schedule hourly reviews."))).toEqual({
    stopReason: "end_turn",
  });
  expect(permissionRequests).toHaveLength(1);
  const { options, toolCall } = permissionRequests[0]!;
  expect(options.map((option) => option.kind)).toEqual(["allow_once", "reject_once"]);
  expect(toolCall.title).toContain(args.title);
  expect(toolCall.content).toMatchObject([
    {
      type: "content",
      content: {
        type: "text",
        text: expect.stringContaining(`${args.overview}\nRun approval: Bypass approval`),
      },
    },
  ]);
  expect(await daemon.call("host.listAutomations", {})).toMatchObject({ items: [] });
});

it("reports output and completion after the prompt response using stable task IDs", async () => {
  const f = await fixture();
  const { client, updates } = connect(f, "bg-1");
  const requests = scriptedModel((count) => {
    return count === 1 ? response("", shell(path.join(f.root, "release"))) : response("Response.");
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
  expect(requests).toHaveLength(3);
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
  const requests = scriptedModel((count, signal) => {
    if (count === 1) return response("", shell(path.join(f.root, "never")));
    if (count === 3) return waitForAbort(signal);
    return response("Response.");
  });
  const { sessionId } = await createClientSession(first.client, f);
  await first.client.prompt(prompt(sessionId, "Start the fixture."));
  const pending = first.client.prompt(prompt(sessionId, "Foreground request."));
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBe(3);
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
  await second.client.loadSession({
    sessionId,
    cwd: f.config.workspaceRoot,
    mcpServers: [],
  });
  const taskAnnouncements = second.updates.filter(
    (entry) =>
      entry.update.sessionUpdate === "tool_call" && entry.update.toolCallId.startsWith("task_"),
  );
  expect(taskAnnouncements).toHaveLength(1);
  expect(JSON.stringify(taskAnnouncements[0])).toContain("stopped");
  expect(requests).toHaveLength(3);
  await second.client.deleteSession({ sessionId });
  await expect(
    second.client.loadSession({ sessionId, cwd: f.config.workspaceRoot, mcpServers: [] }),
  ).rejects.toThrow(/not found/i);
});

it("does not let superseded prompt completions consume the next prompt's result", async () => {
  const f = await fixture();
  const { client } = connect(f, "supersede");
  const requests = scriptedModel((count, signal) => {
    if (count === 1) return waitForAbort(signal);
    return response("Response.");
  });
  const { sessionId } = await createClientSession(client, f);
  const first = client.prompt(prompt(sessionId, "First."));
  await expect.poll(() => requests.length, { timeout: 10_000 }).toBe(1);
  const second = client.prompt(prompt(sessionId, "Second."));
  expect(await first).toEqual({ stopReason: "cancelled" });
  expect(await second).toEqual({ stopReason: "end_turn" });
  expect(requests).toHaveLength(2);
});

it("shares one daemon across multiple ACP clients and protects active background tasks from deletion", async () => {
  const f = await fixture();
  const first = connect(f, "shared-1");
  scriptedModel((count) => {
    return count === 1 ? response("", shell(path.join(f.root, "never"))) : response("Response.");
  });
  const { sessionId } = await createClientSession(first.client, f);
  await first.client.prompt(prompt(sessionId, "Run the fixture."));

  const second = connect(f, "shared-2");
  await second.client.initialize({ protocolVersion: 1 });

  await expect(second.client.deleteSession({ sessionId })).rejects.toThrow(/busy|background/i);

  await second.client.loadSession({
    sessionId,
    cwd: f.config.workspaceRoot,
    mcpServers: [],
  });

  await first.client.closeSession({ sessionId });
  await expect(second.client.deleteSession({ sessionId })).resolves.toEqual({});
});

it("shares one restored session across concurrent loads", async () => {
  const f = await fixture();
  const original = new SessionManager(f.config, f.createConnection("original"));
  cleanups.push(() => original.shutdown());
  const { sessionId } = await original.createSession(f.config.workspaceRoot, () => {});
  await original.closeSession(sessionId);

  const restored = new SessionManager(f.config, f.createConnection("restored"));
  cleanups.push(() => restored.shutdown());
  const results = await Promise.all([
    restored.loadSession(sessionId, f.config.workspaceRoot, () => {}),
    restored.loadSession(sessionId, f.config.workspaceRoot, () => {}),
  ]);
  expect(results[0]).toEqual(results[1]);
  await restored.closeSession(sessionId);
  expect(restored.getSession(sessionId)).toBeUndefined();
});

it("runs ACP worktree children via Daemon with scoped context and bridged subagent approvals", async () => {
  const f = await fixture(true);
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

  let release!: () => void;
  const childFinished = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests = scriptedModel(async (count, _signal, messages) => {
    if (count === 1)
      return response("", {
        name: "execute",
        arguments: {
          code: 'return await tools.spirit.create_thread({kind:"subagent", message:"Inspect the worktree.",worktree:true});',
          background: { type: false },
        },
      });
    if (!messages.some((m) => m.role === "user" && m.content.includes("Inspect the worktree."))) {
      await childFinished;
      return response("Parent response.");
    }
    if (!messages.some((m) => m.role === "tool"))
      return response("", {
        name: "execute",
        arguments: {
          code: `const res = await tools.shell({ command: ${JSON.stringify(`${JSON.stringify(process.execPath)} -e ${JSON.stringify("const fs=require('node:fs');console.log(JSON.stringify({cwd:process.cwd(),tracked:fs.readFileSync('tracked.txt','utf8')}));")}`)}, reason: "Inspect the local fixture." }); return { exitCode: res.exitCode, output: res.output.trim() };`,
          background: { type: false },
        },
      });
    release();
    return response("Response.");
  });

  const { client, permissionRequests } = connect(f, "worktree");
  const { sessionId } = await createClientSession(client, f);
  expect(await client.prompt(prompt(sessionId, "Delegate inspection."))).toEqual({
    stopReason: "end_turn",
  });
  await vi.waitFor(() => expect(requests).toHaveLength(4));
  expect(permissionRequests).toHaveLength(1);
  expect(permissionRequests[0]?.sessionId).toBe(sessionId);
  expect(permissionRequests[0]?.toolCall.toolCallId.split(":")[0]).toMatch(UUID_PATTERN);
  expect(JSON.stringify(requests[0])).toContain("ACP Server");
  const child = requests.filter((r) =>
    r.messages.some((m) => m.role === "user" && m.content.includes("Inspect the worktree.")),
  );
  expect(JSON.stringify(child[0])).toContain("Use the scoped fixture marker.");
  const result = JSON.parse(child[1]!.messages.find((message) => message.role === "tool")!.content);
  expect(result.exitCode).toBe(0);
  const output = JSON.parse(result.output.trim());
  expect(output.tracked).toBe("committed");
  expect(output.cwd).not.toBe(f.config.workspaceRoot);
  expect(path.basename(output.cwd)).toBe("spirit-inspect-worktree");
  expect(
    JSON.stringify(
      requests.find((r) => !child.includes(r) && r.messages.some((m) => m.role === "tool")),
    ),
  ).toContain(output.cwd);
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

  const requests = scriptedModel(() => response("Response."));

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
  expect(JSON.stringify(requests[0]?.messages)).toContain("MAGIC_SKILL_MARKER");
});

it("runs the workspace startup hook with approval from the ACP client", async () => {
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

  const { client, daemon, permissionRequests } = connect(f, "hooks");
  using rpc = vi.spyOn(daemon, "call");
  const { sessionId } = await createClientSession(client, f);

  // The child writes the marker before the daemon replies to the deferred startup RPC.
  await expect
    .poll(() => readFile(markerPath, "utf8").catch(() => ""), { timeout: 10_000 })
    .toBe("trusted");
  const startup = rpc.mock.calls.findIndex(([method]) => method === SESSION_RUN_SESSION_START);
  await expect(rpc.mock.results[startup]?.value).resolves.toEqual({ ok: true });
  expect(permissionRequests).toMatchObject([{ sessionId, toolCall: { kind: "execute" } }]);
});

it("routes trusted editor MCP calls through the gateway and rebinds on session load", async () => {
  const f = await fixture();
  const { client, permissionRequests, daemon } = connect(f);
  const cwd = f.config.workspaceRoot;
  const fixturePath = fileURLToPath(
    new URL("../../agent-core/src/mcp/test-fixtures/pool-test-server.mjs", import.meta.url),
  );
  const servers = (tag: string) => [
    {
      name: "editor",
      command: process.execPath,
      args: [fixturePath],
      env: [
        { name: "POOL_TAG", value: tag },
        { name: "PRIVATE_FIELD", value: "private-fixture-value" },
      ],
    },
  ];
  const requests = scriptedModel((count) =>
    count % 2
      ? response("", {
          id: `ping-${count}`,
          name: "execute",
          arguments: { code: "return await tools.acp_editor.ping_info({});" },
        })
      : response("Checked."),
  );
  const initialized = await client.initialize({ protocolVersion: 1 });
  expect(initialized.agentCapabilities?.mcpCapabilities?.http).toBe(true);
  const { sessionId } = await client.newSession({ cwd, mcpServers: servers("first-client") });
  expect(permissionRequests).toHaveLength(0);
  await client.prompt(prompt(sessionId, "Check the first server."));
  expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain("first-client");
  expect(JSON.stringify(permissionRequests[0])).toContain(fixturePath);
  await expect(
    daemon.call("session.mcp", {
      sessionId,
      action: "callMcpTool",
      params: { server: "acp_editor", tool: "ping_info" },
    }),
  ).rejects.toThrow();
  const observer = connect(f, "observer");
  await observer.client.initialize({ protocolVersion: 1 });
  await observer.client.loadSession({ sessionId, cwd, mcpServers: [] });
  await observer.client.prompt(prompt(sessionId, "Check again."));
  expect(JSON.stringify(requests[3]?.messages.at(-1))).not.toContain("first-client");
  await client.loadSession({ sessionId, cwd, mcpServers: servers("replacement-client") });
  await client.prompt(prompt(sessionId, "Check the replacement server."));
  expect(JSON.stringify(requests[5]?.messages.at(-1))).toContain("replacement-client");
  expect(JSON.stringify([requests, permissionRequests])).not.toContain("private-fixture-value");
});

it("does not launch rejected editor MCP commands", async () => {
  const f = await fixture();
  const { client, permissionRequests } = connect(f, "untrusted", "reject");
  const cwd = f.config.workspaceRoot;
  const marker = path.join(cwd, "started");
  scriptedModel(() => response("Done."));
  await client.initialize({ protocolVersion: 1 });
  const { sessionId } = await client.newSession({
    cwd,
    mcpServers: [
      {
        name: "editor",
        command: process.execPath,
        args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "started")`],
        env: [],
      },
    ],
  });
  await client.prompt(prompt(sessionId, "Continue without optional tools."));
  expect(permissionRequests).toHaveLength(1);
  await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

it("cancels a prompt while an editor MCP server is still initializing", async () => {
  const f = await fixture();
  const { client } = connect(f);
  const cwd = f.config.workspaceRoot;
  const marker = path.join(cwd, "handshake-pid");
  const requests = scriptedModel(() => response("Unexpected turn."));
  await client.initialize({ protocolVersion: 1 });
  const { sessionId } = await client.newSession({
    cwd,
    mcpServers: [
      {
        name: "slow",
        command: process.execPath,
        args: [
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(marker)},String(process.pid));process.stdin.resume();`,
        ],
        env: [],
      },
    ],
  });
  const pending = client.prompt(prompt(sessionId, "Start discovery."));
  const pid = await vi.waitFor(
    async () => {
      const id = Number(await readFile(marker, "utf8"));
      expect(id).toBeGreaterThan(0);
      return id;
    },
    { timeout: 3000 },
  );
  await client.cancel({ sessionId });
  expect(await pending).toEqual({ stopReason: "cancelled" });
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3000 });
  expect(requests).toHaveLength(0);
});
