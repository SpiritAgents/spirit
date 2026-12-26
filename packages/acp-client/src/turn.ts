import type { Client, ContentBlock, Usage } from "@agentclientprotocol/sdk";
import type { HarnessTurnRequest, HarnessTurnResult } from "@spiritagent/provider";
import { configure } from "./config.js";
import {
  cancelled,
  withAcpSession,
  withSignal,
  type AcpCommand,
  type AcpConnectionPool,
  type SessionOptions,
} from "./connection.js";
import { AcpTools, type DescribeAcpTool } from "./tools.js";

function prompt(request: HarnessTurnRequest, resumed: boolean): ContentBlock[] {
  const history = resumed ? request.resume?.delta : request.getHistory();
  const text = [
    ...(history
      ? ["Previous conversation (historical context only):", history, "Current request:"]
      : []),
    request.prompt,
  ].join("\n\n");
  const blocks: ContentBlock[] = [{ type: "text", text }];
  for (const image of request.images) {
    const match = /^data:(image\/[\w.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(image);
    if (!match) throw new Error("Expected an inline image attachment.");
    blocks.push({ type: "image", mimeType: match[1]!, data: match[2]! });
  }
  return blocks;
}

function emitUsage(
  request: HarnessTurnRequest,
  usage: Usage,
  contextWindow?: { used: number; size: number },
) {
  request.emit({
    type: "usage",
    usage: {
      inputTokens: usage.inputTokens,
      totalTokens: usage.totalTokens,
      ...(contextWindow ? { contextWindow } : {}),
      outputTokens: usage.outputTokens,
      ...(usage.thoughtTokens != null ? { reasoningTokens: usage.thoughtTokens } : {}),
      ...(usage.cachedReadTokens != null ? { cacheReadTokens: usage.cachedReadTokens } : {}),
      ...(usage.cachedWriteTokens != null ? { cacheWriteTokens: usage.cachedWriteTokens } : {}),
    },
  });
}

export async function runAcpTurn(
  command: AcpCommand,
  request: HarnessTurnRequest,
  describe: DescribeAcpTool,
  options: Pick<SessionOptions, "canLoadOnResumeError" | "sessionMeta"> & {
    pool?: AcpConnectionPool;
  } = {},
): Promise<HarnessTurnResult> {
  let contextWindow: { used: number; size: number } | undefined;
  let active: string | undefined;
  const tools = new AcpTools(request, describe);
  const { signal } = request;
  const client: Client = {
    async sessionUpdate({ sessionId, update }) {
      if (sessionId !== active) return;
      switch (update.sessionUpdate) {
        case "usage_update":
          if (
            Number.isSafeInteger(update.used) &&
            update.used >= 0 &&
            Number.isSafeInteger(update.size) &&
            update.size > 0
          )
            contextWindow = { used: update.used, size: update.size };
          break;
        case "agent_message_chunk":
        case "agent_thought_chunk":
          if (update.content.type === "text")
            request.emit({
              type:
                update.sessionUpdate === "agent_message_chunk" ? "text-delta" : "reasoning-delta",
              delta: update.content.text,
            });
          break;
        case "tool_call":
        case "tool_call_update":
          tools.update(update);
          break;
      }
    },
    async requestPermission(params) {
      if (params.sessionId !== active) return cancelled;
      return tools.permission(params);
    },
  };
  try {
    return await withAcpSession(
      command,
      {
        signal,
        cwd: request.cwd,
        client,
        servers: request.mcpServers,
        ...options,
        ...(request.resume ? { resumeId: request.resume.sessionId } : {}),
      },
      async (conn, session) => {
        if (request.images.length && !session.capabilities.promptCapabilities?.image)
          throw new Error("This agent does not support images.");
        await configure(
          conn,
          session,
          request.model,
          request.knobs,
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        );
        signal.throwIfAborted();
        const sessionId = session.sessionId;
        const blocks = prompt(request, session.resumed);
        const grace = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cancel = () => {
          timer = setTimeout(() => grace.abort(), 5000);
          void conn.cancel({ sessionId }).catch(() => grace.abort());
        };
        signal.addEventListener("abort", cancel, { once: true });
        active = sessionId;
        try {
          const reply = await withSignal(conn.prompt({ sessionId, prompt: blocks }), grace.signal);
          if (signal.aborted || reply.stopReason === "cancelled")
            return { stopReason: "cancelled" };
          if (reply.usage) emitUsage(request, reply.usage, contextWindow);
          else if (contextWindow)
            request.emit({
              type: "usage",
              usage: { inputTokens: 0, outputTokens: 0, contextWindow },
            });
          return { sessionId, stopReason: reply.stopReason };
        } finally {
          active = undefined;
          signal.removeEventListener("abort", cancel);
          clearTimeout(timer);
          tools.finish();
        }
      },
      options.pool
        ? { pool: options.pool, threadId: request.threadId, lifetime: request.lifetime }
        : undefined,
    );
  } catch (error) {
    if (signal.aborted) return { stopReason: "cancelled" };
    throw error;
  }
}
