import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  setLlmFetchTransportOverrideForTests,
  type McpService,
  type RuntimeEvent,
  type ToolApprovalRequest,
} from "@spiritagent/agent-core";
import { clearWorkspaceCapabilityTrustSessionForTests } from "@spiritagent/config/workspace-trust";
import { product } from "@spiritagent/product";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import type { SessionWorkspaceChangedParams } from "../src/protocol/methods.js";
import type { ServerRuntimeResult } from "../src/runtime-factory.js";
import { SessionManager, type WorkspaceCapabilityTrustDecision } from "../src/session-manager.js";

const tempDirs: string[] = [];

afterEach(async () => {
  setLlmFetchTransportOverrideForTests(undefined);
  clearWorkspaceCapabilityTrustSessionForTests();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface InternalSessionView {
  runtimeResult: ServerRuntimeResult;
}

function getInternalSession(manager: SessionManager, sessionId: string): InternalSessionView {
  const sessions = (manager as unknown as { sessions: Map<string, InternalSessionView> }).sessions;
  const session = sessions.get(sessionId);
  assert.ok(session, `expected live session ${sessionId}`);
  return session;
}

function getMoveWorkspaceEnum(mcpService: McpService): string[] | undefined {
  const entry = mcpService
    .toolIndexEntries()
    .find((tool) => tool.server === "spirit" && tool.toolName === "move_workspace");
  const schema = entry?.inputSchema as
    | { properties?: { workspace?: { enum?: string[] } } }
    | undefined;
  return schema?.properties?.workspace?.enum;
}

function chatCompletionResponse(message: Record<string, unknown>, finishReason: string): Response {
  const delta: Record<string, unknown> = { role: "assistant" };
  if (typeof message.content === "string") {
    delta.content = message.content;
  }
  if (Array.isArray(message.tool_calls)) {
    delta.tool_calls = message.tool_calls.map((tc, index) => ({
      index,
      ...(tc as Record<string, unknown>),
    }));
  }
  const chunk1 = JSON.stringify({
    id: "chatcmpl-spirit-ext",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: null }],
  });
  const chunk2 = JSON.stringify({
    id: "chatcmpl-spirit-ext",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  });
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function writeFixtureProviderConfig(
  dataDir: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await writeFile(
    path.join(dataDir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "local-fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "http://127.0.0.1:1/v1" },
          credentials: { apiKey: { value: "fixture-key" } },
          manualModels: [{ name: "fixture-model" }],
        },
      ],
      activeModel: { providerId: "local-fixture", name: "fixture-model" },
      ...extra,
    }),
    "utf8",
  );
}

describe("built-in/spirit extension end-to-end", () => {
  it("seeds built-in/spirit, refreshes move_workspace enum via notifications/tools/list_changed across sessions, and enforces localized per-call spirit/access approval", async () => {
    const root = await makeTempDir("se-");
    const dataDir = path.join(root, "d");
    const wsA = path.join(root, "alpha");
    const wsB = path.join(root, "beta");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
    ]);

    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastTurnFinished: () => {},
      broadcastSnapshot: () => {},
      broadcastFileChange: () => {},
      broadcastTrustRequest: (_sessionId, requestId) => {
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, "deny"));
      },
    });

    try {
      await manager.workspaceCatalog.remember(wsA);
      const sessionA = await manager.createSession({ workspaceRoot: wsA, hostKind: "desktop" });
      const internalA = getInternalSession(manager, sessionA.sessionId);
      await internalA.runtimeResult.mcpService.ensureToolingCache();

      // Built-in spirit extension is seeded, enabled, and exposes move_workspace with live enum.
      assert.deepEqual(getMoveWorkspaceEnum(internalA.runtimeResult.mcpService), [
        path.resolve(wsA),
        "none",
      ]);
      const descriptor = internalA.runtimeResult.toolExecutor
        .codeModeToolDescriptors()
        .find((d) => d.jsPath === "spirit.move_workspace");
      assert.ok(descriptor, "expected Code Mode descriptor spirit.move_workspace");

      // Open a second session in a separate workspace (distinct McpService instance) and verify
      // remembering wsB updates BOTH sessions via notifications/tools/list_changed.
      const wsC = path.join(root, "gamma");
      await mkdir(wsC, { recursive: true });
      const sessionB = await manager.createSession({
        workspaceRoot: wsC,
        hostKind: "cli",
      });
      const internalB = getInternalSession(manager, sessionB.sessionId);
      await internalB.runtimeResult.mcpService.ensureToolingCache();

      await manager.workspaceCatalog.remember(wsB);
      const expectedAfterRememberB = [path.resolve(wsB), path.resolve(wsA), "none"];
      await expect
        .poll(() => getMoveWorkspaceEnum(internalA.runtimeResult.mcpService))
        .toEqual(expectedAfterRememberB);
      await expect
        .poll(() => getMoveWorkspaceEnum(internalB.runtimeResult.mcpService))
        .toEqual(expectedAfterRememberB);

      // Forgetting wsB removes it from the enum via notifications/tools/list_changed.
      await manager.workspaceCatalog.forget(wsB);
      await expect
        .poll(() => getMoveWorkspaceEnum(internalA.runtimeResult.mcpService))
        .toEqual([path.resolve(wsA), "none"]);
      await expect
        .poll(() => getMoveWorkspaceEnum(internalB.runtimeResult.mcpService))
        .toEqual([path.resolve(wsA), "none"]);

      // Re-add wsB for approval resolution checks.
      await manager.workspaceCatalog.remember(wsB);
      await expect
        .poll(() => getMoveWorkspaceEnum(internalA.runtimeResult.mcpService))
        .toEqual(expectedAfterRememberB);

      const toolExecutor = internalA.runtimeResult.toolExecutor;

      // Same workspace skips approval.
      const sameWorkspaceReq = await toolExecutor.requestFromCodeModeInnerCall(
        "mcp:spirit/move_workspace",
        JSON.stringify({ workspace: path.resolve(wsA) }),
      );
      const sameWorkspaceAuth = await toolExecutor.authorize(sameWorkspaceReq);
      assert.deepEqual(sameWorkspaceAuth, { kind: "allowed" });

      // Moving to wsB requires per-call approval with localized product.name title.
      toolExecutor.setLocaleResolver(() => "en-US");
      const toBetaReq = await toolExecutor.requestFromCodeModeInnerCall(
        "mcp:spirit/move_workspace",
        JSON.stringify({ workspace: path.resolve(wsB) }),
      );
      const toBetaEn = await toolExecutor.authorize(toBetaReq);
      assert.equal(toBetaEn.kind, "need-approval");
      assert.deepEqual(toBetaEn.approval, {
        kind: "mcp_access",
        server: "spirit",
        serverTitle: product.name,
        title: `Allow ${product.name} to move this session to beta?`,
      });

      // Switching locale produces localized copy for workspace and "none".
      toolExecutor.setLocaleResolver(() => "zh-Hans-CN");
      const toBetaZh = await toolExecutor.authorize(toBetaReq);
      assert.equal(toBetaZh.kind, "need-approval");
      assert.equal(
        toBetaZh.approval.kind === "mcp_access" ? toBetaZh.approval.title : undefined,
        `是否允许 ${product.name} 将此会话移动到 beta？`,
      );

      const toNoneReq = await toolExecutor.requestFromCodeModeInnerCall(
        "mcp:spirit/move_workspace",
        JSON.stringify({ workspace: "none" }),
      );
      const toNoneZh = await toolExecutor.authorize(toNoneReq);
      assert.equal(toNoneZh.kind, "need-approval");
      assert.equal(
        toNoneZh.approval.kind === "mcp_access" ? toNoneZh.approval.title : undefined,
        `是否允许 ${product.name} 将此会话移动到无工作区？`,
      );

      // Execute move to wsB and verify per-call semantics: moving back to wsA still prompts.
      await toolExecutor.execute(toBetaReq);
      assert.equal(manager.getSessionInfo(sessionA.sessionId)?.workspaceRoot, path.resolve(wsB));

      toolExecutor.setLocaleResolver(() => "en-US");
      const backToAlpha = await toolExecutor.authorize(sameWorkspaceReq);
      assert.equal(backToAlpha.kind, "need-approval");
      assert.equal(
        backToAlpha.approval.kind === "mcp_access" ? backToAlpha.approval.title : undefined,
        `Allow ${product.name} to move this session to alpha?`,
      );
    } finally {
      await manager.shutdown();
    }
  });

  it("moves workspace mid-turn inside Code Mode execute, resets worktree, honors trust deny/allow, updates SQLite, and isolates subagents", async () => {
    const root = await makeTempDir("st-");
    const dataDir = path.join(root, "d");
    const wsAlpha = path.join(root, "alpha");
    const wtDir = path.join(root, "alpha.worktrees", "wt-1");
    const wsUntrusted = path.join(root, "untrusted");
    const wsTrusted = path.join(root, "trusted");

    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(wsAlpha, { recursive: true }),
      mkdir(wtDir, { recursive: true }),
      mkdir(path.join(wsUntrusted, ".spirit"), { recursive: true }),
      mkdir(path.join(wsTrusted, ".spirit"), { recursive: true }),
    ]);

    const workspaceMcpJson = JSON.stringify({
      servers: {
        projectMcp: {
          transport: { type: "stdio", command: "node", args: ["-e", "process.exit(0)"] },
        },
      },
    });
    await Promise.all([
      writeFixtureProviderConfig(dataDir),
      writeFile(path.join(wtDir, "wt-marker.txt"), "from-worktree\n", "utf8"),
      writeFile(path.join(wsUntrusted, "untrusted-only.txt"), "from-untrusted\n", "utf8"),
      writeFile(path.join(wsUntrusted, ".spirit", "mcp.json"), workspaceMcpJson, "utf8"),
      writeFile(path.join(wsTrusted, "trusted-only.txt"), "from-trusted\n", "utf8"),
      writeFile(path.join(wsTrusted, ".spirit", "mcp.json"), workspaceMcpJson, "utf8"),
    ]);

    const approvalsSeen: ToolApprovalRequest[] = [];
    const workspaceChanges: SessionWorkspaceChangedParams[] = [];
    const trustDecisions: WorkspaceCapabilityTrustDecision[] = ["deny", "allowOnce"];

    let resolveTurnDone!: () => void;
    const turnDone = new Promise<void>((resolve) => {
      resolveTurnDone = resolve;
    });

    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: (sessionId, event: RuntimeEvent<unknown>) => {
        if (event.kind === "approval-requested") {
          if (event.approval.prompt.request) {
            approvalsSeen.push(event.approval.prompt.request);
          }
          queueMicrotask(() => {
            void manager.replyPendingApproval(
              sessionId,
              { kind: "allow" },
              event.approval.requestId,
            );
          });
        }
      },
      broadcastTurnFinished: () => {
        resolveTurnDone();
      },
      broadcastSnapshot: () => {},
      broadcastFileChange: () => {},
      broadcastTrustRequest: (_sessionId, requestId) => {
        const decision = trustDecisions.shift() ?? "deny";
        queueMicrotask(() => manager.replyWorkspaceCapabilityTrust(requestId, decision));
      },
      broadcastSessionWorkspaceChanged: (params) => {
        workspaceChanges.push(params);
      },
    });

    let capturedCodeModeOutput = "";
    const script = [
      `const sig = describe("spirit.move_workspace");`,
      `const wtFile = await tools.read_file({ path: "wt-marker.txt" });`,
      `const move1 = await tools.spirit.move_workspace({ workspace: ${JSON.stringify(path.resolve(wsUntrusted))} });`,
      `const untrustedFile = await tools.read_file({ path: "untrusted-only.txt" });`,
      `const move2 = await tools.spirit.move_workspace({ workspace: ${JSON.stringify(path.resolve(wsTrusted))} });`,
      `const trustedFile = await tools.read_file({ path: "trusted-only.txt" });`,
      `return { sig, wtFile, move1, untrustedFile, move2, trustedFile };`,
    ].join("\n");

    const scriptedResponses: Array<() => Response> = [
      () =>
        chatCompletionResponse(
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_move_e2e",
                type: "function",
                function: {
                  name: "execute",
                  arguments: JSON.stringify({ code: script }),
                },
              },
            ],
          },
          "tool_calls",
        ),
      () => chatCompletionResponse({ role: "assistant", content: "Moved cleanly." }, "stop"),
    ];

    setLlmFetchTransportOverrideForTests(async (_input, init) => {
      if (typeof init?.body === "string") {
        const parsed = JSON.parse(init.body) as {
          stream?: boolean;
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        if (parsed.stream !== true) {
          return new Response(
            JSON.stringify({
              id: "chatcmpl-title",
              object: "chat.completion",
              created: 0,
              model: "fixture-model",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: '{"title":"Workspace Switch"}' },
                  finish_reason: "stop",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const toolMsg = parsed.messages?.find((m) => m.role === "tool");
        if (toolMsg && typeof toolMsg.content === "string") {
          capturedCodeModeOutput = toolMsg.content;
        }
      }
      const next = scriptedResponses.shift();
      assert.ok(next, "unexpected LLM request");
      return next();
    });

    try {
      await manager.workspaceCatalog.remember(wsAlpha);
      await manager.workspaceCatalog.remember(wsUntrusted);
      await manager.workspaceCatalog.remember(wsTrusted);

      const created = await manager.createSession({
        workspaceRoot: wtDir,
        hostKind: "desktop",
        workLocation: "worktree",
        worktreePath: wtDir,
        worktreeBranch: "feat/e2e-move",
      });
      manager.attachSession("desktop-1", { sessionId: created.sessionId });

      const internal = getInternalSession(manager, created.sessionId);
      await internal.runtimeResult.mcpService.ensureToolingCache();
      await expect
        .poll(() => getMoveWorkspaceEnum(internal.runtimeResult.mcpService))
        .toEqual([
          path.resolve(wsTrusted),
          path.resolve(wsUntrusted),
          path.resolve(wsAlpha),
          "none",
        ]);

      const store = openSessionStore(dataDir);
      const beforeRow = store.getSession(created.sessionId)!;
      await new Promise((resolve) => setTimeout(resolve, 10));

      await manager.submitUserTurn(created.sessionId, {
        text: "Switch workspaces and read each marker file.",
      });
      await turnDone;

      // Verify Code Mode script saw the live enum, switched workspaces mid-turn, and read every marker immediately.
      assert.ok(capturedCodeModeOutput.includes("from-worktree"), capturedCodeModeOutput);
      assert.ok(capturedCodeModeOutput.includes("from-untrusted"), capturedCodeModeOutput);
      assert.ok(capturedCodeModeOutput.includes("from-trusted"), capturedCodeModeOutput);
      assert.ok(capturedCodeModeOutput.includes(path.resolve(wsUntrusted)), capturedCodeModeOutput);
      assert.ok(
        capturedCodeModeOutput.includes('"untrustedCapabilitiesSkipped": true'),
        capturedCodeModeOutput,
      );

      // Verify per-call mcp_access approvals fired for both moves with product.name titles.
      const mcpApprovals = approvalsSeen.filter((req) => req.kind === "mcp_access");
      assert.equal(mcpApprovals.length, 2);
      assert.equal(
        mcpApprovals[0]?.title,
        `Allow ${product.name} to move this session to untrusted?`,
      );
      assert.equal(
        mcpApprovals[1]?.title,
        `Allow ${product.name} to move this session to trusted?`,
      );

      // Verify worktree was reset while directory on disk stayed untouched.
      assert.equal(existsSync(wtDir), true);
      const afterRow = store.getSession(created.sessionId)!;
      assert.equal(afterRow.workspaceRoot, path.resolve(wsTrusted));
      assert.equal(afterRow.workLocation, "local");
      assert.equal(afterRow.worktreePath, undefined);
      assert.equal(afterRow.worktreeBranch, undefined);
      assert.ok(afterRow.updatedAtUnixMs >= beforeRow.updatedAtUnixMs);

      // Verify trusted workspace MCP is now active on the session.
      const servers = (await manager.mcpCall(created.sessionId, "listMcpServers", {})) as Array<{
        name: string;
      }>;
      assert.ok(servers.some((server) => server.name === "projectMcp"));

      // Verify session.workspaceChanged broadcasts fired for both main-session moves.
      assert.equal(workspaceChanges.length, 2);
      assert.equal(workspaceChanges[0]?.workspaceRoot, path.resolve(wsUntrusted));
      assert.equal(workspaceChanges[1]?.workspaceRoot, path.resolve(wsTrusted));

      // Verify subagent calling the real built-in spirit/move_workspace stays isolated from parent & broadcasts.
      const subagent = await manager.createSession({
        workspaceRoot: wsTrusted,
        hostKind: "desktop",
        sessionKind: "subagent",
        origin: {
          subagentOrigin: {
            parentSessionId: created.sessionId,
            parentToolCallId: "call-sub-e2e",
          },
        },
      });
      const subInternal = getInternalSession(manager, subagent.sessionId);
      await subInternal.runtimeResult.mcpService.ensureToolingCache();
      const subMoveReq = await subInternal.runtimeResult.toolExecutor.requestFromCodeModeInnerCall(
        "mcp:spirit/move_workspace",
        JSON.stringify({ workspace: path.resolve(wsAlpha) }),
      );
      await subInternal.runtimeResult.toolExecutor.execute(subMoveReq);
      assert.equal(
        manager.getSessionInfo(subagent.sessionId)?.workspaceRoot,
        path.resolve(wsAlpha),
      );
      assert.equal(
        manager.getSessionInfo(created.sessionId)?.workspaceRoot,
        path.resolve(wsTrusted),
      );
      assert.equal(workspaceChanges.length, 2);
    } finally {
      await manager.shutdown();
    }
  });
});
