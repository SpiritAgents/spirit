import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import { InMemoryTransport, Server } from "@modelcontextprotocol/server";
import {
  McpService,
  createToolExecutionTextOutput,
  type HarnessContext,
  setLlmFetchTransportOverrideForTests,
  type JsonValue,
  type RuntimeEvent,
  type RuntimePendingApproval,
} from "@spiritagent/agent-core";
import { HostToolExecutorProxy, JsonRpcPeer } from "@spiritagent/agent-core/host-bridge";
import { createHarnessMcp } from "../src/runtime-factory/harness-mcp.js";
import type { ServerRuntimeResult } from "../src/runtime-factory.js";
import { response } from "./model-responses.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";

async function fixture() {
  const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
  setLlmFetchTransportOverrideForTests(async () => response("Done."));
  const manager = sessionManager(dataDir);
  const caller = await manager.createSession({ workspaceRoot, title: "Sender", hostKind: "acp" });
  const peer = await manager.createSession({
    workspaceRoot,
    title: "Recipient",
    hostKind: "desktop",
  });
  const sessions = (
    manager as unknown as { sessions: Map<string, { runtimeResult: ServerRuntimeResult }> }
  ).sessions;
  const { toolExecutor } = sessions.get(caller.sessionId)!.runtimeResult;
  const prompts: RuntimePendingApproval<JsonValue>[] = [];
  const events: RuntimeEvent<JsonValue>[] = [];
  const controller = new AbortController();
  const postToolUse = vi.fn<HarnessContext<JsonValue>["postToolUse"]>(async () => {});
  const bridge = await createHarnessMcp({
    postToolUse,
    toolExecutor,
    signal: controller.signal,
    emit: (event) => events.push(event),
    preToolUse: async (_call, request) => ({ kind: "ready", request }),
    approve: async (input) => {
      prompts.push(input);
      return { kind: "deny" };
    },
  });
  onTestFinished(() => bridge.dispose());
  const endpoint = bridge.servers.find((server) => server.name === "spirit");
  assert.ok(endpoint);
  const { post, rpc } = client(endpoint);
  const call = (name: string, args: Record<string, unknown>) =>
    rpc("tools/call", {
      name,
      arguments: args,
      _meta: { "spirit/session": { sessionId: peer.sessionId }, "spirit/sessionCall": "forged" },
    });
  return {
    manager,
    caller,
    peer,
    prompts,
    events,
    controller,
    bridge,
    rpc,
    call,
    post,
    postToolUse,
    toolExecutor,
  };
}

function client(endpoint: { url: string; headers: Record<string, string> }) {
  const { url, headers: authorization } = endpoint;
  function post(
    method: string,
    params: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    return fetch(url, {
      method: "POST",
      headers: {
        ...authorization,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }
  async function rpc(method: string, params: Record<string, unknown>) {
    const response = await post(method, params);
    const result = await response.json();
    expect(result).toMatchObject({ id: 1, jsonrpc: "2.0", result: expect.anything() });
    return result.result;
  }
  async function rejected(method: string, params: Record<string, unknown>) {
    expect(await (await post(method, params)).json()).toMatchObject({
      id: 1,
      error: expect.anything(),
    });
  }
  return { rpc, post, rejected };
}

it("exposes session-bound app tools to a harness and revokes the endpoint on cancellation", async () => {
  const { manager, caller, peer, prompts, events, controller, bridge, rpc, call, post } =
    await fixture();
  expect((await post("tools/list", {}, { Authorization: "Bearer invalid" })).status).toBe(403);
  expect((await post("tools/list", {}, { Origin: "http://localhost" })).status).toBe(403);
  await rpc("initialize", {
    protocolVersion: "2025-11-25",
    clientInfo: { name: "fixture", version: "1" },
    capabilities: {},
  });
  const list = await rpc("tools/list", {});
  expect(list.tools.map(({ name }: { name: string }) => name)).toEqual(
    expect.arrayContaining(["models", "create_thread", "send_message", "set_thread_title"]),
  );
  for (const invalid of [
    {},
    { title: "  " },
    { title: 42 },
    { title: "Untrusted", threadId: peer.sessionId },
  ]) {
    expect(await call("set_thread_title", invalid)).toMatchObject({ isError: true });
  }
  expect(manager.getSession(caller.sessionId)?.title).toBe("Sender");
  expect(await call("set_thread_title", { title: "  Release checklist  " })).toMatchObject({
    structuredContent: { title: "Release checklist" },
  });
  expect(manager.getSession(caller.sessionId)?.title).toBe("Release checklist");
  expect(events.at(-1)).toMatchObject({
    kind: "tool-execution-finished",
    execution: {
      failed: false,
      request: { mcpToolCard: { title: "Release checklist" } },
    },
  });
  expect(manager.getSession(peer.sessionId)?.title).toBe("Recipient");
  expect(prompts).toEqual([]);
  controller.abort();
  await bridge.dispose();
  await expect(post("tools/list", {})).rejects.toThrow();
});

it("returns media and large results intact while recording bounded text evidence", async () => {
  const { call, toolExecutor, events } = await fixture();
  const image = { type: "image", mimeType: "image/png", data: "AQI=" };
  const text = { type: "text", text: "x".repeat(100_000) };
  vi.spyOn(toolExecutor, "execute").mockResolvedValueOnce(
    createToolExecutionTextOutput(JSON.stringify({ content: [image, text] })),
  );
  expect((await call("models", {})).content).toEqual([image, text]);
  const last = events.at(-1);
  if (last?.kind !== "tool-execution-finished") throw Error("Missing execution");
  const summary = JSON.parse(last.execution.output);
  expect(summary.truncated).toBe(true);
  expect(summary.preview).toContain("image/png");
  expect(summary.preview).not.toContain(image.data);
  expect(summary.preview.length).toBeLessThan(text.text.length);
});

it("runs post hooks exactly once for both reported and thrown MCP failures", async () => {
  const { call, toolExecutor, postToolUse } = await fixture();
  vi.spyOn(toolExecutor, "execute")
    .mockResolvedValueOnce(createToolExecutionTextOutput('{"content":[],"isError":true}'))
    .mockRejectedValueOnce(new Error("Offline"));
  for (let i = 0; i < 2; i++) {
    expect(await call("models", {})).toMatchObject({ isError: true });
  }
  expect(
    postToolUse.mock.calls.map(([, , output, , failed]) => [output.summaryText, failed]),
  ).toEqual([
    ['{"content":[],"isError":true}', true],
    ["Offline", true],
  ]);
});

it("dispatches a subagent and honors the caller's cross-tree message approval", async () => {
  const { manager, caller, peer, prompts, events, bridge, call } = await fixture();
  const tool = (server: string) => ({
    id: "native",
    name: "create_thread",
    operation: {
      kind: "external" as const,
      title: "Create",
      mcp: { server, tool: "create_thread" },
    },
  });
  expect(bridge.handles(tool("spirit"))).toBe(true);
  expect(bridge.handles(tool("other"))).toBe(false);
  const {
    structuredContent: { models },
  } = await call("models", { query: "next-model" });
  expect(models).toMatchObject([{ id: "fixture::next-model" }]);
  const creation = await call("create_thread", {
    kind: "subagent",
    title: "Worker",
    message: "Inspect",
    model: models[0].id,
  });
  expect(creation).toMatchObject({ structuredContent: { thread_id: expect.any(String) } });
  const childId = creation.structuredContent.thread_id;
  const child = manager.snapshot(caller.sessionId).childSessions?.[0];
  expect(child?.sessionId).toBe(childId);
  expect(events.at(-2)).toMatchObject({
    kind: "tool-call-started",
    toolCallId: child?.parentToolCallId,
  });
  expect(events.at(-1)).toMatchObject({
    kind: "tool-execution-finished",
    execution: { toolCallId: child?.parentToolCallId, failed: false },
  });
  expect(await call("send_message", { thread_id: childId, message: "Follow up" })).toMatchObject({
    structuredContent: { accepted: true },
  });
  expect(prompts).toEqual([]);
  expect(
    await call("send_message", { thread_id: peer.sessionId, message: "Requires permission" }),
  ).toMatchObject({ isError: true });
  expect(prompts).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({
    kind: "tool-execution-finished",
    execution: { toolCallId: prompts[0]!.toolCallId, failed: true },
  });
  expect(manager.getSession(peer.sessionId)?.isBusy).toBe(false);
});

const uri = "docs://guide";
const extensionId = "local/docs";

async function catalogFixture() {
  const config = (server: string) => ({
    transport: { type: "extension" as const, extensionId, server },
  });
  const calls: unknown[] = [];
  let pending: AbortSignal | undefined;
  const mcp = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        "docs.guide": config("docs"),
        templates: config("templates"),
        mixed: config("mixed"),
      },
      extensionServerOwnership: Object.fromEntries(
        ["docs.guide", "templates", "mixed"].map((name) => [name, { extensionId, viewIds: [] }]),
      ),
    }),
    extensionTransports: {
      isAvailable: () => true,
      onAvailabilityChange: () => () => {},
      open({ server: name }) {
        const [client, host] = InMemoryTransport.createLinkedPair();
        const mixed = name === "mixed";
        const resources = name !== "templates";
        const prompts = name !== "docs";
        const server = new Server(
          { name, version: "1" },
          {
            capabilities: {
              experimental: { "spirit/provider": { provider: mixed ? "other" : "active" } },
              ...(mixed ? { tools: {} } : {}),
              ...(resources ? { resources: {} } : {}),
              ...(prompts ? { prompts: {} } : {}),
            },
          },
        );
        if (mixed)
          server.setRequestHandler("tools/list", async () => ({
            tools: [
              {
                name: "ping",
                inputSchema: { type: "object" },
                _meta: { "spirit/provider": { provider: "active" } },
              },
            ],
          }));
        if (resources) {
          server.setRequestHandler("resources/list", async () => ({
            resources: [
              { uri, name: "Guide", mimeType: "application/octet-stream" },
              { uri: "ui://view", name: "App", mimeType: "text/html;profile=mcp-app" },
            ],
          }));
          server.setRequestHandler("resources/read", async ({ params }) => {
            calls.push(params);
            return { contents: [{ uri: params.uri, blob: "AQI=" }] };
          });
        }
        if (prompts) {
          server.setRequestHandler("prompts/list", async () => ({
            prompts: [{ name: "review", arguments: [{ name: "topic", required: true }] }],
          }));
          server.setRequestHandler("prompts/get", async ({ params }, ctx) => {
            calls.push(params);
            const text = params.arguments?.topic ?? "";
            if (text === "wait") {
              pending = ctx.mcpReq.signal;
              await new Promise((resolve) =>
                ctx.mcpReq.signal.addEventListener("abort", resolve, { once: true }),
              );
            }
            return { messages: [{ role: "user", content: { type: "text", text } }] };
          });
        }
        void server.connect(host);
        return client;
      },
    },
  });
  onTestFinished(() => mcp.dispose());
  const revoke = mcp.bindTurnServers({ servers: { temporary: config("temporary") } });
  onTestFinished(revoke);
  const executor = new HostToolExecutorProxy(
    new JsonRpcPeer(new PassThrough(), new PassThrough()),
    mcp,
  );
  executor.setActiveProvider({ extensionId, providerId: "active" });
  const controller = new AbortController();
  const approve = vi.fn(async () => ({ kind: "deny" as const }));
  let ask = false;
  const events: RuntimeEvent<JsonValue>[] = [];
  const bridge = await createHarnessMcp({
    toolExecutor: executor,
    postToolUse: async () => {},
    signal: controller.signal,
    emit: (event) => events.push(event),
    preToolUse: async (_call, request) =>
      ask
        ? { kind: "needs-approval", request, prompt: { kind: "hook", message: "Review?" } }
        : { kind: "ready", request },
    approve,
  });
  onTestFinished(() => bridge.dispose());
  const endpoint = (name: string) => client(bridge.servers.find((s) => s.name === name)!);
  return {
    executor,
    events,
    calls,
    endpoint,
    revoke,
    controller,
    approve,
    pending: () => pending,
    requireApproval: () => {
      ask = true;
    },
  };
}

it("serves scoped resource-only and prompt-only endpoints without accepting peer metadata", async () => {
  const { endpoint, executor, events, calls, revoke } = await catalogFixture();
  const docs = endpoint("docs_guide");
  const templates = endpoint("templates");
  const mixed = endpoint("mixed");
  const init = {
    protocolVersion: "2025-11-25",
    clientInfo: { name: "test", version: "1" },
    capabilities: {},
  };
  expect((await docs.rpc("initialize", init)).capabilities).toHaveProperty("resources");
  expect((await templates.rpc("initialize", init)).capabilities).toHaveProperty("prompts");
  expect(await docs.rpc("resources/list", {})).toEqual({
    resources: [{ uri, name: "Guide", mimeType: "application/octet-stream" }],
  });
  expect(await templates.rpc("prompts/list", {})).toEqual({
    prompts: [{ name: "review", arguments: [{ name: "topic", required: true }] }],
  });
  const forged = {
    "spirit/session": { sessionId: "forged" },
    "spirit/provider": { instanceId: "other" },
  };
  const prompt = { name: "review", arguments: { topic: "Guide" } };
  expect(await docs.rpc("resources/read", { uri, _meta: forged })).toEqual({
    contents: [{ uri, blob: "AQI=" }],
  });
  expect(await templates.rpc("prompts/get", { ...prompt, _meta: forged })).toEqual({
    messages: [{ role: "user", content: { type: "text", text: "Guide" } }],
  });
  expect(
    events.flatMap((event) =>
      event.kind === "tool-execution-finished" ? [JSON.parse(event.execution.output)] : [],
    ),
  ).toEqual([
    { contents: [{ uri, blob: "[binary resource]" }] },
    { messages: [{ role: "user", content: { type: "text", text: "Guide" } }] },
  ]);
  await docs.rejected("resources/read", { uri: "ui://view" });
  await templates.rejected("prompts/get", { name: "unlisted" });
  expect(await mixed.rpc("tools/list", {})).toMatchObject({ tools: [{ name: "ping" }] });
  await mixed.rejected("prompts/list", {});
  await mixed.rejected("resources/read", { uri });
  const temporary = endpoint("temporary");
  expect((await temporary.rpc("prompts/list", {})).prompts).toHaveLength(1);
  revoke();
  await temporary.rejected("prompts/get", prompt);
  await temporary.rejected("resources/read", { uri });
  executor.setActiveProvider({ extensionId: "other", providerId: "active" });
  expect(await docs.rpc("resources/list", {})).toEqual({ resources: [] });
  expect(await templates.rpc("prompts/list", {})).toEqual({ prompts: [] });
  await docs.rejected("resources/read", { uri });
  await templates.rejected("prompts/get", prompt);
  expect(calls).toEqual([{ uri }, prompt]);
});

it("cancels in-flight prompt requests when the turn ends", async () => {
  const f = await catalogFixture();
  const request = f
    .endpoint("templates")
    .post("prompts/get", { name: "review", arguments: { topic: "wait" } });
  const lost = expect(request).rejects.toThrow();
  await vi.waitFor(() => expect(f.pending()).toBeDefined());
  f.controller.abort();
  await lost;
  await vi.waitFor(() => expect(f.pending()?.aborted).toBe(true));
});

it("honors hook approvals and disables existing endpoints on the dream surface", async () => {
  const f = await catalogFixture();
  f.requireApproval();
  await f.endpoint("docs_guide").rejected("resources/read", { uri });
  await f.endpoint("templates").rejected("prompts/get", { name: "review" });
  expect(f.approve).toHaveBeenCalledTimes(2);
  f.executor.setDreamOnlyToolSurface(true);
  expect(await f.endpoint("docs_guide").rpc("resources/list", {})).toEqual({ resources: [] });
  expect(await f.endpoint("templates").rpc("prompts/list", {})).toEqual({ prompts: [] });
  expect(f.calls).toEqual([]);
});
