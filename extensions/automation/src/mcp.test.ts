import assert from "node:assert/strict";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  SPIRIT_SESSION_KEY,
  type SpiritDesktopActionHost,
} from "@spiritagent/extension-sdk";
import { expect, test, vi } from "vitest";

import { createAutomationMcpServer, createAutomationMcpTool } from "./mcp.js";
import type { AutomationTasks } from "./tasks.js";

const kind = "extension:personal/activity/updates";
const contribution = {
  kind,
  inputSchema: {
    type: "object",
    properties: { source: { type: "string" } },
    required: ["source"],
    additionalProperties: false,
  },
};
const args = {
  overview: "Review changes",
  trigger: { kind, config: { source: "work" } },
  approval_level: "bypass-approval",
};
const time = { overview: "Hourly review", trigger: { kind: "time", schedule: { kind: "hourly" } } };

async function connect(tool = createAutomationMcpTool()) {
  const state = { workspaceRoot: "/a", model: "first", generation: "initial", filter: "active" };
  const getSession = vi.fn(async () => ({ workspaceRoot: state.workspaceRoot }));
  const getSessionModel = vi.fn(async () => ({
    modelRef: { providerId: "fixture", name: state.model },
  }));
  const validate = vi.fn<AutomationTasks["validate"]>(async (trigger, locale) =>
    trigger.kind === "time"
      ? trigger
      : {
          kind: trigger.kind,
          config: { ...trigger.config, filter: state.filter },
          label: `Activity (${locale})`,
        },
  );
  const save = vi.fn<AutomationTasks["save"]>(async (input) => ({
    ...input,
    id: "task",
    enabled: true,
    createdAtUnixMs: 0,
    updatedAtUnixMs: 0,
  }));
  const [client, transport] = InMemoryTransport.createLinkedPair();
  const server = createAutomationMcpServer(
    {
      host: {
        sessions: { get: getSession },
        models: { getSessionModel },
      } as unknown as SpiritDesktopActionHost,
      product: { name: "Spirit" },
      locale: "en-US",
      signal: new AbortController().signal,
    },
    { validate, save },
    { registrationGeneration: () => state.generation },
    tool,
  );
  await server.connect(transport);
  await client.start();
  const changed = vi.fn();
  const requests = new Map<number, PromiseWithResolvers<Record<string, unknown>>>();
  let nextId = 0;
  client.onmessage = (message) => {
    if ("method" in message && message.method === "notifications/tools/list_changed") changed();
    if (!("id" in message) || typeof message.id !== "number") return;
    const request = requests.get(message.id);
    requests.delete(message.id);
    if ("result" in message) request?.resolve(message.result as Record<string, unknown>);
    else if ("error" in message) request?.reject(new Error(message.error.message));
  };
  async function rpc(method: string, params: Record<string, unknown>) {
    const id = ++nextId;
    const reply = Promise.withResolvers<Record<string, unknown>>();
    requests.set(id, reply);
    await client.send({ jsonrpc: "2.0", id, method, params });
    return reply.promise;
  }
  await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: { experimental: { [SPIRIT_ACCESS_KEY]: {} } },
    clientInfo: { name: "test", version: "1.0.0" },
  });
  await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const params = (input: unknown, sessionId: string, approvalToken?: string) => ({
    name: tool.name,
    arguments: input,
    _meta: {
      [SPIRIT_SESSION_KEY]: { sessionId, sessionKind: "default" },
      ...(approvalToken ? { [SPIRIT_ACCESS_KEY]: { approvalToken } } : {}),
    },
  });
  async function preview(input: unknown, sessionId = "s1") {
    const result = await rpc(SPIRIT_ACCESS_RESOLVE_METHOD, {
      ...params(input, sessionId),
      locale: "de",
    });
    assert.ok(typeof result.approvalToken === "string");
    return result.approvalToken;
  }
  return {
    tool,
    state,
    changed,
    getSession,
    getSessionModel,
    validate,
    save,
    preview,
    call: (input: unknown, approvalToken?: string, sessionId = "s1") =>
      rpc("tools/call", params(input, sessionId, approvalToken)),
    async close() {
      await server.close();
      await client.close();
    },
  };
}

test("live connections share the current input contract for execution and approval", async () => {
  const first = await connect();
  const second = await connect(first.tool);
  try {
    await assert.rejects(first.preview(args), /Invalid arguments/);
    first.tool.update([contribution]);
    const approval = await second.preview(args);
    expect(await second.call(args, approval)).toMatchObject({
      structuredContent: { trigger: "Activity (de)" },
    });
    first.tool.update([structuredClone(contribution)]);
    expect(first.changed).toHaveBeenCalledTimes(1);
    expect(second.changed).toHaveBeenCalledTimes(1);
    first.tool.update([]);
    await assert.rejects(second.preview(args), /Invalid arguments/);
    expect(await first.call(args)).toMatchObject({ isError: true });
    expect(await first.call(time)).toMatchObject({ structuredContent: { workspace: "/a" } });
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test("malformed previews fail schema validation before consulting host or provider", async () => {
  const f = await connect();
  try {
    f.tool.update([contribution]);
    for (const input of [
      { ...args, approval_level: "other" },
      { ...args, unknown: 1 },
      { ...args, trigger: { kind, config: { source: 1 } } },
      { ...args, trigger: { kind, config: { source: "work", unknown: true } } },
    ]) {
      await assert.rejects(f.preview(input), /Invalid arguments/);
    }
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.getSessionModel).not.toHaveBeenCalled();
    expect(f.validate).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("approval is bound to the original session, defaults, provider generation and normalized task", async () => {
  const f = await connect();
  try {
    f.tool.update([contribution]);
    const [first, second] = await Promise.all([f.preview(args), f.preview(time, "s2")]);
    expect(f.getSessionModel.mock.calls).toEqual([["s1"], ["s2"]]);
    const initial = { ...f.state };
    for (const key of ["workspaceRoot", "model", "generation", "filter"] as const) {
      f.state[key] = "changed";
      expect(await f.call(args, first)).toMatchObject({ isError: true });
      f.state[key] = initial[key];
    }
    expect(await f.call(args, first, "s2")).toMatchObject({ isError: true });
    expect(await f.call({ ...args, approval_level: "default" }, first)).toMatchObject({
      isError: true,
    });
    expect(await f.call({ ...args, overview: "Different" }, first)).toMatchObject({
      isError: true,
    });
    expect(f.save).not.toHaveBeenCalled();
    expect(await f.call(time, second, "s2")).toMatchObject({
      structuredContent: { workspace: "/a" },
    });
    expect(await f.call(args, first)).toMatchObject({ structuredContent: { workspace: "/a" } });
    f.state.workspaceRoot = "/b";
    expect(await f.call(args)).toMatchObject({ structuredContent: { workspace: "/b" } });
    expect(f.save).toHaveBeenCalledTimes(3);
  } finally {
    await f.close();
  }
});
