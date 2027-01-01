import { isDeepStrictEqual } from "node:util";
import type { Client, ContentBlock, Usage } from "@agentclientprotocol/sdk";
import type { HarnessTurnRequest, HarnessTurnResult } from "@spiritagent/provider";
import { elicit } from "./elicitation.js";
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

const HISTORY = "Previous conversation (historical context only):\n\n";
const CURRENT = "\n\nCurrent request:\n\n";
const OMITTED = "[Earlier conversation omitted.]";

/** History and resume deltas contain one JSON record per line, including escaped tool output. */
function replayText(request: HarnessTurnRequest, resumed: boolean, remaining: number): string {
  const current = request.prompt;
  const history = resumed ? request.resume?.delta : request.getHistory();
  if (!history) return current;
  const budget = remaining - Buffer.byteLength(HISTORY + CURRENT);
  if (budget === Infinity || (history.length <= budget && Buffer.byteLength(history) <= budget))
    return HISTORY + history + CURRENT + current;

  // Walk only the suffix that fits. Never send a partial record or cut a UTF-8 sequence.
  let start = history.length;
  let space = budget - Buffer.byteLength(OMITTED + "\n");
  while (start > 0 && space > 0) {
    const end = start === history.length ? start : start - 1;
    const next = history.lastIndexOf("\n", end - 1) + 1;
    if (next >= start || start - next > space) break;
    const bytes = Buffer.byteLength(history.slice(next, start));
    if (bytes > space) break;
    space -= bytes;
    start = next;
  }
  if (start === history.length) {
    // The live request takes precedence even over the omission notice.
    return remaining >= Buffer.byteLength(OMITTED + CURRENT)
      ? OMITTED + CURRENT + current
      : current;
  }
  return HISTORY + OMITTED + "\n" + history.slice(start) + CURRENT + current;
}

function prompt(request: HarnessTurnRequest, resumed: boolean, remaining: number): ContentBlock[] {
  const text = replayText(request, resumed, remaining);
  const blocks: ContentBlock[] = [{ type: "text", text }];
  for (const image of request.images) {
    const match = /^data:(image\/[\w.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(image);
    if (!match) throw new Error("Expected an inline image attachment.");
    blocks.push({ type: "image", mimeType: match[1]!, data: match[2]! });
  }
  for (const audio of request.audio ?? []) {
    const match = /^data:(audio\/[\w.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(audio);
    if (!match) throw new Error("Expected an inline audio attachment.");
    blocks.push({ type: "audio", mimeType: match[1]!, data: match[2]! });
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
  options: Pick<SessionOptions, "canLoadOnResumeError" | "sessionMeta" | "initialMetaOnly"> & {
    /** Combined UTF-8 text budget for agents that truncate a prompt before inference. */
    maxPromptBytes?: number;
    usageFromMeta?: (meta: Record<string, unknown>) => Usage | undefined;
    saveImage?: (bytes: Uint8Array, mimeType: string) => Promise<string>;
    pool?: AcpConnectionPool;
  } = {},
): Promise<HarnessTurnResult> {
  let contextWindow: { used: number; size: number } | undefined;
  let active: string | undefined;
  const tools = new AcpTools(request, describe);
  const { signal } = request;
  const media: Promise<string>[] = [];
  let lastUsage: Usage | undefined;
  const reportUsage = (usage: Usage) => {
    emitUsage(request, usage, contextWindow);
    lastUsage = usage;
  };
  const client: Client = {
    async unstable_createElicitation(params) {
      return elicit(request, params, active);
    },
    async sessionUpdate({ sessionId, update }) {
      if (sessionId !== active) return;
      switch (update.sessionUpdate) {
        case "usage_update":
          if (
            Number.isSafeInteger(update.used) &&
            update.used >= 0 &&
            Number.isSafeInteger(update.size) &&
            update.size > 0
          ) {
            contextWindow = { used: update.used, size: update.size };
            const { _meta: metadata } = update;
            const usage = metadata && options.usageFromMeta?.(metadata);
            if (usage) reportUsage(usage);
            else if (lastUsage) reportUsage(lastUsage);
            else
              request.emit({
                type: "usage",
                usage: { inputTokens: 0, outputTokens: 0, contextWindow },
              });
          }
          break;
        case "plan":
          request.emit({
            type: "plan",
            entries: update.entries.map(({ content, status }) => ({ title: content, status })),
          });
          break;
        case "session_info_update":
          if (update.title?.trim())
            request.emit({ type: "session-title", title: update.title.trim() });
          break;
        case "agent_message_chunk":
        case "agent_thought_chunk":
          if (update.content.type === "text")
            request.emit({
              type:
                update.sessionUpdate === "agent_message_chunk" ? "text-delta" : "reasoning-delta",
              delta: update.content.text,
            });
          else if (update.sessionUpdate === "agent_message_chunk") {
            const block = update.content;
            if (
              block.type === "image" &&
              options.saveImage &&
              /^image\/(png|jpeg|webp|gif)$/i.test(block.mimeType) &&
              block.data.length <= 32 * 1024 * 1024
            ) {
              // Persist only managed raster images. Never follow an agent-supplied URL.
              media.push(
                options.saveImage(Buffer.from(block.data, "base64"), block.mimeType).then(
                  (path) => "\n\n![Image](<" + path + ">)",
                  () => "\n\n[Image unavailable]",
                ),
              );
            } else {
              const text =
                block.type === "resource_link"
                  ? block.name + " (" + block.uri + ")"
                  : block.type === "resource"
                    ? "text" in block.resource
                      ? block.resource.text
                      : block.resource.uri
                    : "[" + block.mimeType + "]";
              request.emit({ type: "text-delta", delta: "\n\n" + text + "\n\n" });
            }
          }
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
    const { maxPromptBytes } = options;
    const remaining =
      maxPromptBytes === undefined ? Infinity : maxPromptBytes - Buffer.byteLength(request.prompt);
    if (remaining < 0)
      throw new Error(
        `The current request exceeds Spirit's ${maxPromptBytes}-byte text budget for this agent. Shorten it before sending.`,
      );
    return await withAcpSession(
      command,
      {
        signal,
        cwd: request.cwd,
        client,
        forms: !!request.askQuestions,
        servers: request.mcpServers,
        ...options,
        ...(request.resume ? { resumeId: request.resume.sessionId } : {}),
      },
      async (conn, session) => {
        if (request.images.length && !session.capabilities.promptCapabilities?.image)
          throw new Error("This agent does not support images.");
        if (request.audio?.length && !session.capabilities.promptCapabilities?.audio)
          throw new Error("This agent does not support audio.");
        await configure(
          conn,
          session,
          request.model,
          request.knobs,
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        );
        signal.throwIfAborted();
        const sessionId = session.sessionId;
        const blocks = prompt(request, session.resumed, remaining);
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
          if (reply.usage && !isDeepStrictEqual(reply.usage, lastUsage)) reportUsage(reply.usage);
          if (signal.aborted || reply.stopReason === "cancelled")
            return { stopReason: "cancelled" };
          for (const delta of await Promise.all(media)) request.emit({ type: "text-delta", delta });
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
