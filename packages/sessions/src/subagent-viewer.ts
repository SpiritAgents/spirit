import type {
  LlmToolCall,
  StoredLlmMessageArchiveEntry,
  SubagentSessionArchiveEntry,
} from "@spiritagent/agent-core";
import {
  bodyAfterUserMessageMeta,
  llmMessageTextContent,
  senderThreadIdOfUserMessage,
} from "@spiritagent/agent-core";
import type { MessageSender } from "@spiritagent/api/types";

import { boundToolOutputExcerpt } from "./host/tool-output-excerpt.js";

/** Inner call IDs are local to a conversation. Qualify nested links for the root viewer. */
export function nestedThreadCallId(parentId: string, callId: string): string {
  return JSON.stringify([parentId, callId]);
}

export type SubagentViewerSessionStatus =
  | "bootstrapping"
  | "running"
  | "completed"
  | "failed"
  | "blocked";

export type SubagentViewerToolPhase =
  | "preview"
  | "pending-approval"
  | "running"
  | "succeeded"
  | "failed";

export interface SubagentViewerToolBlock {
  toolCallId?: string;
  toolName: string;
  phase: SubagentViewerToolPhase;
  headline: string;
  headlineDetail?: string;
  detailLines: string[];
  argsExcerpt?: string;
  outputExcerpt?: string;
}

export interface SubagentViewerMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  sender?: MessageSender;
  tool?: SubagentViewerToolBlock;
  aux?: { thinking?: string };
  pending: boolean;
}

export type SubagentLlmHistoryEntry =
  | StoredLlmMessageArchiveEntry
  | {
      role: string;
      content: unknown;
      toolCallId?: string;
      toolCalls?: LlmToolCall[];
    };

export interface BuildSubagentConversationSnapshotsOptions {
  sessionStatus: SubagentViewerSessionStatus;
  backgroundTaskNotifications?: SubagentSessionArchiveEntry["backgroundTaskNotifications"];
  externalSenders?: SubagentSessionArchiveEntry["externalSenders"];
  enrichToolBlock?: (input: {
    toolName: string;
    phase: SubagentViewerToolPhase;
    request: unknown;
    tool: SubagentViewerToolBlock;
  }) => SubagentViewerToolBlock;
}

function historyText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return llmMessageTextContent(content);
  }
  return "";
}

export function stripSubagentUserMessageTimestamp(content: string): string {
  return bodyAfterUserMessageMeta(content) ?? content;
}

/**
 * A subagent hears from its own user thread and that thread's subagents, unless mapped otherwise.
 * The task it starts with is not an internal message.
 */
function subagentMessageSender(
  stored: string,
  isTask: boolean,
  externalSenders: BuildSubagentConversationSnapshotsOptions["externalSenders"],
): { sender?: MessageSender } {
  const senderThreadId = senderThreadIdOfUserMessage(stored);
  if (!senderThreadId) {
    return {};
  }
  const thread = externalSenders?.[senderThreadId];
  if (thread) {
    return { sender: { kind: "thread", ...thread } };
  }
  return isTask ? {} : { sender: { kind: "internal" } };
}

function inferToolPhase(
  sessionStatus: SubagentViewerSessionStatus,
  hasOutput: boolean,
  isLastUnresolvedTool: boolean,
): SubagentViewerToolPhase {
  if (hasOutput) {
    return sessionStatus === "failed" ? "failed" : "succeeded";
  }
  if (sessionStatus === "failed") {
    return "failed";
  }
  if (sessionStatus === "blocked" && isLastUnresolvedTool) {
    return "pending-approval";
  }
  if (
    sessionStatus === "running" ||
    sessionStatus === "blocked" ||
    sessionStatus === "bootstrapping"
  ) {
    return "running";
  }
  return "succeeded";
}

function parseToolRequest(argumentsJson: string): unknown {
  const trimmed = argumentsJson.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function extractAssistantReasoningFromHistoryEntry(entry: SubagentLlmHistoryEntry): string {
  if (entry.role !== "assistant") {
    return "";
  }

  const providerState =
    "providerState" in entry &&
    entry.providerState &&
    typeof entry.providerState === "object" &&
    !Array.isArray(entry.providerState)
      ? (entry.providerState as Record<string, unknown>)
      : undefined;
  if (providerState) {
    for (const key of ["reasoning_content", "reasoningContent", "reasoning", "thinking"] as const) {
      const value = providerState[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }

  if (Array.isArray(entry.content)) {
    const reasoningParts: string[] = [];
    for (const part of entry.content) {
      if (!part || typeof part !== "object") {
        continue;
      }
      const record = part as Record<string, unknown>;
      if (record.type === "reasoning" && typeof record.text === "string" && record.text.trim()) {
        reasoningParts.push(record.text.trim());
      }
    }
    if (reasoningParts.length > 0) {
      return reasoningParts.join("\n\n");
    }
  }

  return "";
}

function pushAssistantThinkingMessage(
  messages: SubagentViewerMessage[],
  nextIdRef: { value: number },
  thinking: string,
): void {
  const trimmed = thinking.trim();
  if (!trimmed) {
    return;
  }
  messages.push({
    id: nextIdRef.value,
    role: "assistant",
    content: "",
    aux: { thinking: trimmed },
    pending: false,
  });
  nextIdRef.value += 1;
}

/** Archives can replace a notice without changing the number of notices. */
export function matchesSubagentNotices(
  contents: readonly string[],
  notifications: SubagentSessionArchiveEntry["backgroundTaskNotifications"],
): boolean {
  return (
    contents.length === (notifications?.length ?? 0) &&
    contents.every((content, index) => content === notifications?.[index]?.content)
  );
}

/** Legacy projected prompts have already had their user metadata stripped. */
export function projectedTaskNoticeMatcher(
  notifications: SubagentSessionArchiveEntry["backgroundTaskNotifications"],
) {
  const notices = new Set(
    notifications?.map(({ content }) => stripSubagentUserMessageTimestamp(content).trim()),
  );
  return (row: Pick<SubagentViewerMessage, "role" | "sender" | "content">, index: number) =>
    row.role === "user" && !row.sender && index > 0 && notices.has(row.content);
}

/** Harness notices are stored as user-role input to the model, not as prompts in the viewer. */
export function subagentPromptMatcher(
  notifications: SubagentSessionArchiveEntry["backgroundTaskNotifications"],
) {
  const notices = new Set(notifications?.map((notice) => notice.content));
  return (entry: SubagentLlmHistoryEntry) => {
    if (entry.role !== "user") return false;
    if (!notices.size) return true;
    const content = entry.content;
    return !(
      Array.isArray(content) &&
      content.length === 1 &&
      content[0]?.source === "harness" &&
      notices.has(content[0].text)
    );
  };
}

export function buildSubagentConversationSnapshots(
  llmHistory: ReadonlyArray<SubagentLlmHistoryEntry>,
  options: BuildSubagentConversationSnapshotsOptions,
): SubagentViewerMessage[] {
  const toolOutputs = new Map<string, string>();
  for (const entry of llmHistory) {
    if (entry.role !== "tool") {
      continue;
    }
    const toolCallId = entry.toolCallId?.trim();
    if (!toolCallId) {
      continue;
    }
    toolOutputs.set(toolCallId, historyText(entry.content));
  }

  const unresolvedToolCallIds = new Set<string>();
  for (const entry of llmHistory) {
    if (entry.role !== "assistant") {
      continue;
    }
    for (const toolCall of entry.toolCalls ?? []) {
      const id = toolCall.id?.trim();
      if (!id) {
        continue;
      }
      if (!toolOutputs.get(id)?.trim()) {
        unresolvedToolCallIds.add(id);
      }
    }
  }

  let lastUnresolvedToolCallId: string | undefined;
  for (let index = llmHistory.length - 1; index >= 0; index -= 1) {
    const entry = llmHistory[index];
    if (entry?.role !== "assistant") {
      continue;
    }
    const toolCalls = entry.toolCalls ?? [];
    for (let toolIndex = toolCalls.length - 1; toolIndex >= 0; toolIndex -= 1) {
      const id = toolCalls[toolIndex]?.id?.trim();
      if (id && unresolvedToolCallIds.has(id)) {
        lastUnresolvedToolCallId = id;
        break;
      }
    }
    if (lastUnresolvedToolCallId) {
      break;
    }
  }

  const isPrompt = subagentPromptMatcher(options.backgroundTaskNotifications);
  const task = llmHistory.find(isPrompt);
  const messages: SubagentViewerMessage[] = [];
  const nextIdRef = { value: 1 };

  for (const entry of llmHistory) {
    if (entry.role === "tool") {
      continue;
    }

    if (entry.role === "user") {
      if (!isPrompt(entry)) continue;
      const stored = historyText(entry.content);
      const content = stripSubagentUserMessageTimestamp(stored).trim();
      if (!content) {
        continue;
      }
      messages.push({
        id: nextIdRef.value,
        role: "user",
        content,
        ...subagentMessageSender(stored, entry === task, options.externalSenders),
        pending: false,
      });
      nextIdRef.value += 1;
      continue;
    }

    if (entry.role !== "assistant") {
      continue;
    }

    const toolCalls = entry.toolCalls ?? [];
    const text = historyText(entry.content).trim();
    const reasoning = extractAssistantReasoningFromHistoryEntry(entry);

    if (toolCalls.length > 0) {
      if (reasoning && reasoning !== text) {
        pushAssistantThinkingMessage(messages, nextIdRef, reasoning);
      }
      if (text) {
        messages.push({
          id: nextIdRef.value,
          role: "assistant",
          content: text,
          pending: false,
        });
        nextIdRef.value += 1;
      }

      for (const toolCall of toolCalls) {
        const toolCallId = toolCall.id?.trim();
        const output = toolCallId ? toolOutputs.get(toolCallId) : undefined;
        const hasOutput = Boolean(output?.trim());
        const isLastUnresolvedTool = Boolean(toolCallId && toolCallId === lastUnresolvedToolCallId);
        const phase = inferToolPhase(options.sessionStatus, hasOutput, isLastUnresolvedTool);
        const request = parseToolRequest(toolCall.argumentsJson);
        let tool: SubagentViewerToolBlock = {
          toolCallId,
          toolName: toolCall.name,
          phase,
          headline: toolCall.name,
          detailLines: [],
          argsExcerpt: toolCall.argumentsJson.trim(),
          ...(output ? { outputExcerpt: boundToolOutputExcerpt(output.trim()) } : {}),
        };
        if (options.enrichToolBlock) {
          tool = options.enrichToolBlock({
            toolName: toolCall.name,
            phase,
            request,
            tool,
          });
        }
        messages.push({
          id: nextIdRef.value,
          role: "assistant",
          content: "",
          tool,
          pending: phase === "running" || phase === "preview" || phase === "pending-approval",
        });
        nextIdRef.value += 1;
      }
      continue;
    }

    if (text) {
      if (reasoning && reasoning !== text) {
        pushAssistantThinkingMessage(messages, nextIdRef, reasoning);
      }
      messages.push({
        id: nextIdRef.value,
        role: "assistant",
        content: text,
        pending: false,
      });
      nextIdRef.value += 1;
    } else if (reasoning) {
      pushAssistantThinkingMessage(messages, nextIdRef, reasoning);
    }
  }

  return messages;
}

export function resolveSubagentPromptFromTaskFields(input: {
  task?: string;
  contextSummary?: string;
  title?: string;
}): string {
  const task = input.task?.trim();
  if (task) {
    return task;
  }
  const contextSummary = input.contextSummary?.trim();
  if (contextSummary) {
    return contextSummary;
  }
  return input.title?.trim() ?? "";
}
