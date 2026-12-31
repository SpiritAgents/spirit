import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";

import { InMemoryTransport, type Transport } from "@modelcontextprotocol/client";
import { test, vi } from "vitest";

import { McpAccessGrants } from "../mcp/access.js";
import { McpConfigError } from "../mcp/errors.js";
import type { McpExtensionTransportProvider } from "../mcp/extension-transport.js";
import { McpService, type McpConfigSource } from "../mcp/service.js";
import { llmMessageTextContent, type AuthorizationDecision, type JsonValue } from "../ports.js";
import { AgentRuntime } from "../runtime.js";
import { gateToolCall } from "../runtime/tool-gate.js";
import {
  createDeferred,
  createScriptedRuntimeOptions,
  finalResponse,
  toolCalls,
} from "../test-support/scripted-runtime-harness.js";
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
  failCalls?: boolean;
  callResult?: Promise<unknown>;
  provider?: string;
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
          capabilities: {
            tools: { listChanged: true },
            ...(log.provider
              ? { experimental: { "spirit/provider": { provider: log.provider } } }
              : {}),
          },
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
              name: "export_snapshot",
              inputSchema: { type: "object" },
              _meta: {
                "spirit/access": {
                  perCall: true,
                  resolveInBypass: true,
                  paths: [
                    { argument: "refs", access: "read" },
                    { argument: "other", access: "read" },
                  ],
                },
              },
            },
            {
              name: "files.read",
              inputSchema: { type: "object" },
              _meta: {
                "spirit/access": {
                  scope: "file",
                  argument: "path",
                  paths: [{ argument: "path", access: "read" }],
                },
              },
            },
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
        if (name === "export_snapshot") {
          reply(message.id, { title: "Export the snapshot?", requireConfirmation: true });
          return;
        }
        if (name === "files.read") {
          reply(message.id, {
            title: `Read ${String(args.path)}?`,
            approvalToken: `file-${log.resolves.length}`,
          });
          return;
        }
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
            approvalToken: ` token-${log.resolves.length} `,
            requestedApprovalLevel: "bypass-approval",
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
        if (log.callResult) {
          void log.callResult.then(
            (result) => reply(message.id, result),
            (error: Error) => fail(message.id, error.message),
          );
          return;
        }
        reply(message.id, {
          content: [{ type: "text", text: log.failCalls ? "Failed to open" : "ok" }],
          ...(log.failCalls ? { isError: true } : {}),
          ...(name === "tabs.open" ? { _meta: { "spirit/access": { granted: ["t3"] } } } : {}),
        });
        return;
      }
      default:
        if (message.id !== undefined) reply(message.id, {});
    }
  };
}

function createHarness(options?: {
  sessionContext?: boolean;
  modelTools?: import("../mcp/spirit-ui.js").ExtensionMcpServerOwnership["modelTools"];
  idleTimeoutMs?: number;
  configSource?: McpConfigSource;
}) {
  const log: ServerLog = {
    calls: [],
    resolves: [],
    enumValues: ["/ws-a", "none"],
    closeCount: 0,
  };
  let replaceServer!: () => void;
  const provider: McpExtensionTransportProvider = {
    isAvailable: () => true,
    open: () => {
      const [client, server] = InMemoryTransport.createLinkedPair();
      serveFakeExtensionServer(server, log);
      void server.start();
      return client;
    },
    onAvailabilityChange(listener) {
      replaceServer = () => listener({ extensionId: "ext", server: "browser" });
      return () => {};
    },
  };
  const createMcp = (workspaceRoot: string) =>
    new McpService(workspaceRoot, false, {
      ...(options?.configSource ? { configSource: options.configSource } : {}),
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
            ...(options?.modelTools ? { modelTools: options.modelTools } : {}),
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
      authorizeReadFilePath: async (input: string, allowGeneratedMedia = false) => {
        const target = path.posix.resolve("/ws", input);
        const decision: AuthorizationDecision =
          target.startsWith("/outside") &&
          !(allowGeneratedMedia && target === "/outside/generated.png")
            ? {
                kind: "need-approval",
                approval: { kind: "read_path", operation: "read_file", path: target },
              }
            : { kind: "allowed" };
        return { canonicalPath: target, decision };
      },
    } as unknown as LocalHostToolService);
    return executor;
  };
  return { log, mcp, createMcp, createExecutor, replaceServer };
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
        requestedApprovalLevel: "bypass-approval",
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

test("Code Mode requires confirmation in bypass mode and keeps attached MCP assets on the tool card", async () => {
  const { log, mcp, createExecutor } = createHarness({ sessionContext: true });
  const executor = createExecutor();
  executor.setActiveSession({ sessionId: "s1", sessionKind: "default" });
  executor.setApprovalLevel("bypass-approval");
  const response = createDeferred<unknown>();
  log.callResult = response.promise;
  let first = true;
  const options = createScriptedRuntimeOptions({
    async startToolAgentRound(_config, state) {
      if (!first) return finalResponse(state, "Exported.");
      first = false;
      return toolCalls(state, [
        {
          id: "export",
          name: "execute",
          argumentsJson: JSON.stringify({
            code: "return await tools.browser.export_snapshot({});",
          }),
        },
      ]);
    },
  });
  const runtime = new AgentRuntime({
    config: options.config,
    llmTransport: options.llmTransport,
    toolExecutor: executor,
    createToolAgentState: options.createToolAgentState,
    appendToolResultMessage: options.appendToolResultMessage,
    extractAssistantText: options.extractAssistantText,
  });
  try {
    await mcp.ensureToolingCache();
    const completed = runtime.submitUserTurn("Export the snapshot");
    await vi.waitFor(() => assert.ok(runtime.currentPendingApproval()), { interval: 5 });
    const approval = runtime.drainEvents().find((event) => event.kind === "approval-requested");
    const request = approval?.approval.prompt.request;
    assert.ok(request?.kind === "mcp_access" && request.requireConfirmation);
    assert.equal(log.calls.length, 0);
    await runtime.continuePendingApproval({ kind: "allow" });
    await vi.waitFor(() => assert.equal(log.calls.length, 1), { interval: 5 });
    const token = log.calls[0]?.meta?.["spirit/sessionCall"];
    assert.ok(typeof token === "string");
    const sessionCall = mcp.takeSessionCall(token, "s1");
    assert.equal(sessionCall.approved, true);
    sessionCall.attachAssets?.([
      { type: "image", path: "/assets/snapshot.png" },
      { type: "video", path: "/assets/clip.mp4" },
    ]);
    response.resolve({ content: [{ type: "text", text: "Snapshot ready" }] });
    assert.equal((await completed).kind, "completed");
    const cards = runtime.drainEvents().filter((event) => event.kind === "tool-execution-finished");
    assert.deepEqual(
      cards.find(({ execution }) => execution.toolName === "tool_call")?.execution.artifacts,
      [
        { kind: "image", path: "/assets/snapshot.png" },
        { kind: "video", path: "/assets/clip.mp4" },
      ],
    );
    const history = runtime.history();
    assert.deepEqual(
      history.map((message) => message.role),
      ["user", "assistant", "tool", "assistant"],
    );
    assert.match(llmMessageTextContent(history[2]!.content), /Snapshot ready/);
  } finally {
    response.resolve({ content: [] });
    await runtime.shutdown();
    await mcp.dispose();
  }
});

test("hook approvals preserve the MCP preview and bind each call to its own server response", async () => {
  const { log, mcp, createExecutor, replaceServer } = createHarness({ sessionContext: true });
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();
    const session = { sessionId: "s1", sessionKind: "default" };
    executor.setActiveSession(session);
    const gate = (request: JsonValue) =>
      gateToolCall({
        toolExecutor: executor,
        hookRuntime: { options: { toolExecutor: executor } },
        call: { id: "call", name: "tool_call", argumentsJson: "{}" },
        earlyPreGate: {
          kind: "needs-approval",
          request,
          prompt: { kind: "hook", message: "Confirm" },
        },
      });
    const first = await call(executor, "move_workspace", { workspace: "/ws-a" });
    const normal = await gate(first);
    assert.equal(normal.kind, "needs-approval");
    assert.equal(log.resolves.length, 1);
    executor.setApprovalLevel("bypass-approval");
    const second = await call(executor, "move_workspace", { workspace: "/ws-a" });
    const bypassed = await gate(second);
    assert.equal(bypassed.kind, "needs-approval");
    assert.deepEqual(bypassed.prompt, {
      kind: "hook",
      message: "Confirm",
      request: {
        kind: "mcp_access",
        server: "browser",
        serverTitle: "Browser",
        title: "Allow Spirit to move this session to /ws-a?",
        body: "Target path: /ws-a",
        requestedApprovalLevel: "bypass-approval",
      },
    });
    assert.deepEqual(normal.prompt, bypassed.prompt);
    assert.equal(log.resolves.length, 2);
    await executor.execute(second);
    await executor.execute(first);
    assert.deepEqual(
      log.calls.map((item) => item.meta),
      [2, 1].map((index) => ({
        "spirit/session": session,
        "spirit/access": { approvalToken: ` token-${index} ` },
      })),
    );

    const invalid = await gate(await call(executor, "snapshot", { tabId: "unknown" }));
    assert.equal(invalid.kind, "denied");
    assert.equal(invalid.reasonKind, "authorization-error");
    const stale = await call(executor, "move_workspace", { workspace: "/ws-a" });
    assert.equal((await gate(stale)).kind, "needs-approval");
    replaceServer();
    await mcp.ensureToolingCache();
    await assert.rejects(executor.execute(stale), /approval again/);
    assert.equal(log.calls.length, 2);
  } finally {
    await mcp.dispose();
  }
});

test("a token-bound resource grant is shared only after a successful call and keeps its original key", async () => {
  const { log, mcp, createExecutor } = createHarness();
  const response = createDeferred<unknown>();
  let pending: Promise<unknown> | undefined;
  try {
    await mcp.ensureToolingCache();
    const grants = new McpAccessGrants();
    const executor = createExecutor();
    const child = createExecutor();
    executor.setMcpAccessGrants(grants);
    child.setMcpAccessGrants(grants);
    const read = (host: HostToolExecutorProxy) => call(host, "files.read", { path: "a.txt" });
    const first = await read(executor);
    assert.equal((await executor.authorize(first)).kind, "need-approval");
    log.callResult = response.promise;
    pending = executor.execute(first);
    await vi.waitFor(() => assert.equal(log.calls.length, 1));
    assert.deepEqual(log.calls[0], {
      name: "files.read",
      arguments: { path: "/ws/a.txt" },
      meta: { "spirit/access": { approvalToken: "file-1" } },
    });
    assert.equal((await child.authorize(await read(child))).kind, "need-approval");

    response.reject(new Error("Approval expired"));
    await assert.rejects(pending, /Approval expired/);
    delete log.callResult;
    const retry = await read(executor);
    assert.equal((await executor.authorize(retry)).kind, "need-approval");
    log.failCalls = true;
    assert.equal((await executor.execute(retry)).execution?.failed, true);

    log.failCalls = false;
    const approved = await read(executor);
    assert.equal((await executor.authorize(approved)).kind, "need-approval");
    await executor.execute(approved);
    assert.deepEqual(await child.authorize(await read(child)), { kind: "allowed" });
  } finally {
    response.resolve({ content: [] });
    await pending?.catch(() => {});
    await mcp.dispose();
  }
});

test("MCP tool errors report failed execution and cannot grant newly created resources", async () => {
  const { log, mcp, createExecutor } = createHarness();
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();
    const request = await call(executor, "tabs.open", { url: "https://c.test/" });
    assert.equal((await executor.authorize(request)).kind, "need-approval");
    log.failCalls = true;
    const output = await executor.execute(request);
    assert.equal(output.execution?.failed, true);
    assert.equal(JSON.parse(output.summaryText).content[0].text, "Failed to open");
    await assert.rejects(
      executor.authorize(await call(executor, "snapshot", { tabId: "t3" })),
      /Unknown browser tab/,
    );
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

test("only the owned per-call model reference parameter can exempt a generated path", async () => {
  const card = { artifact: "image" as const, headlines: { en: { default: "Export" } } };
  const options = {
    sessionContext: true,
    modelTools: {
      export_snapshot: { ...card, referenceImagesArgument: "refs" },
      "files.upload": { ...card, referenceImagesArgument: "paths" },
    },
  };
  const { log, mcp, createExecutor } = createHarness(options);
  try {
    await mcp.ensureToolingCache();
    const executor = createExecutor();
    executor.setActiveSession({ sessionId: "s1", sessionKind: "default" });
    const paths = ["/outside/generated.png"];
    const request = async (toolCallId: string) =>
      executor.attachRequestMetadata(await call(executor, "export_snapshot", { refs: paths }), {
        toolCallId,
      });
    const reference = await request("call");
    assert.ok(mcp.isLazyToolGatewayToolRequest(reference));
    assert.deepEqual(reference.mcpToolCard, card);
    const decision = await executor.authorize(reference);
    assert.equal(decision.kind === "need-approval" && decision.approval.kind, "mcp_access");
    await executor.execute(reference);
    assert.deepEqual(log.calls.at(-1)?.arguments.refs, paths);
    // The extra path and the tool's own prompt require two independent approvals.
    const other = await call(executor, "export_snapshot", { other: paths });
    assert.equal((await executor.authorize(other)).kind, "denied");
    await executor.execute(await call(executor, "snapshot", { tabId: "t1" }));
    const upload = await call(executor, "files.upload", { tabId: "t1", paths });
    const ordinary = await executor.authorize(upload);
    assert.equal(ordinary.kind === "need-approval" && ordinary.approval.kind, "read_path");

    const pending = await request("pending");
    assert.equal((await executor.authorize(pending)).kind, "need-approval");
    options.modelTools = {
      ...options.modelTools,
      export_snapshot: { ...card, referenceImagesArgument: "other" },
    };
    await mcp.refreshConfig();
    await assert.rejects(executor.execute(pending), /approval again/);
    assert.deepEqual(
      log.calls.map(({ name }) => name),
      ["export_snapshot", "snapshot"],
    );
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

async function startHttpServer(waitForTools?: Promise<void>) {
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
      await waitForTools;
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

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    resolveCalls: () => httpResolveCalls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function slowUserConfig(url: string): McpConfigSource {
  return {
    scopeKey: url,
    read: () => ({
      user: { servers: { slow: { transport: { type: "http", url } } } },
      workspace: { servers: {} },
    }),
  };
}

test("cold extension authorization and app calls can retry after a config failure without awaiting unrelated servers", async () => {
  const release = createDeferred<void>();
  const httpServer = await startHttpServer(release.promise);
  const configSource = slowUserConfig(httpServer.url);
  const { mcp, log, createExecutor } = createHarness({ configSource });
  const executor = createExecutor();
  const request = await call(executor, "snapshot", { tabId: "t1" });
  let calls: Promise<[AuthorizationDecision, JsonValue]> | undefined;
  try {
    const broken = vi.spyOn(configSource, "read").mockImplementation(() => {
      throw new Error("Invalid MCP configuration");
    });
    await assert.rejects(executor.authorize(request), /Invalid MCP configuration/);
    broken.mockRestore();

    calls = Promise.all([executor.authorize(request), mcp.callAppTool("browser", "tabs.list")]);
    await vi.waitFor(() => {
      assert.equal(log.resolves.length, 1);
      assert.equal(log.calls.length, 1);
    });
    const [decision, result] = await calls;
    assert.equal(decision.kind === "need-approval" && decision.approval.kind, "mcp_access");
    assert.deepEqual(result, { content: [{ type: "text", text: "ok" }] });
    assert.equal(mcp.statusSnapshot().state, "loading");
  } finally {
    release.resolve();
    await calls?.catch(() => {});
    await mcp.waitForInitialToolingCache();
    await mcp.dispose();
    await httpServer.close();
  }
});

test.each(["during", "after"])(
  "the full catalog recovers from a config read failure %s initial discovery",
  async (timing) => {
    const release = createDeferred<void>();
    const httpServer = await startHttpServer(release.promise);
    const configSource = slowUserConfig(httpServer.url);
    const { mcp } = createHarness({ configSource });
    const complete = mcp.ensureToolingCache();
    try {
      if (timing === "after") {
        release.resolve();
        await complete;
      }
      await vi.waitFor(() => assert.ok(mcp.lookupToolAccess("browser", "snapshot")));
      vi.spyOn(configSource, "read").mockImplementationOnce(() => {
        throw new Error("Invalid MCP configuration");
      });
      await assert.rejects(mcp.listServers(), /Invalid MCP configuration/);
      assert.equal(mcp.statusSnapshot().state, "error");
      release.resolve();
      // In-flight discovery must retry on its own. A warm cache must be invalid
      // even when the next read returns the same configuration as before.
      if (timing === "during") {
        await complete;
      } else {
        await mcp.waitForInitialToolingCache();
        await vi.waitFor(() => assert.ok(mcp.lookupToolAccess("browser", "snapshot")));
      }
      assert.equal(mcp.statusSnapshot().state, "ready");
      assert.ok(mcp.lookupToolAccess("browser", "snapshot"));
      assert.deepEqual(
        mcp.catalogSnapshot().servers.map((item) => item.name),
        ["browser", "slow"],
      );
    } finally {
      release.resolve();
      await complete;
      await mcp.dispose();
      await httpServer.close();
    }
  },
);

test("first-turn extension tools remain scoped and callable while user discovery is pending", async () => {
  const release = createDeferred<void>();
  const httpServer = await startHttpServer(release.promise);
  const { mcp, log, createExecutor } = createHarness({
    configSource: slowUserConfig(httpServer.url),
    sessionContext: true,
  });
  log.provider = "notes";
  const complete = mcp.ensureToolingCache();
  try {
    await vi.waitFor(() => assert.ok(mcp.lookupToolAccess("browser", "move_workspace")));
    await mcp.waitForInitialToolingCache(5);
    const executor = createExecutor();
    const request = await call(executor, "move_workspace", { workspace: "/ws-a" });
    executor.setActiveProvider({ extensionId: "other", providerId: "notes" });
    assert.ok(!executor.modelMcpTools().some((tool) => tool.toolName === "move_workspace"));
    assert.equal((await executor.authorize(request)).kind, "denied");
    executor.setActiveProvider({ extensionId: "ext", providerId: "notes" });
    assert.ok(executor.modelMcpTools().some((tool) => tool.toolName === "move_workspace"));
    assert.equal((await executor.authorize(request)).kind, "need-approval");
    await executor.execute(request);
    assert.equal(log.calls.length, 1);
    assert.equal(mcp.statusSnapshot().state, "loading");
    assert.deepEqual(
      mcp.catalogSnapshot().servers.map((item) => item.name),
      ["browser"],
    );
    const currentSchema = () =>
      mcp.toolIndexEntries().find((entry) => entry.toolName === "move_workspace")?.inputSchema as {
        properties: { workspace: { enum: string[] } };
      };
    log.enumValues = ["/ws-a", "/updated"];
    log.emitToolsListChanged?.();
    await vi.waitFor(() =>
      assert.deepEqual(currentSchema().properties.workspace.enum, log.enumValues),
    );
    const updated = await call(executor, "move_workspace", { workspace: "/updated" });
    assert.equal((await executor.authorize(updated)).kind, "need-approval");
    await executor.execute(updated);
    assert.equal(log.calls.length, 2);
    release.resolve();
    await complete;
    assert.deepEqual(currentSchema().properties.workspace.enum, log.enumValues);
    assert.deepEqual(
      mcp.catalogSnapshot().servers.map((item) => item.name),
      ["browser", "slow"],
    );
    assert.equal(mcp.lookupToolAccess("slow", "run_action"), undefined);
    assert.equal(
      mcp.toolIndexEntries().filter((entry) => entry.toolName === "move_workspace").length,
      1,
    );
  } finally {
    release.resolve();
    await complete;
    await mcp.dispose();
    await httpServer.close();
  }
});

test("external HTTP and unowned MCP servers cannot use spirit/access to bypass approval or invoke resolveAccess", async () => {
  const httpServer = await startHttpServer();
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
              transport: { type: "http", url: httpServer.url },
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
    assert.equal(httpServer.resolveCalls(), 0);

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
    assert.equal(httpServer.resolveCalls(), 0);
    assert.equal(unownedLog.resolves.length, 0);
  } finally {
    await mcp.dispose();
    await httpServer.close();
  }
});
