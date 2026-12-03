import assert from "node:assert/strict";
import path from "node:path";

import { InMemoryTransport, type Transport } from "@modelcontextprotocol/client";
import { test } from "vitest";

import { McpAccessGrants } from "../mcp/access.js";
import type { McpExtensionTransportProvider } from "../mcp/extension-transport.js";
import { McpService } from "../mcp/service.js";
import type { AuthorizationDecision, JsonValue } from "../ports.js";
import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy, type LocalHostToolService } from "./host-tool-executor.js";

const TAB_ACCESS = { "spirit/access": { scope: "tab", argument: "tabId" } };
const TABS: Record<string, string> = { t1: "https://a.test/inbox?token=1", t2: "https://b.test/" };

interface ServerLog {
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  resolves: number;
}

/** Minimal MCP server speaking `spirit/access` over an in-memory transport. */
function serveFakeBrowser(transport: Transport, log: ServerLog): void {
  const reply = (id: unknown, result: unknown) =>
    void transport.send({ jsonrpc: "2.0", id, result } as never);
  const fail = (id: unknown, message: string) =>
    void transport.send({ jsonrpc: "2.0", id, error: { code: -32602, message } } as never);
  transport.onmessage = (raw) => {
    const message = raw as { id?: unknown; method?: string; params?: Record<string, unknown> };
    switch (message.method) {
      case "initialize":
        reply(message.id, {
          protocolVersion: message.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fake-browser", version: "1.0.0", title: "Browser" },
        });
        return;
      case "tools/list":
        reply(message.id, {
          tools: [
            {
              name: "tabs.list",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true, openWorldHint: false },
            },
            { name: "snapshot", inputSchema: { type: "object" }, _meta: TAB_ACCESS },
            {
              name: "tabs.open",
              inputSchema: { type: "object" },
              _meta: { "spirit/access": { scope: "tab", creates: true } },
            },
            {
              name: "files.upload",
              inputSchema: { type: "object" },
              _meta: {
                "spirit/access": {
                  ...TAB_ACCESS["spirit/access"],
                  paths: [{ argument: "paths", access: "read" }],
                },
              },
            },
          ],
        });
        return;
      case "spirit/access/resolve": {
        log.resolves += 1;
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
        if (message.params?.name === "tabs.open") {
          reply(message.id, { subject: new URL(String(args.url)).origin });
          return;
        }
        const url = TABS[String(args.tabId)];
        if (!url) fail(message.id, `Unknown browser tab "${String(args.tabId)}".`);
        else reply(message.id, { subject: new URL(url).origin });
        return;
      }
      case "tools/call": {
        const name = String(message.params?.name);
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
        log.calls.push({ name, arguments: args });
        reply(message.id, {
          content: [{ type: "text", text: "ok" }],
          ...(name === "tabs.open" ? { _meta: { "spirit/access": { granted: ["t3"] } } } : {}),
        });
        return;
      }
      default:
        if (message.id !== undefined) reply(message.id, {});
    }
  };
}

function createHarness() {
  const log: ServerLog = { calls: [], resolves: 0 };
  const provider: McpExtensionTransportProvider = {
    isAvailable: () => true,
    open: () => {
      const [client, server] = InMemoryTransport.createLinkedPair();
      serveFakeBrowser(server, log);
      void server.start();
      return client;
    },
    onAvailabilityChange: () => () => {},
  };
  const mcp = new McpService("/ws", false, {
    extraConfigs: () => ({
      servers: {
        browser: { transport: { type: "extension", extensionId: "ext", server: "browser" } },
      },
    }),
    extensionTransports: provider,
  });
  const createExecutor = () => {
    const executor = new HostToolExecutorProxy({} as JsonRpcPeer, mcp);
    executor.setLocalHostService({
      toolDefinitionEnvironment: () => ({
        shellDisplayName: "shell",
        commandParameterDescription: "",
      }),
      resolveReadFilePath: async (input: string) => path.posix.resolve("/ws", input),
      authorize: async (request: JsonValue): Promise<AuthorizationDecision> => {
        const target = String((request as { path?: string }).path);
        return target.startsWith("/outside")
          ? {
              kind: "need-approval",
              approval: { kind: "read_path", operation: "read_file", path: target },
            }
          : { kind: "allowed" };
      },
    } as unknown as LocalHostToolService);
    return executor;
  };
  return { log, mcp, createExecutor };
}

async function call(executor: HostToolExecutorProxy, tool: string, args: Record<string, unknown>) {
  return executor.requestFromCodeModeInnerCall(`mcp:browser/${tool}`, JSON.stringify(args));
}

test("spirit/access asks once per resource and shares grants across a session tree", async () => {
  const { log, mcp, createExecutor } = createHarness();
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();

    const first = await call(executor, "snapshot", { tabId: "t1" });
    assert.deepEqual(await executor.authorize(first), {
      kind: "need-approval",
      approval: {
        kind: "mcp_access",
        server: "browser",
        subject: "https://a.test",
        serverTitle: "Browser",
      },
    });
    await executor.execute(first);
    assert.deepEqual(await executor.authorize(await call(executor, "snapshot", { tabId: "t1" })), {
      kind: "allowed",
    });
    assert.equal(
      (await executor.authorize(await call(executor, "snapshot", { tabId: "t2" }))).kind,
      "need-approval",
    );
    await assert.rejects(
      () => call(executor, "snapshot", { tabId: "missing" }).then((r) => executor.authorize(r)),
      /Unknown browser tab/,
    );

    // A created resource is granted from the result's _meta.
    const open = await call(executor, "tabs.open", { url: "https://c.test/x" });
    const openDecision = await executor.authorize(open);
    assert.equal(openDecision.kind === "need-approval" && openDecision.approval.kind, "mcp_access");
    await executor.execute(open);
    assert.deepEqual(await executor.authorize(await call(executor, "snapshot", { tabId: "t3" })), {
      kind: "allowed",
    });

    // Tools without access declarations keep annotation-based approval.
    assert.deepEqual(await executor.authorize(await call(executor, "tabs.list", {})), {
      kind: "allowed",
    });

    // A subagent sharing the grants does not ask again.
    const shared = new McpAccessGrants();
    executor.setMcpAccessGrants(shared);
    const parentCall = await call(executor, "snapshot", { tabId: "t2" });
    await executor.execute(parentCall);
    const child = createExecutor();
    child.setMcpAccessGrants(shared);
    assert.deepEqual(await child.authorize(await call(child, "snapshot", { tabId: "t2" })), {
      kind: "allowed",
    });

    const resolvesBeforeBypass = log.resolves;
    child.setApprovalLevel("bypass-approval");
    assert.deepEqual(await child.authorize(await call(child, "snapshot", { tabId: "t1" })), {
      kind: "allowed",
    });
    assert.equal(log.resolves, resolvesBeforeBypass);
  } finally {
    await mcp.dispose();
  }
});

test("spirit/access path arguments use read permissions and forward canonical paths", async () => {
  const { log, mcp, createExecutor } = createHarness();
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();
    await executor.execute(await call(executor, "snapshot", { tabId: "t1" }));

    const inside = await call(executor, "files.upload", { tabId: "t1", paths: ["a.txt"] });
    assert.deepEqual(await executor.authorize(inside), { kind: "allowed" });
    await executor.execute(inside);
    assert.deepEqual(log.calls.at(-1)?.arguments.paths, ["/ws/a.txt"]);

    const outside = await call(executor, "files.upload", { tabId: "t1", paths: ["/outside/k"] });
    const decision = await executor.authorize(outside);
    assert.equal(decision.kind === "need-approval" && decision.approval.kind, "read_path");

    const both = await call(executor, "files.upload", { tabId: "t2", paths: ["/outside/k"] });
    const refused = await executor.authorize(both);
    assert.equal(refused.kind, "denied");
  } finally {
    await mcp.dispose();
  }
});
