import { spreadMessageSender } from "../message-sender.js";
import {
  bodyAfterUserMessageMeta,
  senderThreadIdOfUserMessage,
  type BackgroundTaskNotification,
  type BackgroundTaskRecord,
  type ChatArchive,
} from "@spiritagent/agent-core";

type ArchivedLlmEntry = ChatArchive["llmHistory"][number];

import {
  backgroundTaskNotificationTool,
  flattenExecuteCodeLine,
} from "../lib/background-task-display.js";
import type {
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  ToolBlockSnapshot,
  MessageSender,
} from "@spiritagent/api/types";
import { normalizeLocalizedToolCardHeadlines } from "@spiritagent/api/lib/tool-card-headlines";
import {
  timelinePersistedSnapshotToMessages,
  type PersistedDesktopTimelineTurnSnapshot,
} from "./chat-schema.js";
import {
  applyToolCallSummaryCopy,
  toolArtifactPaths,
  normalizeMessageAuxSnapshot,
  normalizeToolBlockSnapshot,
  toolCallSummaryForPhase,
  toolCardSummaryCopy,
} from "./message-ordering.js";

export interface ProjectSessionConversationInput {
  timeline?: unknown[] | undefined;
  presentationEntries?: unknown[] | undefined;
  llmHistory?: ChatArchive["llmHistory"] | undefined;
  taskNotifications?: unknown[] | undefined;
  /** Classifies the sender recorded in `llmHistory`, for sessions without a stored timeline. */
  resolveSender?: ((senderThreadId: string) => MessageSender) | undefined;
  /** Current title of a thread. Stored messages keep the title from when they were sent. */
  threadTitle?: ((threadId: string) => string | undefined) | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractMessageText(content: ArchivedLlmEntry["content"] | unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    if (isRecord(part) && part["type"] === "text") {
      const text = readString(part["text"]);
      if (text && text.length > 0) {
        parts.push(text);
      }
    }
  }
  return parts.join("\n");
}

function parseShellToolResult(output: string): {
  command?: string;
  hasExitCode: boolean;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  output?: string;
} | null {
  const trimmed = output.trim();
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }
    const hasExitCode = "exitCode" in parsed;
    const rawExitCode = parsed["exitCode"];
    const exitCode =
      typeof rawExitCode === "number" || rawExitCode === null ? rawExitCode : undefined;
    const command = readNonEmptyString(parsed["command"]);
    const stdout = readString(parsed["stdout"]);
    const stderr = readString(parsed["stderr"]);
    const combined = readString(parsed["output"]);
    if (
      !hasExitCode &&
      !command &&
      stdout === undefined &&
      stderr === undefined &&
      combined === undefined
    ) {
      return null;
    }
    return { command, hasExitCode, exitCode, stdout, stderr, output: combined };
  } catch {
    return null;
  }
}

function normalizeShellOutputText(output: string): {
  text: string;
  failed: boolean;
  command?: string;
} {
  const parsed = parseShellToolResult(output);
  if (!parsed) {
    return { text: output, failed: false };
  }
  const failed = parsed.hasExitCode && parsed.exitCode !== 0;
  const pieces: string[] = [];
  if (parsed.output && parsed.output.trim()) {
    pieces.push(parsed.output.trimEnd());
  } else {
    if (parsed.stdout && parsed.stdout.trim()) {
      pieces.push(parsed.stdout.trimEnd());
    }
    if (parsed.stderr && parsed.stderr.trim()) {
      pieces.push(parsed.stderr.trimEnd());
    }
  }
  return {
    text: pieces.join("\n"),
    failed,
    command: parsed.command,
  };
}

function normalizePersistedToolBlock(tool: ToolBlockSnapshot): ToolBlockSnapshot {
  const normalized = normalizeToolBlockSnapshot(tool) ?? tool;
  if (
    normalized.toolName === "shell" &&
    (normalized.phase === "succeeded" || normalized.phase === "failed") &&
    normalized.outputExcerpt
  ) {
    const parsed = normalizeShellOutputText(normalized.outputExcerpt);
    if (parsed.text !== normalized.outputExcerpt || parsed.command || parsed.failed) {
      return {
        ...normalized,
        ...(parsed.text ? { outputExcerpt: parsed.text } : {}),
        ...(parsed.failed ? { phase: "failed" } : {}),
      };
    }
  }
  return normalized;
}

function sanitizePersistedMessage(
  message: ConversationMessageSnapshot,
): ConversationMessageSnapshot | undefined {
  if (message.pending) {
    return undefined;
  }
  if (message.role === "user") {
    const content = message.content.trim();
    if (!content && !message.localFileAttachments?.length) {
      return undefined;
    }
    return {
      ...message,
      content,
      pending: false,
    };
  }

  const tool = message.tool ? normalizePersistedToolBlock(message.tool) : undefined;
  if (tool) {
    return {
      ...message,
      content: "",
      tool,
      pending: false,
    };
  }

  const aux = normalizeMessageAuxSnapshot(message.aux);
  const content = message.content.trim();
  if (!content && !aux) {
    return undefined;
  }
  return {
    ...message,
    content,
    ...(aux ? { aux } : {}),
    pending: false,
  };
}

function hydrateTimelineMessages(timeline: unknown[]): ConversationMessageSnapshot[] {
  const validTurns = timeline.filter((turn): turn is PersistedDesktopTimelineTurnSnapshot =>
    isRecord(turn),
  );
  if (validTurns.length === 0) {
    return [];
  }
  // Drop standalone-subagent-status rows that carry no assistant text/aux so CLI and Desktop stay aligned.
  const filteredTurns: PersistedDesktopTimelineTurnSnapshot[] = validTurns.map((turn) => ({
    ...turn,
    segments: Array.isArray(turn.segments)
      ? turn.segments.map((segment) => ({
          ...segment,
          rows: Array.isArray(segment.rows)
            ? segment.rows.filter((row) => row && row.kind !== "standalone-subagent-status")
            : [],
        }))
      : [],
  }));

  const hydrated = timelinePersistedSnapshotToMessages(filteredTurns);
  const out: ConversationMessageSnapshot[] = [];
  for (const message of hydrated) {
    const clean = sanitizePersistedMessage(message);
    if (clean) {
      out.push(clean);
    }
  }
  return out;
}

function providerStateToAux(providerState: unknown): MessageAuxSnapshot | undefined {
  if (!isRecord(providerState)) {
    return undefined;
  }
  const thinking =
    readNonEmptyString(providerState["thinking"]) ?? readNonEmptyString(providerState["reasoning"]);
  const compaction = readNonEmptyString(providerState["compaction"]);
  if (!thinking && !compaction) {
    return undefined;
  }
  return {
    ...(thinking ? { thinking } : {}),
    ...(compaction ? { compaction } : {}),
  };
}

function parseToolArguments(argsJson: string): unknown {
  try {
    return JSON.parse(argsJson);
  } catch {
    // Streaming arguments can be incomplete.
    return undefined;
  }
}

function formatToolHeadline(toolName: string, request: unknown): string {
  const fromRecord = (record: Record<string, unknown>): string | undefined => {
    const command = readNonEmptyString(record["command"]);
    if (command) {
      return command;
    }
    const filePath = readNonEmptyString(record["path"]) ?? readNonEmptyString(record["filePath"]);
    if (filePath) {
      return filePath;
    }
    const query = readNonEmptyString(record["query"]) ?? readNonEmptyString(record["pattern"]);
    if (query) {
      return query;
    }
    return undefined;
  };
  return (isRecord(request) ? fromRecord(request) : undefined) ?? toolName;
}

function buildToolSnapshotFromCall(input: {
  toolCallId?: string;
  parentToolCallId?: string;
  toolName: string;
  argumentsJson: string;
  request?: unknown;
  mcpToolResultDetail?: string;
  outputText?: string;
  artifacts?: unknown;
  failed?: boolean;
  providerTool?: unknown;
  suppressExpand?: boolean;
}): ToolBlockSnapshot {
  const providerTool = isRecord(input.providerTool) ? input.providerTool : undefined;
  const headlines = normalizeLocalizedToolCardHeadlines(providerTool?.["headlines"]);
  const argsExcerpt = input.argumentsJson.trim() || undefined;
  const request = input.request ?? parseToolArguments(input.argumentsJson);
  const preview = input.outputText === undefined;
  let outputExcerpt = input.outputText?.trim() || undefined;
  let failed = Boolean(input.failed);
  if (input.toolName === "shell" && input.outputText !== undefined) {
    const parsed = normalizeShellOutputText(input.outputText);
    failed ||= parsed.failed;
    outputExcerpt = parsed.text.trim() || outputExcerpt;
  }

  const snapshot: ToolBlockSnapshot = {
    ...toolArtifactPaths(input.artifacts),
    ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
    ...(input.parentToolCallId ? { parentToolCallId: input.parentToolCallId } : {}),
    toolName: input.toolName,
    phase: preview ? "preview" : failed ? "failed" : "succeeded",
    headline: formatToolHeadline(input.toolName, request),
    detailLines: [],
    ...(argsExcerpt ? { argsExcerpt } : {}),
    ...(outputExcerpt ? { outputExcerpt } : {}),
    ...(input.suppressExpand !== undefined && (preview || (!failed && input.suppressExpand))
      ? { suppressExpand: input.suppressExpand }
      : {}),
  };
  // Harness history serializes the complete, normalized request. Reuse the same
  // localized labels and details as the live turn, including tool-specific UI.
  if (headlines) {
    return applyToolCallSummaryCopy(
      snapshot,
      toolCardSummaryCopy(
        headlines,
        input.toolName,
        preview ? "running" : snapshot.phase,
        readString(providerTool?.["detail"]),
      ),
    );
  }
  if (isRecord(request) && request.name === input.toolName) {
    const summary = toolCallSummaryForPhase(
      preview ? "running" : snapshot.phase,
      input.toolName,
      request,
      { executionOutput: input.outputText },
    );
    return applyToolCallSummaryCopy(snapshot, summary, input.mcpToolResultDetail);
  }
  return snapshot;
}

const BACKGROUND_TASK_DEFAULT_COPY: Record<string, string> = {
  "tool.backgroundTaskName_execute": "Execute",
  "tool.backgroundTaskName_task": "Task",
  "tool.backgroundTaskStatus_completed": "{{task}} Completed",
  "tool.backgroundTaskStatus_failed": "{{task}} Failed",
  "tool.backgroundTaskStatus_stopped": "{{task}} Stopped",
  "tool.backgroundTaskStatus_interrupted": "{{task}} Interrupted",
  "tool.backgroundOutputUnavailable": "Output is unavailable: {{error}}",
};

function translateBackgroundTaskDefault(
  key: string,
  options?: { task?: string; error?: string },
): string {
  const template = BACKGROUND_TASK_DEFAULT_COPY[key] ?? key;
  return template
    .replaceAll("{{task}}", options?.task ?? "Task")
    .replaceAll("{{error}}", options?.error ?? "");
}

function createTaskNoticeLookup(notifications: readonly unknown[]) {
  const byContent = new Map<string, Record<string, unknown>>();
  // Avoid hashing a user prompt when no indexed notice has its length.
  const lengths = new Set<number>();
  let next = 0;
  return (text: string) => {
    const match = lengths.has(text.length) ? byContent.get(text) : undefined;
    if (match) return match;

    // Stop at the first match, even if its task is malformed. Later entries may never be needed.
    while (next < notifications.length) {
      const notice = notifications[next++];
      if (!isRecord(notice)) continue;
      const content = readString(notice["content"]);
      if (content === undefined || byContent.has(content)) continue;
      lengths.add(content.length);
      byContent.set(content, notice);
      if (content === text) return notice;
    }
    return undefined;
  };
}

function buildTaskNoticeToolSnapshot(
  notice: Record<string, unknown>,
): ToolBlockSnapshot | undefined {
  const rawTask = isRecord(notice["task"]) ? notice["task"] : undefined;
  if (!rawTask) {
    return undefined;
  }
  const eventId =
    readNonEmptyString(rawTask["terminalEventId"]) ?? readNonEmptyString(rawTask["id"]);
  if (!eventId) {
    return undefined;
  }
  const kind: BackgroundTaskRecord["kind"] = "execute";
  const rawStatus = readNonEmptyString(rawTask["status"]);
  const status: BackgroundTaskRecord["status"] =
    rawStatus === "starting" ||
    rawStatus === "running" ||
    rawStatus === "blocked" ||
    rawStatus === "waiting-for-background" ||
    rawStatus === "completed" ||
    rawStatus === "failed" ||
    rawStatus === "stopped" ||
    rawStatus === "interrupted"
      ? rawStatus
      : "completed";
  const input = readString(rawTask["input"]) ?? "";
  const argumentsJson = readString(rawTask["argumentsJson"]) ?? "";
  const error = readNonEmptyString(rawTask["error"]);
  const outputObj = isRecord(notice["output"]) ? notice["output"] : undefined;
  const outputText = readString(outputObj?.["text"]);
  const output =
    outputText !== undefined
      ? { text: outputText, truncated: outputObj?.["truncated"] === true }
      : undefined;
  const outputError = readNonEmptyString(notice["outputError"]);
  const restored = notice["restored"] === true;

  const rawOwner = isRecord(rawTask["owner"]) ? rawTask["owner"] : undefined;
  const owner = {
    id: readString(rawOwner?.["id"]) ?? "",
    pid:
      typeof rawOwner?.["pid"] === "number" && Number.isFinite(rawOwner["pid"])
        ? rawOwner["pid"]
        : 0,
  };
  const parentTaskId = readNonEmptyString(rawTask["parentTaskId"]);
  const endedAtUnixMs =
    typeof rawTask["endedAtUnixMs"] === "number" && Number.isFinite(rawTask["endedAtUnixMs"])
      ? rawTask["endedAtUnixMs"]
      : undefined;
  const elapsedApproximate =
    typeof rawTask["elapsedApproximate"] === "boolean" ? rawTask["elapsedApproximate"] : undefined;
  const exitCode =
    typeof rawTask["exitCode"] === "number" && Number.isFinite(rawTask["exitCode"])
      ? rawTask["exitCode"]
      : undefined;
  const sessionId = readNonEmptyString(rawTask["sessionId"]);
  const sessionTranscript = readNonEmptyString(rawTask["sessionTranscript"]);
  const model = readNonEmptyString(rawTask["model"]);
  const worktreePath = readNonEmptyString(rawTask["worktreePath"]);
  const worktreeBranch = readNonEmptyString(rawTask["worktreeBranch"]);
  const finalOutputPreview = readString(rawTask["finalOutputPreview"]);
  const notificationDelivered =
    typeof rawTask["notificationDelivered"] === "boolean"
      ? rawTask["notificationDelivered"]
      : undefined;

  const normalizedTask: BackgroundTaskRecord = {
    version: 1,
    id: readNonEmptyString(rawTask["id"]) ?? eventId,
    runtimeId: readString(rawTask["runtimeId"]) ?? "",
    toolCallId: readString(rawTask["toolCallId"]) ?? "",
    kind,
    input,
    argumentsJson,
    owner,
    ownerSessionId: readString(rawTask["ownerSessionId"]) ?? "",
    status,
    background: rawTask["background"] !== false,
    outputPath: readString(rawTask["outputPath"]) ?? "",
    startedAtUnixMs:
      typeof rawTask["startedAtUnixMs"] === "number" && Number.isFinite(rawTask["startedAtUnixMs"])
        ? rawTask["startedAtUnixMs"]
        : 0,
    updatedAtUnixMs:
      typeof rawTask["updatedAtUnixMs"] === "number" && Number.isFinite(rawTask["updatedAtUnixMs"])
        ? rawTask["updatedAtUnixMs"]
        : 0,
    elapsedMs:
      typeof rawTask["elapsedMs"] === "number" && Number.isFinite(rawTask["elapsedMs"])
        ? rawTask["elapsedMs"]
        : 0,
    terminalEventId: eventId,
    ...(parentTaskId ? { parentTaskId } : {}),
    ...(endedAtUnixMs !== undefined ? { endedAtUnixMs } : {}),
    ...(elapsedApproximate !== undefined ? { elapsedApproximate } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(error ? { error } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(sessionTranscript ? { sessionTranscript } : {}),
    ...(model ? { model } : {}),
    ...(worktreePath ? { worktreePath } : {}),
    ...(worktreeBranch ? { worktreeBranch } : {}),
    ...(finalOutputPreview !== undefined ? { finalOutputPreview } : {}),
    ...(notificationDelivered !== undefined ? { notificationDelivered } : {}),
  };

  const notification: BackgroundTaskNotification = {
    task: normalizedTask,
    content: readString(notice["content"]) ?? "",
    restored,
    ...(output ? { output } : {}),
    ...(outputError ? { outputError } : {}),
  };

  const tool = backgroundTaskNotificationTool(notification, translateBackgroundTaskDefault);
  if (!tool.headlineDetail) {
    const flattened = flattenExecuteCodeLine(input);
    if (flattened) {
      tool.headlineDetail = flattened;
    }
  }
  return tool;
}

function projectFromLlmHistory(
  llmHistory: ChatArchive["llmHistory"],
  taskNotifications: unknown[],
  resolveSender: ProjectSessionConversationInput["resolveSender"],
): ConversationMessageSnapshot[] {
  const messages: ConversationMessageSnapshot[] = [];
  const firstPrompt = llmHistory.find((entry) => entry?.role === "user");
  let nextId = 1;
  let index = 0;

  const noticeForText =
    firstPrompt && taskNotifications.length ? createTaskNoticeLookup(taskNotifications) : undefined;

  while (index < llmHistory.length) {
    const entry = llmHistory[index];
    if (!entry) {
      index += 1;
      continue;
    }

    if (entry.role === "user") {
      const text = extractMessageText(entry.content);
      const matchedNotice = noticeForText?.(text);
      if (matchedNotice) {
        const noticeTool = buildTaskNoticeToolSnapshot(matchedNotice);
        if (noticeTool) {
          messages.push({
            id: nextId++,
            role: "assistant",
            content: "",
            tool: noticeTool,
            pending: false,
          });
          index += 1;
          continue;
        }
      }
      const content = bodyAfterUserMessageMeta(text) ?? text;
      const senderThreadId = senderThreadIdOfUserMessage(text);
      const sender = senderThreadId ? resolveSender?.(senderThreadId) : undefined;
      // The task a subagent starts with is not an internal message.
      const isTask = entry === firstPrompt && sender?.kind === "internal";
      if (content.trim().length > 0) {
        messages.push({
          id: nextId++,
          role: "user",
          content,
          ...(sender && !isTask ? { sender } : {}),
          pending: false,
        });
      }
      index += 1;
      continue;
    }

    if (entry.role === "assistant") {
      let nextIndex = index + 1;
      const toolCalls = Array.isArray(entry.toolCalls) ? entry.toolCalls : [];
      if (toolCalls.length > 0) {
        const outputsById = new Map<string, ArchivedLlmEntry>();
        while (nextIndex < llmHistory.length && llmHistory[nextIndex]?.role === "tool") {
          const toolMsg = llmHistory[nextIndex];
          if (toolMsg?.toolCallId && !outputsById.has(toolMsg.toolCallId)) {
            outputsById.set(toolMsg.toolCallId, toolMsg);
          }
          nextIndex += 1;
        }

        for (const call of toolCalls) {
          if (call.name === "todo_write") {
            continue;
          }
          const toolOut = outputsById.get(call.id);
          const outputText = toolOut ? extractMessageText(toolOut.content) : undefined;
          messages.push({
            id: nextId++,
            role: "assistant",
            content: "",
            tool: buildToolSnapshotFromCall({
              toolCallId: call.id,
              toolName: call.name,
              argumentsJson: call.argumentsJson ?? "",
              outputText,
              providerTool:
                toolOut?.providerState?.harnessActivity === true
                  ? toolOut.providerState.providerTool
                  : undefined,
              failed:
                toolOut?.providerState?.harnessActivity === true &&
                toolOut.providerState.failed === true,
            }),
            pending: false,
          });
        }
      }

      const content = extractMessageText(entry.content);
      const aux = providerStateToAux(entry.providerState);
      if (content.trim().length > 0 || aux) {
        messages.push({
          id: nextId++,
          role: "assistant",
          content,
          ...(aux ? { aux } : {}),
          pending: false,
        });
      }

      index = nextIndex;
      continue;
    }

    index += 1;
  }

  return messages;
}

function replayPresentationEntries(
  baseMessages: ConversationMessageSnapshot[],
  entries: unknown[],
): ConversationMessageSnapshot[] {
  if (entries.length === 0) {
    return baseMessages;
  }
  const messages = baseMessages.map((msg) => ({ ...msg }));
  const toolIndexByCallId = new Map<string, number>();
  for (let i = 0; i < messages.length; i += 1) {
    const callId = messages[i]?.tool?.toolCallId;
    if (callId && !toolIndexByCallId.has(callId)) {
      toolIndexByCallId.set(callId, i);
    }
  }
  let nextId = messages.reduce((max, msg) => Math.max(max, msg.id), 0) + 1;
  let activeAssistantIndex: number | undefined;

  const ensureActiveAssistant = (): number => {
    if (activeAssistantIndex !== undefined && messages[activeAssistantIndex]) {
      return activeAssistantIndex;
    }
    const idx = messages.length;
    messages.push({
      id: nextId++,
      role: "assistant",
      content: "",
      pending: false,
    });
    activeAssistantIndex = idx;
    return idx;
  };

  const upsertTool = (tool: ToolBlockSnapshot): void => {
    if (tool.toolCallId) {
      const existing = toolIndexByCallId.get(tool.toolCallId);
      if (existing !== undefined) {
        const previousParentId = messages[existing]!.tool?.parentToolCallId;
        const mergedTool: ToolBlockSnapshot =
          !tool.parentToolCallId && previousParentId
            ? { ...tool, parentToolCallId: previousParentId }
            : tool;
        messages[existing] = {
          ...messages[existing]!,
          tool: mergedTool,
          pending: false,
        };
        return;
      }
    }
    const idx = messages.length;
    messages.push({
      id: nextId++,
      role: "assistant",
      content: "",
      tool,
      pending: false,
    });
    if (tool.toolCallId) {
      toolIndexByCallId.set(tool.toolCallId, idx);
    }
  };

  for (const rawEntry of entries) {
    if (!isRecord(rawEntry)) {
      continue;
    }
    if (rawEntry["kind"] === "user") {
      const text = readString(rawEntry["text"]);
      if (text !== undefined && text.trim().length > 0) {
        messages.push({
          id: nextId++,
          role: "user",
          content: text,
          ...spreadMessageSender(rawEntry["sender"]),
          pending: false,
        });
        activeAssistantIndex = undefined;
      }
      continue;
    }

    if (rawEntry["kind"] !== "runtime" || !isRecord(rawEntry["event"])) {
      continue;
    }
    const event = rawEntry["event"];
    const eventKind = readString(event["kind"]);
    switch (eventKind) {
      case "begin-assistant-response": {
        activeAssistantIndex = messages.length;
        messages.push({
          id: nextId++,
          role: "assistant",
          content: "",
          pending: false,
        });
        break;
      }
      case "assistant-chunk": {
        const text = readString(event["text"]) ?? "";
        if (
          activeAssistantIndex !== undefined &&
          messages.slice(activeAssistantIndex + 1).some((entry) => Boolean(entry.tool))
        ) {
          activeAssistantIndex = undefined;
        }
        const idx = ensureActiveAssistant();
        messages[idx]!.content += text;
        break;
      }
      case "replace-pending-assistant": {
        const text = readString(event["text"]) ?? "";
        if (
          activeAssistantIndex !== undefined &&
          messages.slice(activeAssistantIndex + 1).some((entry) => Boolean(entry.tool))
        ) {
          activeAssistantIndex = undefined;
        }
        const idx = ensureActiveAssistant();
        messages[idx]!.content = text;
        break;
      }
      case "update-pending-assistant-thinking":
      case "assistant-thinking-segment-finalized": {
        const text = readNonEmptyString(event["text"]);
        if (!text) {
          break;
        }
        if (
          activeAssistantIndex !== undefined &&
          messages.slice(activeAssistantIndex + 1).some((entry) => Boolean(entry.tool))
        ) {
          activeAssistantIndex = undefined;
        }
        const current =
          activeAssistantIndex !== undefined ? messages[activeAssistantIndex] : undefined;
        if (current && !current.content.trim()) {
          messages[activeAssistantIndex!] = {
            ...current,
            aux: { ...current.aux, thinking: text },
          };
          if (eventKind === "assistant-thinking-segment-finalized") {
            activeAssistantIndex = undefined;
          }
        } else {
          const idx = messages.length;
          messages.push({
            id: nextId++,
            role: "assistant",
            content: "",
            aux: { thinking: text },
            pending: false,
          });
          activeAssistantIndex =
            eventKind === "assistant-thinking-segment-finalized" ? undefined : idx;
        }
        break;
      }
      case "background-compaction-completed": {
        const text = readNonEmptyString(event["text"]);
        if (text)
          messages.push({
            id: nextId++,
            role: "assistant",
            content: "",
            pending: false,
            aux: { compaction: text },
          });
        break;
      }
      case "update-pending-assistant-compaction": {
        const text = readNonEmptyString(event["text"]);
        if (
          activeAssistantIndex !== undefined &&
          messages.slice(activeAssistantIndex + 1).some((entry) => Boolean(entry.tool))
        ) {
          activeAssistantIndex = undefined;
        }
        if (text && activeAssistantIndex !== undefined && messages[activeAssistantIndex]) {
          const current = messages[activeAssistantIndex]!;
          const completedAt = readNonEmptyString(event["manualCompletedAt"]);
          messages[activeAssistantIndex] = {
            ...current,
            ...(completedAt ? { turnCompletedAt: completedAt, turnOutcome: "completed" } : {}),
            aux: {
              ...current.aux,
              compaction: text,
              ...(completedAt ? { manualCompaction: true } : {}),
            },
          };
        }
        break;
      }
      case "assistant-response-completed": {
        activeAssistantIndex = undefined;
        break;
      }
      case "remove-pending-assistant": {
        if (activeAssistantIndex !== undefined) {
          const current = messages[activeAssistantIndex];
          if (current) {
            // Clearing content lets the trailing filter drop empty assistant messages without
            // shifting indices tracked by toolIndexByCallId.
            current.content = "";
          }
          activeAssistantIndex = undefined;
        }
        break;
      }
      case "tool-call-started": {
        const toolName = readString(event["toolName"]) ?? "";
        if (toolName === "todo_write") {
          break;
        }
        const toolCallId = readNonEmptyString(event["toolCallId"]);
        const parentToolCallId = readNonEmptyString(event["parentToolCallId"]);
        const reqJson = event["request"] !== undefined ? JSON.stringify(event["request"]) : "";
        upsertTool({
          ...buildToolSnapshotFromCall({
            toolCallId,
            parentToolCallId,
            toolName,
            argumentsJson: reqJson,
            request: event["request"],
            providerTool: isRecord(event["hostUi"]) ? event["hostUi"]["providerTool"] : undefined,
          }),
          phase: "running",
        });
        break;
      }
      case "tool-execution-finished": {
        const execution = isRecord(event["execution"]) ? event["execution"] : undefined;
        if (!execution) {
          break;
        }
        const toolName = readString(execution["toolName"]) ?? "";
        if (toolName === "todo_write") {
          break;
        }
        const toolCallId = readNonEmptyString(execution["toolCallId"]);
        const parentToolCallId = readNonEmptyString(execution["parentToolCallId"]);
        const reqJson =
          execution["request"] !== undefined ? JSON.stringify(execution["request"]) : "";
        const outputText = readString(execution["output"]) ?? "";
        const failed = Boolean(execution["failed"]);
        const hostUi = isRecord(execution["hostUi"]) ? execution["hostUi"] : undefined;
        const providerTool = isRecord(hostUi?.["providerTool"])
          ? hostUi!["providerTool"]
          : undefined;
        upsertTool(
          buildToolSnapshotFromCall({
            toolCallId,
            parentToolCallId,
            toolName,
            argumentsJson: reqJson,
            request: execution["request"],
            artifacts: execution["artifacts"],
            mcpToolResultDetail: readNonEmptyString(hostUi?.["mcpToolResultDetail"]),
            outputText,
            failed,
            providerTool,
            suppressExpand: !failed && providerTool?.["suppressExpand"] === true ? true : undefined,
          }),
        );
        break;
      }
      case "background-task-notification": {
        const noticeTool = buildTaskNoticeToolSnapshot(event);
        if (noticeTool) {
          upsertTool(noticeTool);
        }
        break;
      }
      default:
        break;
    }
  }

  return messages.filter((msg) => {
    if (msg.role === "user" || msg.tool) {
      return true;
    }
    return msg.content.trim().length > 0 || Boolean(normalizeMessageAuxSnapshot(msg.aux));
  });
}

/** History already contains the user turn and completed rounds. Only the open response
 * needs to be replayed when there is no timeline and the journal starts mid-conversation. */
export function uncommittedResponseEntries<T>(
  entries: T[],
  history: readonly ArchivedLlmEntry[],
): T[] {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (!isRecord(entry)) continue;
    if (entry.kind === "user") break;
    if (entry.kind !== "runtime" || !isRecord(entry.event)) continue;
    switch (entry.event.kind) {
      case "begin-assistant-response":
        return replayableResponseSuffix(
          entries.slice(index),
          history,
          entry.event.harnessHistoryStart,
        );
      case "assistant-response-completed":
      case "remove-pending-assistant":
        return [];
    }
  }
  return [];
}

function replayableResponseSuffix<T>(
  entries: T[],
  history: readonly ArchivedLlmEntry[],
  start: unknown,
): T[] {
  if (
    typeof start !== "number" ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start >= history.length
  )
    return entries;
  // A native call can be announced late or finish after the next text has streamed.
  // Count the text actually committed, independent of the order of tool events.
  const committed = new Set<string>();
  let textLength = 0;
  for (let i = start; i < history.length; i++) {
    const message = history[i]!;
    if (message.role === "tool" && message.toolCallId) committed.add(message.toolCallId);
    if (message.role === "assistant") textLength += extractMessageText(message.content).length;
  }
  return entries.filter((entry) => {
    if (!isRecord(entry) || !isRecord(entry.event)) return true;
    const event = entry.event;
    if (
      event.kind === "assistant-chunk" &&
      typeof event.text === "string" &&
      textLength >= event.text.length
    ) {
      textLength -= event.text.length;
      return false;
    }
    const id =
      event.kind === "tool-execution-finished" && isRecord(event.execution)
        ? event.execution.toolCallId
        : event.toolCallId;
    return typeof id !== "string" || !committed.has(id);
  });
}

/**
 * Canonical daemon-side conversation projection shared by CLI, Desktop, Web, and ACP.
 * Hydrates stored timeline turns, replays unacknowledged presentation entries, and
 * falls back to projecting `llmHistory` when no timeline messages exist.
 */
export function projectConversationMessagesFromSession(
  input: ProjectSessionConversationInput,
): ConversationMessageSnapshot[] {
  return projectSessionConversation(input).projectedMessages;
}

/** The stored prefix and the live journal must be distinguished when checkpointing a projection. */
export function projectSessionConversation(input: ProjectSessionConversationInput): {
  projectedMessages: ConversationMessageSnapshot[];
  storedMessageCount: number;
} {
  const projection = projectWithStoredTitles(input);
  for (const { sender } of projection.projectedMessages) {
    if (sender?.kind !== "thread") continue;
    const title = input.threadTitle?.(sender.threadId);
    if (title) sender.title = title;
  }
  return projection;
}

function projectWithStoredTitles(
  input: ProjectSessionConversationInput,
): ReturnType<typeof projectSessionConversation> {
  const timeline = Array.isArray(input.timeline) ? input.timeline : [];
  const presentationEntries = Array.isArray(input.presentationEntries)
    ? input.presentationEntries
    : [];
  const llmHistory = Array.isArray(input.llmHistory) ? input.llmHistory : [];
  const taskNotifications = Array.isArray(input.taskNotifications) ? input.taskNotifications : [];

  if (timeline.length > 0 || presentationEntries.length > 0) {
    const hydrated = hydrateTimelineMessages(timeline);
    // A fresh background session can have an expanded model prompt and a separate user-facing
    // message. Prefer its complete journal, while preserving earlier turns for partial journals.
    const firstUser = presentationEntries.find((entry) => isRecord(entry) && entry.kind === "user");
    const completeJournal = isRecord(firstUser) && firstUser.startsConversation === true;
    if (
      hydrated.length > 0 ||
      completeJournal ||
      (presentationEntries.length > 0 && llmHistory.length === 0)
    ) {
      const combined = replayPresentationEntries(hydrated, presentationEntries);
      if (combined.length > 0) {
        return { projectedMessages: combined, storedMessageCount: hydrated.length };
      }
    }
  }

  return {
    projectedMessages: replayPresentationEntries(
      projectFromLlmHistory(llmHistory, taskNotifications, input.resolveSender),
      uncommittedResponseEntries(presentationEntries, llmHistory),
    ),
    storedMessageCount: 0,
  };
}
