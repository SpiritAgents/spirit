import assert from "node:assert/strict";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createToolExecutionTextOutput,
  type HarnessContext,
  setLlmFetchTransportOverrideForTests,
  type JsonValue,
  type RuntimeEvent,
  type RuntimePendingApproval,
} from "@spiritagent/agent-core";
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
