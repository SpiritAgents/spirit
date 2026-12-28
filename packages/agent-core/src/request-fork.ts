import {
  isJsonObject,
  type ProviderChatCapability,
  type ProviderForkPurpose,
  type ProviderTurnRequest,
  type ProviderUsage,
} from "@spiritagent/provider";
import { USE_SAME_LANGUAGE_AS_USER_MESSAGE_RULE } from "./user-message-language.js";

export type ForkRequestContext = Omit<ProviderTurnRequest, "signal" | "purpose">;

type ForkResult = (
  | { outcome: "text"; text: string }
  | { outcome: "invalid" | "tool" | "cancelled" }
  | { outcome: "failed"; error?: string }
) & { usage?: ProviderUsage };

// Keep the original request prefix, including tool definitions, for prompt caching.
// Never enter the agent loop: even a partial tool call can trigger early execution.
export async function sampleFork(
  chat: ProviderChatCapability,
  context: ForkRequestContext,
  purpose: ProviderForkPurpose,
  instruction: string,
  signal: AbortSignal,
  onTextDelta?: (delta: string) => void,
): Promise<ForkResult> {
  let usage: ProviderUsage | undefined;
  const result = (value: ForkResult): ForkResult => (usage ? { ...value, usage } : value);
  if (signal.aborted) return { outcome: "cancelled" };
  try {
    for await (const event of chat.streamTurn({
      ...context,
      purpose,
      signal,
      messages: [
        ...context.messages,
        { role: "user", content: [{ type: "text", text: instruction }] },
      ],
    })) {
      if (signal.aborted) return result({ outcome: "cancelled" });
      if (event.type === "usage") usage = event.usage;
      else if (event.type === "error")
        return result({ outcome: "failed", error: event.error.message });
      else if (event.type === "finish") {
        usage = event.result.usage;
        const { assistant, finishReason } = event.result;
        if (
          assistant.toolCalls?.length ||
          assistant.content.some(
            (part) => part.type === "tool-call" || part.type === "provider-tool",
          ) ||
          finishReason === "tool-calls"
        )
          return result({ outcome: "tool" });
        if (finishReason !== "stop") return result({ outcome: "invalid" });
        return result({
          outcome: "text",
          text: assistant.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
        });
      } else if (event.type === "text-delta") {
        onTextDelta?.(event.delta);
      } else if (event.type !== "reasoning-delta") {
        return result({ outcome: "tool" });
      }
    }
  } catch (error) {
    if (signal.aborted) return result({ outcome: "cancelled" });
    return result({
      outcome: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return result({ outcome: signal.aborted ? "cancelled" : "failed" });
}

async function sampleForkJson(
  chat: ProviderChatCapability,
  context: ForkRequestContext,
  purpose: "session-title" | "worktree-naming",
  instruction: string,
  signal: AbortSignal,
) {
  const result = await sampleFork(chat, context, purpose, instruction, signal);
  signal.throwIfAborted();
  if (result.outcome === "failed" && result.error) throw new Error(result.error);
  if (result.outcome !== "text")
    throw new Error(`Invalid ${purpose} response (${result.outcome}).`);
  let value: unknown;
  try {
    value = JSON.parse(result.text);
  } catch {
    // Parse errors can contain fragments of private model output.
  }
  if (!isJsonObject(value)) throw new Error(`Expected a JSON object for ${purpose}.`);
  return value;
}

export async function sampleSessionTitle(
  chat: ProviderChatCapability,
  context: ForkRequestContext,
  signal: AbortSignal,
): Promise<string> {
  const result = await sampleForkJson(
    chat,
    context,
    "session-title",
    [
      "Name this conversation from the user's first message and any attachments. Do not continue the task or call tools.",
      USE_SAME_LANGUAGE_AS_USER_MESSAGE_RULE,
      'Return only {"title":"…"} with a concise title of at most 40 characters, without trailing punctuation.',
    ].join("\n"),
    signal,
  );
  if (typeof result.title !== "string" || Object.keys(result).length !== 1)
    throw new Error("Expected one conversation title.");
  return result.title;
}

export async function sampleWorktreeNames(
  chat: ProviderChatCapability,
  context: ForkRequestContext,
  input: { task: string; baseBranch: string; repoRoot: string },
  signal: AbortSignal,
) {
  const result = await sampleForkJson(
    chat,
    context,
    "worktree-naming",
    [
      "Name a Git worktree and branch for the task below. Do not start the task or call tools.",
      'Return only {"worktreeName":"spirit-<slug>","branchName":"spirit/<slug>"} using a short English kebab-case task slug.',
      `Repository: ${input.repoRoot}`,
      `Base branch: ${input.baseBranch}`,
      `Task: ${input.task.trim()}`,
    ].join("\n"),
    signal,
  );
  if (Object.keys(result).length !== 2) throw new Error("Expected one worktree and branch name.");
  return { worktreeName: result.worktreeName, branchName: result.branchName };
}
