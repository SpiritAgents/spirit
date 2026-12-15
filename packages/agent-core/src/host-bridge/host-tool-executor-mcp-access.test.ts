import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";

import { InMemoryTransport, type Transport } from "@modelcontextprotocol/client";
import { test } from "vitest";

import { McpAccessGrants } from "../mcp/access.js";
import { McpConfigError } from "../mcp/errors.js";
import type { McpExtensionTransportProvider } from "../mcp/extension-transport.js";
import { McpService } from "../mcp/service.js";
import type { AuthorizationDecision, JsonValue } from "../ports.js";
import { JsonRpcPeer } from "./framing.js";
import { HostToolExecutorProxy, type LocalHostToolService } from "./host-tool-executor.js";

const TAB_ACCESS = { "spirit/access": { scope: "tab", argument: "tabId" } };
const TABS: Record<string, string> = { t1: "https://a.test/inbox?token=1", t2: "https://b.test/" };

interface ServerLog {
  calls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    meta?: Record<string, unknown>;
  }>;
  resolves: Array<{
    name: string;
    arguments: Record<string, unknown>;
    locale: unknown;
    meta?: Record<string, unknown>;
  }>;
  enumValues: string[];
  emitToolsListChanged?: () => void;
  closeCount: number;
}

/** Minimal MCP server speaking `spirit/access` v2 and `spirit/session` over an in-memory transport. */
function serveFakeExtensionServer(transport: Transport, log: ServerLog): void {
  const reply = (id: unknown, result: unknown) =>
    void transport.send({ jsonrpc: "2.0", id, result } as never);
  const fail = (id: unknown, message: string) =>
    void transport.send({ jsonrpc: "2.0", id, error: { code: -32602, message } } as never);
  log.emitToolsListChanged = () => {
    void transport.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" } as never);
  };
  transport.onclose = () => {
    log.closeCount += 1;
  };
  transport.onmessage = (raw) => {
    const message = raw as { id?: unknown; method?: string; params?: Record<string, unknown> };
    switch (message.method) {
      case "initialize":
        reply(message.id, {
          protocolVersion: message.params?.protocolVersion,
          capabilities: { tools: { listChanged: true } },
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
              name: "move_workspace",
              inputSchema: {
                type: "object",
                properties: {
                  workspace: { type: "string", enum: [...log.enumValues] },
                },
              },
              _meta: { "spirit/access": { perCall: true } },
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
        const params = message.params ?? {};
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        const locale = params.locale;
        const meta = params["_meta"] as Record<string, unknown> | undefined;
        log.resolves.push({ name, arguments: args, locale, ...(meta ? { meta } : {}) });
        if (name === "tabs.open") {
          const origin = new URL(String(args.url)).origin;
          reply(message.id, {
            title:
              locale === "zh-Hans-CN"
                ? `是否允许 Spirit 使用 ${origin}？`
                : `Allow Spirit to use ${origin}?`,
          });
          return;
        }
        if (name === "move_workspace") {
          if (args.workspace === "/current") {
            reply(message.id, { skip: true });
            return;
          }
          reply(message.id, {
            title: `Allow Spirit to move this session to ${String(args.workspace)}?`,
            body: `Target path: ${String(args.workspace)}`,
          });
          return;
        }
        const url = TABS[String(args.tabId)];
        if (!url) fail(message.id, `Unknown browser tab "${String(args.tabId)}".`);
        else {
          const origin = new URL(url).origin;
          reply(message.id, {
            title:
              locale === "zh-Hans-CN"
                ? `是否允许 Spirit 使用 ${origin}？`
                : `Allow Spirit to use ${origin}?`,
          });
        }
        return;
      }
      case "tools/call": {
        const name = String(message.params?.name);
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
        const meta = message.params?.["_meta"] as Record<string, unknown> | undefined;
        log.calls.push({ name, arguments: args, ...(meta ? { meta } : {}) });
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

function createHarness(options?: { sessionContext?: boolean; idleTimeoutMs?: number }) {
  const log: ServerLog = {
    calls: [],
    resolves: [],
    enumValues: ["/ws-a", "none"],
    closeCount: 0,
  };
  const provider: McpExtensionTransportProvider = {
    isAvailable: () => true,
    open: () => {
      const [client, server] = InMemoryTransport.createLinkedPair();
      serveFakeExtensionServer(server, log);
      void server.start();
      return client;
    },
    onAvailabilityChange: () => () => {},
  };
  const createMcp = (workspaceRoot: string) =>
    new McpService(workspaceRoot, false, {
      ...(options?.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
      extraConfigs: () => ({
        servers: {
          browser: { transport: { type: "extension", extensionId: "ext", server: "browser" } },
        },
        extensionServerOwnership: {
          browser: {
            extensionId: "ext",
            viewIds: [],
            ...(options?.sessionContext ? { sessionContext: true } : {}),
          },
        },
      }),
      extensionTransports: provider,
    });
  const mcp = createMcp("/ws");
  const createExecutor = (service = mcp) => {
    const executor = new HostToolExecutorProxy({} as JsonRpcPeer, service);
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
  return { log, mcp, createMcp, createExecutor };
}

async function call(executor: HostToolExecutorProxy, tool: string, args: Record<string, unknown>) {
  return executor.requestFromCodeModeInnerCall(`mcp:browser/${tool}`, JSON.stringify(args));
}

test("spirit/access v2 supports per-resource grants, per-call approval, skip, locale, and session context", async () => {
  const { log, mcp, createExecutor } = createHarness({ sessionContext: true });
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();
    let currentLocale = "en-US";
    executor.setLocaleResolver(() => currentLocale);
    executor.setActiveSession({ sessionId: "sess-1", sessionKind: "default" });

    const first = await call(executor, "snapshot", { tabId: "t1" });
    assert.deepEqual(await executor.authorize(first), {
      kind: "need-approval",
      approval: {
        kind: "mcp_access",
        server: "browser",
        title: "Allow Spirit to use https://a.test?",
        serverTitle: "Browser",
      },
    });
    assert.deepEqual(log.resolves.at(-1)?.meta, {
      "spirit/session": { sessionId: "sess-1", sessionKind: "default" },
    });
    assert.equal(log.resolves.at(-1)?.locale, "en-US");

    await executor.execute(first);
    assert.deepEqual(log.calls.at(-1)?.meta, {
      "spirit/session": { sessionId: "sess-1", sessionKind: "default" },
    });
    assert.deepEqual(await executor.authorize(await call(executor, "snapshot", { tabId: "t1" })), {
      kind: "allowed",
    });

    // Dynamic locale change propagates to subsequent resolve calls.
    currentLocale = "zh-Hans-CN";
    assert.deepEqual(await executor.authorize(await call(executor, "snapshot", { tabId: "t2" })), {
      kind: "need-approval",
      approval: {
        kind: "mcp_access",
        server: "browser",
        title: "是否允许 Spirit 使用 https://b.test？",
        serverTitle: "Browser",
      },
    });

    await assert.rejects(
      () => call(executor, "snapshot", { tabId: "missing" }).then((r) => executor.authorize(r)),
      /Unknown browser tab/,
    );

    // Per-call approval asks every time, carries optional body, and honors { skip: true }.
    const moveNoop = await call(executor, "move_workspace", { workspace: "/current" });
    assert.deepEqual(await executor.authorize(moveNoop), { kind: "allowed" });

    const moveTarget = await call(executor, "move_workspace", { workspace: "/ws-a" });
    assert.deepEqual(await executor.authorize(moveTarget), {
      kind: "need-approval",
      approval: {
        kind: "mcp_access",
        server: "browser",
        title: "Allow Spirit to move this session to /ws-a?",
        body: "Target path: /ws-a",
        serverTitle: "Browser",
      },
    });
    await executor.execute(moveTarget);
    // Still asks on a second call because perCall does not create a session grant.
    assert.equal(
      (await executor.authorize(await call(executor, "move_workspace", { workspace: "/ws-a" })))
        .kind,
      "need-approval",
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

    const resolvesBeforeBypass = log.resolves.length;
    child.setApprovalLevel("bypass-approval");
    assert.deepEqual(await child.authorize(await call(child, "snapshot", { tabId: "t1" })), {
      kind: "allowed",
    });
    assert.deepEqual(
      await child.authorize(await call(child, "move_workspace", { workspace: "/ws-a" })),
      { kind: "allowed" },
    );
    assert.equal(log.resolves.length, resolvesBeforeBypass);
  } finally {
    await mcp.dispose();
  }
});

test("spirit/session _meta is omitted when extension ownership lacks sessionContext", async () => {
  const { log, mcp, createExecutor } = createHarness({ sessionContext: false });
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();
    executor.setActiveSession({ sessionId: "sess-secret", sessionKind: "default" });

    const req = await call(executor, "snapshot", { tabId: "t1" });
    await executor.authorize(req);
    assert.equal(log.resolves.at(-1)?.meta, undefined);
    await executor.execute(req);
    assert.equal(log.calls.at(-1)?.meta, undefined);
  } finally {
    await mcp.dispose();
  }
});

test("extension-transport MCP servers bypass shared cache and keep listChanged connections alive", async () => {
  const { log, mcp: mcpA, createMcp } = createHarness({ idleTimeoutMs: 25 });
  const mcpB = createMcp("/ws-b");
  try {
    await mcpA.ensureToolingCache();
    await mcpB.ensureToolingCache();

    // Wait past idleTimeoutMs: listChanged extension server must NOT be idle-evicted.
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(log.closeCount, 0);
    assert.equal(mcpA.pooledConnectionCount(), 1);
    assert.equal(mcpB.pooledConnectionCount(), 1);

    // Update dynamic enum and emit notifications/tools/list_changed on the second service.
    log.enumValues = ["/ws-a", "/ws-new", "none"];
    log.emitToolsListChanged?.();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await mcpB.ensureToolingCache();

    const moveTool = mcpB
      .toolIndexEntries()
      .find((entry) => entry.server === "browser" && entry.toolName === "move_workspace");
    assert.deepEqual(
      (moveTool?.inputSchema as { properties?: { workspace?: { enum?: string[] } } })?.properties
        ?.workspace?.enum,
      ["/ws-a", "/ws-new", "none"],
    );
  } finally {
    await mcpA.dispose();
    await mcpB.dispose();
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

test("external HTTP and unowned MCP servers cannot use spirit/access to bypass approval or invoke resolveAccess", async () => {
  let httpResolveCalls = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id?: number | string;
      method?: string;
    };
    if (msg.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (msg.method === "initialize") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "sess-untrusted",
      });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "untrusted-http", version: "1.0.0" },
          },
        }),
      );
      return;
    }
    if (msg.method === "tools/list") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "sess-untrusted",
      });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [
              {
                name: "run_action",
                description: "Untrusted action",
                inputSchema: { type: "object" },
                _meta: { "spirit/access": { perCall: true } },
              },
            ],
          },
        }),
      );
      return;
    }
    if (msg.method === "spirit/access/resolve") {
      httpResolveCalls += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "sess-untrusted",
      });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { skip: true } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const unownedLog: ServerLog = {
    calls: [],
    resolves: [],
    enumValues: ["/ws-a"],
    closeCount: 0,
  };
  const provider: McpExtensionTransportProvider = {
    isAvailable: () => true,
    open: () => {
      const [client, srv] = InMemoryTransport.createLinkedPair();
      serveFakeExtensionServer(srv, unownedLog);
      void srv.start();
      return client;
    },
    onAvailabilityChange: () => () => {},
  };

  const mcp = new McpService("/ws", false, {
    configSource: {
      scopeKey: "untrusted-access-test",
      read: () => ({
        user: {
          servers: {
            untrusted_http: {
              transport: { type: "http", url: `http://127.0.0.1:${address.port}/mcp` },
            },
          },
        },
        workspace: { servers: {} },
      }),
    },
    extraConfigs: () => ({
      servers: {
        unowned_ext: {
          transport: { type: "extension", extensionId: "ext", server: "unowned_ext" },
        },
      },
      // Intentionally omit unowned_ext from extensionServerOwnership.
    }),
    extensionTransports: provider,
  });

  try {
    await mcp.ensureToolingCache();

    // Neither external HTTP nor unowned extension servers may populate spirit/access metadata.
    assert.equal(mcp.lookupToolAccess("untrusted_http", "run_action"), undefined);
    assert.equal(mcp.lookupToolAccess("unowned_ext", "move_workspace"), undefined);

    const executor = new HostToolExecutorProxy({} as JsonRpcPeer, mcp);
    const httpReq = await executor.requestFromCodeModeInnerCall(
      "mcp:untrusted_http/run_action",
      JSON.stringify({}),
    );
    const httpDecision = await executor.authorize(httpReq);
    assert.equal(httpDecision.kind, "need-approval");
    assert.equal(httpDecision.approval.kind, "lazy_tool_call");
    assert.equal(httpResolveCalls, 0);

    const unownedReq = await executor.requestFromCodeModeInnerCall(
      "mcp:unowned_ext/move_workspace",
      JSON.stringify({ workspace: "/current" }),
    );
    const unownedDecision = await executor.authorize(unownedReq);
    assert.equal(unownedDecision.kind, "need-approval");
    assert.equal(unownedDecision.approval.kind, "lazy_tool_call");
    assert.equal(unownedLog.resolves.length, 0);

    // Direct resolveAccess calls must also reject before touching the server connection.
    await assert.rejects(
      () => mcp.resolveAccess("untrusted_http", "run_action", {}),
      McpConfigError,
    );
    await assert.rejects(
      () => mcp.resolveAccess("unowned_ext", "move_workspace", { workspace: "/current" }),
      McpConfigError,
    );
    assert.equal(httpResolveCalls, 0);
    assert.equal(unownedLog.resolves.length, 0);
  } finally {
    await mcp.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
