import assert from "node:assert/strict";
import { describe, it } from "vitest";

import type * as schema from "@agentclientprotocol/sdk";
import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import {
  RUNTIME_EVENT,
  SESSION_ABORT,
  SESSION_ATTACH,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_REPLY_PENDING_APPROVAL,
  SESSION_REPLY_PENDING_QUESTIONS,
  SESSION_REPLY_TRUST,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TURN_FINISHED,
  WORKSPACE_TRUST_REQUESTED,
  type JsonRpcNotification,
  type SessionInfo,
} from "@spiritagent/server";

import { SpiritAcpAgent } from "../src/acp-agent.js";
import { AuthState } from "../src/auth/auth-state.js";
import type { AcpDaemonConnection } from "../src/daemon-client.js";
import { SessionManager } from "../src/session-manager.js";
import { SessionUpdateCoalescer } from "../src/update-coalescer.js";

function textUpdate(
  sessionId: string,
  sessionUpdate: "agent_message_chunk" | "agent_thought_chunk",
  text: string,
): schema.SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate,
      content: { type: "text", text },
    },
  } as schema.SessionNotification;
}

function toolOutputUpdate(
  sessionId: string,
  toolCallId: string,
  text: string,
): schema.SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId,
      content: [{ type: "content", content: { type: "text", text } }],
    },
  } as schema.SessionNotification;
}

describe("SessionUpdateCoalescer", () => {
  it("coalesces rapid text chunks on microtask and flushes immediately at 4 KiB", async () => {
    const sent: schema.SessionNotification[] = [];
    const coalescer = new SessionUpdateCoalescer(
      async (n) => {
        sent.push(n);
      },
      { maxTextChunkChars: 10, outputFlushIntervalMs: 50 },
    );

    coalescer.enqueue(textUpdate("s1", "agent_message_chunk", "abc"));
    coalescer.enqueue(textUpdate("s1", "agent_message_chunk", "def"));
    assert.equal(sent.length, 0);

    // Reaching >= 10 chars flushes synchronously
    coalescer.enqueue(textUpdate("s1", "agent_message_chunk", "ghij"));
    assert.equal(sent.length, 1);
    assert.equal((sent[0]!.update as any).content.text, "abcdefghij");

    // Trailing small chunks flush on microtask
    coalescer.enqueue(textUpdate("s1", "agent_message_chunk", "kl"));
    coalescer.enqueue(textUpdate("s1", "agent_message_chunk", "mn"));
    assert.equal(sent.length, 1);
    await Promise.resolve();
    assert.equal(sent.length, 2);
    assert.equal((sent[1]!.update as any).content.text, "klmn");

    coalescer.dispose();
  });

  it("coalesces rapid tool outputs per toolCallId and flushes strictly before barrier events", async () => {
    const sent: schema.SessionNotification[] = [];
    const coalescer = new SessionUpdateCoalescer(
      async (n) => {
        sent.push(n);
      },
      { outputFlushIntervalMs: 50 },
    );

    coalescer.enqueue(textUpdate("s1", "agent_thought_chunk", "think 1 "));
    coalescer.enqueue(textUpdate("s1", "agent_thought_chunk", "think 2"));
    coalescer.enqueue({
      sessionId: "s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "Running: build",
        kind: "execute",
        status: "in_progress",
      },
    } as schema.SessionNotification);
    coalescer.enqueue(toolOutputUpdate("s1", "c1", "line 1\n"));
    coalescer.enqueue(toolOutputUpdate("s1", "c2", "other 1\n"));
    coalescer.enqueue(toolOutputUpdate("s1", "c1", "line 1\nline 2\n"));
    coalescer.enqueue(toolOutputUpdate("s1", "c2", "other 1\nother 2\n"));

    // Not flushed yet until barrier or timer
    assert.equal(sent.length, 2);

    // Status transition barrier flushes c1 and c2 outputs in insertion order first
    coalescer.enqueue({
      sessionId: "s1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: "completed",
      },
    } as schema.SessionNotification);

    assert.equal(sent.length, 5);
    assert.equal(sent[0]!.update.sessionUpdate, "agent_thought_chunk");
    assert.equal((sent[0]!.update as any).content.text, "think 1 think 2");
    assert.equal(sent[1]!.update.sessionUpdate, "tool_call");
    assert.equal((sent[2]!.update as any).toolCallId, "c1");
    assert.equal((sent[2]!.update as any).content[0].content.text, "line 1\nline 2\n");
    assert.equal((sent[3]!.update as any).toolCallId, "c2");
    assert.equal((sent[3]!.update as any).content[0].content.text, "other 1\nother 2\n");
    assert.equal((sent[4]!.update as any).status, "completed");

    coalescer.dispose();
  });

  it("flushes buffered updates before turn completion, cancel, error, and permission requests", async () => {
    const notifications = new Set<(n: JsonRpcNotification) => void>();
    let activeTurnId: string | undefined;
    let failSubmit = false;

    const info: SessionInfo = {
      sessionId: "sess_flush",
      workspaceRoot: "/workspace",
      hostKind: "acp",
      createdAt: new Date().toISOString(),
      isBusy: false,
      approvalLevel: "default",
      model: "fixture-model",
      sessionKind: "default",
      attachmentCount: 1,
    };

    const rpcCall = async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case SESSION_CREATE:
          return info;
        case SESSION_ATTACH:
          return { session: info, snapshot: {} };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case SESSION_SUBMIT_USER_TURN:
          if (failSubmit) throw new Error("submit boom");
          activeTurnId = String(params?.["clientTurnId"] ?? "");
          return { accepted: true };
        case SESSION_ABORT:
        case SESSION_REPLY_PENDING_APPROVAL:
        case SESSION_DETACH:
          return { ok: true };
        default:
          return {};
      }
    };
    const client = { isConnected: () => true, call: rpcCall };
    const daemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      ensureConnected: async () => client,
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const emit = (method: string, params: Record<string, unknown>) => {
      for (const l of notifications) l({ jsonrpc: "2.0", method, params });
    };

    const timeline: string[] = [];
    const agent = new SpiritAcpAgent(
      {
        async sessionUpdate(n: schema.SessionNotification) {
          if (n.update.sessionUpdate === "agent_message_chunk") {
            timeline.push(`text:${(n.update as any).content.text}`);
          } else if (n.update.sessionUpdate === "tool_call_update" && (n.update as any).content) {
            timeline.push(`out:${(n.update as any).content[0].content.text}`);
          } else {
            timeline.push(n.update.sessionUpdate);
          }
        },
        async requestPermission() {
          timeline.push("permission");
          return { outcome: { outcome: "selected", optionId: "allow_once" } };
        },
      } as unknown as AgentSideConnection,
      { spiritDataDir: "/tmp/data", workspaceRoot: "/workspace" },
      new AuthState(true),
      daemon,
    );

    const { sessionId } = await agent.newSession({ cwd: "/workspace", mcpServers: [] });

    // 1. Approval request flushes buffered tool output before requestPermission
    const p1 = agent.prompt({ sessionId, prompt: [{ type: "text", text: "hi" }] });
    await Promise.resolve();
    await Promise.resolve();
    emit(RUNTIME_EVENT, {
      sessionId,
      event: {
        kind: "tool-execution-output-chunk",
        toolCallId: "t1",
        toolName: "shell",
        request: { name: "shell", command: "ls" },
        chunk: "before-approval",
      },
    });
    emit(RUNTIME_EVENT, {
      sessionId,
      event: {
        kind: "approval-requested",
        approval: {
          requestId: "req-a",
          toolCallId: "t1",
          toolName: "shell",
          request: {},
          prompt: {
            kind: "tool",
            request: { kind: "shell", command: "ls", reason: "List files", terminal: "zsh" },
          },
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(timeline.slice(-2), ["out:before-approval", "permission"]);

    // 2. Turn completion flushes buffered assistant chunks before prompt() resolves
    emit(RUNTIME_EVENT, { sessionId, event: { kind: "assistant-chunk", text: "Hello " } });
    emit(RUNTIME_EVENT, { sessionId, event: { kind: "assistant-chunk", text: "world" } });
    emit(SESSION_TURN_FINISHED, {
      sessionId,
      stopReason: "completed",
      clientTurnId: activeTurnId,
    });
    const res1 = await p1;
    assert.equal(res1.stopReason, "end_turn");
    assert.equal(timeline.at(-1), "text:Hello world");

    // 3. Cancel flushes buffered output before cancel() resolves
    const p2 = agent.prompt({ sessionId, prompt: [{ type: "text", text: "cancel me" }] });
    await Promise.resolve();
    await Promise.resolve();
    emit(RUNTIME_EVENT, {
      sessionId,
      event: {
        kind: "tool-execution-output-chunk",
        toolCallId: "t2",
        toolName: "shell",
        request: { name: "shell", command: "sleep" },
        chunk: "before-cancel",
      },
    });
    await agent.cancel({ sessionId });
    assert.equal(timeline.at(-1), "out:before-cancel");
    assert.equal((await p2).stopReason, "cancelled");

    // 4. Error path in prompt() still flushes buffered updates
    emit(RUNTIME_EVENT, { sessionId, event: { kind: "assistant-chunk", text: "before-error" } });
    failSubmit = true;
    await assert.rejects(
      () => agent.prompt({ sessionId, prompt: [{ type: "text", text: "fail" }] }),
      /submit boom/,
    );
    assert.equal(timeline.at(-1), "text:before-error");

    await agent.shutdown();
  });

  it("prunes resolved interaction request IDs and bounds unresolved tracking sets", async () => {
    const notifications = new Set<(n: JsonRpcNotification) => void>();
    const info: SessionInfo = {
      sessionId: "sess_prune",
      workspaceRoot: "/workspace",
      hostKind: "acp",
      createdAt: new Date().toISOString(),
      isBusy: false,
      approvalLevel: "default",
      model: "fixture-model",
      sessionKind: "default",
      attachmentCount: 1,
    };
    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          return info;
        case SESSION_ATTACH:
          return { session: info, snapshot: {} };
        case "host.loadCliMetadata":
          return { skillEntries: [], extensionSkillEntries: [] };
        case SESSION_REPLY_PENDING_APPROVAL:
        case SESSION_REPLY_PENDING_QUESTIONS:
        case SESSION_REPLY_TRUST:
        case SESSION_DETACH:
          return { ok: true };
        default:
          return {};
      }
    };
    const daemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      ensureConnected: async () => ({ isConnected: () => true, call: rpcCall }),
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const emit = (method: string, params: Record<string, unknown>) => {
      for (const l of notifications) l({ jsonrpc: "2.0", method, params });
    };

    const manager = new SessionManager(
      { spiritDataDir: "/tmp/data", workspaceRoot: "/workspace" },
      daemon,
    );
    const { sessionId } = await manager.createSession("/workspace", () => {}, {
      onTrustRequest: () => {},
    });

    // Resolved interactions are pruned immediately
    for (let i = 0; i < 50; i += 1) {
      emit(RUNTIME_EVENT, {
        sessionId,
        event: {
          kind: "approval-requested",
          approval: { requestId: `a-${i}`, toolName: "shell", summary: "run", arguments: {} },
        },
      });
      await manager.replyPendingApproval(sessionId, { kind: "allow" }, `a-${i}`);

      emit(RUNTIME_EVENT, {
        sessionId,
        event: {
          kind: "questions-requested",
          questions: { requestId: `q-${i}`, toolName: "ask", questions: { title: "Q" } },
        },
      });
      await manager.replyPendingQuestions(sessionId, { status: "skipped" }, `q-${i}`);

      emit(WORKSPACE_TRUST_REQUESTED, {
        sessionId,
        requestId: `t-${i}`,
        request: { workspaceRoot: "/workspace", reason: "hooks" },
      });
      await manager.replyWorkspaceTrust(`t-${i}`, "allowOnce", sessionId);
    }

    const tracked = manager.getSession(sessionId) as unknown as {
      seenApprovalRequestIds: Set<string>;
      seenQuestionRequestIds: Set<string>;
      seenTrustRequestIds: Set<string>;
    };
    assert.equal(tracked.seenApprovalRequestIds.size, 0);
    assert.equal(tracked.seenQuestionRequestIds.size, 0);
    assert.equal(tracked.seenTrustRequestIds.size, 0);

    // Unresolved interactions (e.g. answered by another client) stay bounded at <= 256
    for (let i = 0; i < 400; i += 1) {
      emit(RUNTIME_EVENT, {
        sessionId,
        event: {
          kind: "approval-requested",
          approval: { requestId: `ext-${i}`, toolName: "shell", summary: "run", arguments: {} },
        },
      });
    }
    assert.equal(tracked.seenApprovalRequestIds.size, 256);

    await manager.shutdown();
  });

  it("skips deferred available_commands_update after closeSession and cleans up on deleteStored/shutdown errors", async () => {
    const notifications = new Set<(n: JsonRpcNotification) => void>();
    let failDeleteStored = false;
    let failDetach = false;
    const info: SessionInfo = {
      sessionId: "sess_cleanup",
      workspaceRoot: "/workspace",
      hostKind: "acp",
      createdAt: new Date().toISOString(),
      isBusy: false,
      approvalLevel: "default",
      model: "fixture-model",
      sessionKind: "default",
      attachmentCount: 1,
    };
    const rpcCall = async (method: string) => {
      switch (method) {
        case SESSION_CREATE:
          return info;
        case SESSION_ATTACH:
          return { session: info, snapshot: {} };
        case "host.loadCliMetadata":
          return {
            skillEntries: [
              {
                enabled: true,
                source: {
                  id: "s1",
                  scope: "workspace",
                  name: "demo",
                  description: "Demo skill",
                  path: "/workspace/SKILL.md",
                },
              },
            ],
            extensionSkillEntries: [],
          };
        case "session.deleteStored":
          if (failDeleteStored) throw new Error("deleteStored failed");
          return { ok: true };
        case SESSION_DETACH:
          if (failDetach) throw new Error("detach failed");
          return { closed: true };
        default:
          return {};
      }
    };
    const daemon = {
      onNotification(listener: (n: JsonRpcNotification) => void) {
        notifications.add(listener);
        return () => notifications.delete(listener);
      },
      onDisconnect: () => () => {},
      onConnected: () => () => {},
      close() {},
      ensureConnected: async () => ({ isConnected: () => true, call: rpcCall }),
      call: rpcCall,
    } as unknown as AcpDaemonConnection;

    const emit = (method: string, params: Record<string, unknown>) => {
      for (const l of notifications) l({ jsonrpc: "2.0", method, params });
    };

    const sent: schema.SessionNotification[] = [];
    const agent = new SpiritAcpAgent(
      {
        async sessionUpdate(n: schema.SessionNotification) {
          sent.push(n);
        },
      } as unknown as AgentSideConnection,
      { spiritDataDir: "/tmp/data", workspaceRoot: "/workspace" },
      new AuthState(true),
      daemon,
    );

    // 1. Close immediately before advertiseCommandsDeferred setTimeout fires -> no stale update
    const { sessionId } = await agent.newSession({ cwd: "/workspace", mcpServers: [] });
    await agent.closeSession({ sessionId });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(
      sent.some((n) => n.update.sessionUpdate === "available_commands_update"),
      false,
    );

    // 2. deleteStored failure still flushes & clears coalescer state once session is closed
    await agent.newSession({ cwd: "/workspace", mcpServers: [] });
    emit(RUNTIME_EVENT, {
      sessionId,
      event: {
        kind: "tool-execution-output-chunk",
        toolCallId: "t_del",
        toolName: "shell",
        request: { name: "shell", command: "ls" },
        chunk: "before-delete-fail",
      },
    });
    failDeleteStored = true;
    await assert.rejects(() => agent.deleteSession({ sessionId }), /deleteStored failed/);
    assert.equal(
      sent.some(
        (n) =>
          n.update.sessionUpdate === "tool_call_update" &&
          (n.update as any).content?.[0]?.content?.text === "before-delete-fail",
      ),
      true,
    );

    // 3. shutdown() still flushes & disposes coalescer even when SESSION_DETACH throws AggregateError
    failDeleteStored = false;
    await agent.newSession({ cwd: "/workspace", mcpServers: [] });
    emit(RUNTIME_EVENT, {
      sessionId,
      event: {
        kind: "tool-execution-output-chunk",
        toolCallId: "t_shut",
        toolName: "shell",
        request: { name: "shell", command: "ls" },
        chunk: "before-shutdown-err",
      },
    });
    failDetach = true;
    await assert.rejects(() => agent.shutdown(), /ACP shutdown failed/);
    assert.equal(
      sent.some(
        (n) =>
          n.update.sessionUpdate === "tool_call_update" &&
          (n.update as any).content?.[0]?.content?.text === "before-shutdown-err",
      ),
      true,
    );
  });
});
