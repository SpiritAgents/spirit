import { fromJsonSchema, type McpServer } from "@modelcontextprotocol/server";
import {
  readSpiritSessionContext,
  readSpiritSessionCallToken,
  SPIRIT_ACCESS_KEY,
  SPIRIT_CODE_MODE_KEY,
  SPIRIT_TOOL_CARD_KEY,
  type SpiritMcpToolCard,
  type SpiritExtensionMcpServerContext,
  type SpiritMcpAccessResolveResult,
  type SpiritThreadCreation,
  type SpiritThreadMessage,
} from "@spiritagent/extension-sdk";
import { resolveSpiritLocale, resources } from "../locales.js";

const SET_THREAD_TITLE = "set_thread_title";
const SEND_MESSAGE = "send_message";
const message = { type: "string", minLength: 1 };
const threadId = { type: "string", minLength: 1, description: "Recipient thread ID." };
const selection = {
  model: { type: "string", minLength: 1, description: "Exact ID from tools.spirit.models." },
  effort: { type: "string", minLength: 1 },
  thinking: { type: "boolean" },
  service_tier: { type: "string", minLength: 1 },
  mode: { type: "string", minLength: 1 },
  generation_options: {
    type: "object",
    description: "For media-only models, use operations[].optionsSchema from tools.spirit.models.",
  },
};
const metadata = {
  [SPIRIT_CODE_MODE_KEY]: { eager: true },
  [SPIRIT_ACCESS_KEY]: { perCall: true },
};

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
  const { thread_id, message, model } = args as Record<string, unknown>;
  if (
    typeof thread_id !== "string" ||
    !thread_id.trim() ||
    typeof message !== "string" ||
    !message.trim()
  )
    throw new Error("thread_id and message must be non-empty strings.");
  if (model !== undefined && (typeof model !== "string" || !model.trim()))
    throw new Error("Expected an exact model ID from tools.spirit.models.");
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
    SET_THREAD_TITLE,
    {
      description: "Rename the current thread when the user asks.",
      inputSchema: fromJsonSchema<{ title: string }>({
        type: "object",
        properties: { title: { type: "string", minLength: 1 } },
        required: ["title"],
        additionalProperties: false,
      } as never),
      annotations: { openWorldHint: false },
      _meta: {
        ...metadata,
        [SPIRIT_TOOL_CARD_KEY]: {
          titleArguments: ["title"],
          headline: resources["en-US"].renameThread,
          localizedHeadlines: Object.fromEntries(
            Object.entries(resources).map(([locale, copy]) => [locale, copy.renameThread]),
          ),
        } satisfies SpiritMcpToolCard,
      },
    },
    async ({ title }, ctx) => {
      const { sessionId, callToken } = authorizedCaller(ctx.mcpReq["_meta"]);
      await host.sessions.setThreadTitle(sessionId, callToken, title);
      return receipt({ title: title.trim() });
    },
  );

  server.registerTool(
    "create_thread",
    {
      description:
        "Start a fresh thread and return its ID immediately. Use subagent for parallel work or user for a separate visible thread. Inherits your model and options. Use tools.spirit.models for exact IDs and supported options. Media-only models save outputs in the thread. Agents reply via send_message.",
      inputSchema: fromJsonSchema<SpiritThreadCreation>({
        type: "object",
        properties: {
          kind: { type: "string", enum: ["user", "subagent"] },
          message,
          title: { type: "string", minLength: 1, description: "Generated when omitted." },
          ...selection,
          worktree: { type: "boolean", description: "Create an isolated Git worktree." },
        },
        required: ["kind", "message"],
        additionalProperties: false,
      } as never),
      annotations: { openWorldHint: false },
      _meta: metadata,
    },
    async (args, ctx) => {
      const { sessionId, callToken } = authorizedCaller(ctx.mcpReq["_meta"]);
      const target = await host.sessions.createThread(sessionId, callToken, args);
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
        "Send without waiting. Reply to dispatched_from_thread_id with findings, questions and results. Final responses stay local. Avoid acknowledgement loops. Explicit model or options change the recipient’s defaults. Use tools.spirit.models for exact IDs and options.",
      inputSchema: fromJsonSchema<SpiritThreadMessage>({
        type: "object",
        properties: { thread_id: threadId, message, ...selection },
        required: ["thread_id", "message"],
        additionalProperties: false,
      } as never),
      annotations: { openWorldHint: false },
      _meta: {
        ...metadata,
        [SPIRIT_ACCESS_KEY]: { perCall: true, resolveInBypass: true },
      },
    },
    async (args, ctx) => {
      const { target } = parseMessage(args);
      const { sessionId, callToken } = authorizedCaller(ctx.mcpReq["_meta"]);
      await host.sessions.sendMessage(sessionId, callToken, args);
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
  if (name === SET_THREAD_TITLE || name === "create_thread") return { skip: true };
  if (name !== SEND_MESSAGE) return undefined;
  const { target, text } = parseMessage(args);
  const recipient = await context.host.sessions.messageTarget(
    caller(meta).sessionId,
    target,
    args as SpiritThreadMessage,
  );
  const { sameTree, providerChange } = recipient;
  if (sameTree && !providerChange) return { skip: true };
  const copy = resources[resolveSpiritLocale(locale)].approval;
  const title = !providerChange
    ? copy.sendMessage.title
    : sameTree
      ? copy.changeProvider.title
      : copy.changeProvider.sendTitle;
  const values = { thread: recipient.title || target, ...providerChange };
  return {
    title: title.replace(
      /\{\{(thread|provider|model)\}\}/gu,
      (_, key: keyof typeof values) => values[key] ?? "",
    ),
    ...(!sameTree ? { primaryText: text } : {}),
    ...(providerChange ? { requireConfirmation: true, body: copy.changeProvider.notice } : {}),
    ...(recipient.approvalToken ? { approvalToken: recipient.approvalToken } : {}),
  };
}
