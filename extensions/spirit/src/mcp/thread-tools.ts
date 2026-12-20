import { fromJsonSchema, type McpServer } from "@modelcontextprotocol/server";
import {
  readSpiritSessionContext,
  readSpiritSessionCallToken,
  SPIRIT_ACCESS_KEY,
  SPIRIT_CODE_MODE_KEY,
  type SpiritExtensionMcpServerContext,
  type SpiritMcpAccessResolveResult,
} from "@spiritagent/extension-sdk";
import { resolveSpiritLocale, resources } from "../locales.js";

const SEND_MESSAGE = "send_message";
const message = { type: "string", minLength: 1 };
const threadId = { type: "string", minLength: 1, description: "Recipient thread ID." };

function caller(meta: unknown) {
  const session = readSpiritSessionContext(meta);
  if (!session) throw new Error("Missing caller session context.");
  return session;
}

function authorizedCaller(meta: unknown) {
  const callToken = readSpiritSessionCallToken(meta);
  if (!callToken) throw new Error("Missing thread authorization.");
  return { sessionId: caller(meta).sessionId, callToken };
}

function parseMessage(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid message.");
  const { thread_id, message } = args as Record<string, unknown>;
  if (
    typeof thread_id !== "string" ||
    !thread_id.trim() ||
    typeof message !== "string" ||
    !message.trim()
  )
    throw new Error("thread_id and message must be non-empty strings.");
  return { target: thread_id.trim(), text: message };
}

function receipt(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function registerThreadTools(server: McpServer, { host }: SpiritExtensionMcpServerContext) {
  server.registerTool(
    "create_thread",
    {
      description:
        "Start a fresh thread and return its ID immediately. Use subagent for parallel work in this conversation, user for a separate visible thread. Omit title to generate one. Results arrive only via send_message.",
      inputSchema: fromJsonSchema<Record<string, unknown>>({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["user", "subagent"] },
          message,
          title: { type: "string", minLength: 1 },
          model: {
            type: "string",
            description: "Optional providerId::modelId. Defaults to the caller’s model.",
          },
          worktree: { type: "boolean", description: "Create an isolated Git worktree." },
        },
        required: ["kind", "message"],
        additionalProperties: false,
      } as never),
      annotations: { openWorldHint: false },
      _meta: {
        [SPIRIT_CODE_MODE_KEY]: { eager: true, languageModelArgument: "model" },
        [SPIRIT_ACCESS_KEY]: { perCall: true },
      },
    },
    async (args: Record<string, unknown>, ctx) => {
      const { sessionId, callToken } = authorizedCaller(ctx.mcpReq["_meta"]);
      if (
        (args.kind !== "user" && args.kind !== "subagent") ||
        typeof args.message !== "string" ||
        !args.message.trim()
      )
        throw new Error("Expected a thread kind and a non-empty message.");
      const target = await host.sessions.createThread(sessionId, callToken, {
        kind: args.kind,
        message: args.message,
        ...(typeof args.title === "string" ? { title: args.title } : {}),
        ...(typeof args.model === "string" ? { model: args.model } : {}),
        ...(typeof args.worktree === "boolean" ? { worktree: args.worktree } : {}),
      });
      return receipt({
        thread_id: target.sessionId,
        ...(target.worktreePath
          ? { worktree: target.worktreePath, branch: target.worktreeBranch }
          : {}),
      });
    },
  );

  server.registerTool(
    SEND_MESSAGE,
    {
      description:
        "Send a message to another thread without waiting. When asked to reply or dispatched by another thread, use this to send findings, questions and the result to the dispatched_from_thread_id. Final responses stay local. Avoid acknowledgement loops.",
      inputSchema: fromJsonSchema<Record<string, unknown>>({
        type: "object",
        properties: { thread_id: threadId, message },
        required: ["thread_id", "message"],
        additionalProperties: false,
      } as never),
      annotations: { openWorldHint: false },
      _meta: { [SPIRIT_CODE_MODE_KEY]: { eager: true }, [SPIRIT_ACCESS_KEY]: { perCall: true } },
    },
    async (args: Record<string, unknown>, ctx) => {
      const { target, text } = parseMessage(args);
      const { sessionId, callToken } = authorizedCaller(ctx.mcpReq["_meta"]);
      await host.sessions.sendMessage(sessionId, callToken, target, text);
      return receipt({ thread_id: target, accepted: true });
    },
  );
}

export async function resolveThreadAccess(
  context: SpiritExtensionMcpServerContext,
  name: unknown,
  args: unknown,
  meta: unknown,
  locale: string,
): Promise<SpiritMcpAccessResolveResult | undefined> {
  if (name === "create_thread") return { skip: true };
  if (name !== SEND_MESSAGE) return undefined;
  const { target, text } = parseMessage(args);
  const recipient = await context.host.sessions.messageTarget(caller(meta).sessionId, target);
  if (recipient.sameTree) return { skip: true };
  return {
    title: resources[resolveSpiritLocale(locale)].approval.sendMessage.title.replace(
      "{{thread}}",
      () => recipient.title || target,
    ),
    body: text,
  };
}
