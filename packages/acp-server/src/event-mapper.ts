import {
  isBackgroundTaskTerminal,
  type JsonValue,
  type RuntimeEvent,
  type BackgroundTaskRecord,
} from "@spiritagent/agent-core";
import type * as schema from "@agentclientprotocol/sdk";
import {
  normalizeLocalizedToolCardHeadlines,
  resolveLocalizedToolCardHeadline,
  type LocalizedToolCardHeadlines,
} from "@spiritagent/provider/tool-card";
import { mapToolNameToKind, buildToolCallTitle, describeToolCall } from "./tool-call-mapper.js";

const MAX_TRACKED_TOOL_CALLS = 512;
const MAX_TERMINAL_TASKS = 256;

export interface ToolPreviewSnapshot {
  toolName: string;
  argumentsJson: string;
  kind: schema.ToolKind;
  title: string;
  locationPath: string | undefined;
}

export interface TaskUpdateSnapshot {
  title: string;
  kind: schema.ToolKind;
  status: "in_progress" | "completed" | "failed";
  rawStatus: BackgroundTaskRecord["status"];
  outputPath: string;
  elapsedSeconds: number;
  parentTaskId: string | undefined;
  exitCode: number | undefined;
  error: string | undefined;
  notice: string | undefined;
}

export interface EventMapperState {
  sentThinkingLength: number;
  /** Tool call IDs already announced to the client with a `tool_call` notification */
  announcedToolCalls: Set<string>;
  /** Tool call IDs that reported `tool-call-started` and have not finished */
  startedToolCalls: Set<string>;
  tasks: Set<string>;
  outputs: Map<string, string>;
  /** Last emitted preview signature per toolCallId for deduplicating unchanged previews */
  lastToolPreviews: Map<string, ToolPreviewSnapshot>;
  /** Last emitted task snapshot per taskId for deduplicating unchanged task updates */
  lastTaskSnapshots: Map<string, TaskUpdateSnapshot>;
  /** Terminal background tasks awaiting a final notification (bounded FIFO eviction) */
  terminalTasks: Set<string>;
}

export function createEventMapperState(): EventMapperState {
  return {
    sentThinkingLength: 0,
    announcedToolCalls: new Set(),
    startedToolCalls: new Set(),
    tasks: new Set(),
    outputs: new Map(),
    lastToolPreviews: new Map(),
    lastTaskSnapshots: new Map(),
    terminalTasks: new Set(),
  };
}

export function forgetToolCall(state: EventMapperState, toolCallId: string): void {
  state.announcedToolCalls.delete(toolCallId);
  state.startedToolCalls.delete(toolCallId);
  state.outputs.delete(toolCallId);
  state.lastToolPreviews.delete(toolCallId);
}

function trackAnnouncedToolCall(state: EventMapperState, toolCallId: string): void {
  if (state.announcedToolCalls.has(toolCallId)) {
    return;
  }
  if (state.announcedToolCalls.size >= MAX_TRACKED_TOOL_CALLS) {
    const oldest = state.announcedToolCalls.values().next().value;
    if (oldest !== undefined) {
      forgetToolCall(state, oldest);
    }
  }
  state.announcedToolCalls.add(toolCallId);
}

function forgetTask(state: EventMapperState, taskId: string): void {
  state.tasks.delete(taskId);
  state.outputs.delete(taskId);
  state.lastTaskSnapshots.delete(taskId);
  state.terminalTasks.delete(taskId);
}

function trackTerminalTask(state: EventMapperState, taskId: string): void {
  if (state.terminalTasks.has(taskId)) {
    return;
  }
  if (state.terminalTasks.size >= MAX_TERMINAL_TASKS) {
    const oldest = state.terminalTasks.values().next().value;
    if (oldest !== undefined) {
      forgetTask(state, oldest);
    }
  }
  state.terminalTasks.add(taskId);
}

/**
 * Model-assigned tool call IDs can repeat in a later turn, and an interrupted
 * call never reports `tool-execution-finished`. A preview or start for an ID
 * that already started is therefore a new call, so its stale state is dropped.
 */
function forgetReusedToolCall(state: EventMapperState, toolCallId: string): void {
  if (state.startedToolCalls.has(toolCallId)) {
    forgetToolCall(state, toolCallId);
  }
}

/**
 * Maps a RuntimeEvent to an ACP session/update notification payload.
 * Returns undefined for events that should not be forwarded (e.g. approval-requested).
 *
 * @param state - Mutable per-session state used to compute streaming deltas.
 */
export function mapRuntimeEventToUpdate(
  event: RuntimeEvent<JsonValue>,
  sessionId: string,
  state: EventMapperState,
): schema.SessionNotification | undefined {
  switch (event.kind) {
    case "assistant-chunk":
      return {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: event.text,
          },
        },
      } as schema.SessionNotification;

    case "update-pending-assistant-thinking": {
      // The runtime sends cumulative thinking text. ACP appends each chunk.
      const fullText = event.text;
      const delta = fullText.slice(state.sentThinkingLength);
      state.sentThinkingLength = fullText.length;
      if (delta.length === 0) return undefined;
      return {
        sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: {
            type: "text",
            text: delta,
          },
        },
      } as schema.SessionNotification;
    }

    case "assistant-thinking-segment-finalized":
      state.sentThinkingLength = 0;
      return undefined;

    case "streaming-tool-preview": {
      forgetReusedToolCall(state, event.toolCallId);
      const alreadyAnnounced = state.announcedToolCalls.has(event.toolCallId);
      const previous = state.lastToolPreviews.get(event.toolCallId);
      if (
        alreadyAnnounced &&
        previous &&
        previous.toolName === event.toolName &&
        previous.argumentsJson === event.argumentsJson
      ) {
        return undefined;
      }
      const kind = mapToolNameToKind(event.toolName);
      const { title, locations } = describeToolCall(event.toolName, event.argumentsJson);
      const locationPath = locations[0]?.path;
      if (
        alreadyAnnounced &&
        previous &&
        previous.kind === kind &&
        previous.title === title &&
        previous.locationPath === locationPath
      ) {
        previous.toolName = event.toolName;
        previous.argumentsJson = event.argumentsJson;
        return undefined;
      }
      trackAnnouncedToolCall(state, event.toolCallId);
      state.lastToolPreviews.set(event.toolCallId, {
        toolName: event.toolName,
        argumentsJson: event.argumentsJson,
        kind,
        title,
        locationPath,
      });
      return {
        sessionId,
        update: {
          sessionUpdate: alreadyAnnounced ? "tool_call_update" : "tool_call",
          toolCallId: event.toolCallId,
          title,
          kind,
          status: "pending",
          ...(locations.length > 0 ? { locations } : {}),
        },
      } as schema.SessionNotification;
    }

    case "tool-call-started": {
      forgetReusedToolCall(state, event.toolCallId);
      state.startedToolCalls.add(event.toolCallId);
      if (!state.announcedToolCalls.has(event.toolCallId)) {
        trackAnnouncedToolCall(state, event.toolCallId);
        const kind = mapToolNameToKind(event.toolName);
        const description = describeToolCall(event.toolName, event.request);
        const headlines = readProviderToolHostUi(event.hostUi)?.headlines;
        const title = headlines
          ? resolveLocalizedToolCardHeadline(headlines, "en-US", "running")
          : description.title;
        const { locations } = description;
        return {
          sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: event.toolCallId,
            title,
            kind,
            status: "in_progress",
            ...(locations.length > 0 ? { locations } : {}),
            ...(event.parentToolCallId
              ? { _meta: { parentToolCallId: event.parentToolCallId } }
              : {}),
          },
        } as schema.SessionNotification;
      }
      return {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCallId,
          status: "in_progress",
        },
      } as schema.SessionNotification;
    }

    case "tool-execution-finished": {
      const ex = event.execution;
      forgetToolCall(state, ex.toolCallId);
      const providerTool = readProviderToolHostUi(ex.hostUi);
      const content =
        providerTool?.suppressExpand && !ex.failed
          ? undefined
          : formatToolExecutionOutput(ex.output);
      const title = providerTool?.headlines
        ? resolveLocalizedToolCardHeadline(
            providerTool.headlines,
            "en-US",
            ex.failed ? "failed" : "succeeded",
          )
        : undefined;
      return {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: ex.toolCallId,
          status: ex.failed ? "failed" : "completed",
          ...(title ? { title } : {}),
          ...(content !== undefined ? { content } : {}),
        },
      } as schema.SessionNotification;
    }

    case "background-compaction-completed":
      return undefined;
    case "plan-updated":
      return {
        sessionId,
        update: {
          sessionUpdate: "plan",
          entries: event.entries.map(({ title, status }) => ({
            content: title,
            priority: "medium" as const,
            status,
          })),
        },
      };
    case "tool-execution-ui-updated": {
      const progress = event.hostUi.nativeProgress;
      if (!progress) return;
      const headlines = readProviderToolHostUi(event.hostUi)?.headlines;
      const title = headlines
        ? resolveLocalizedToolCardHeadline(headlines, "en-US", "running")
        : progress.title;
      return {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCallId,
          status: "in_progress",
          ...(title ? { title } : {}),
          ...(progress.output !== undefined
            ? {
                content: [
                  {
                    type: "content" as const,
                    content: { type: "text" as const, text: progress.output },
                  },
                ],
              }
            : {}),
        },
      };
    }
    case "context-usage-updated": {
      const window = event.usage.contextWindow;
      return window
        ? {
            sessionId,
            update: { sessionUpdate: "usage_update", used: window.used, size: window.size },
          }
        : undefined;
    }

    case "replace-pending-assistant":
      // ACP appends message chunks. Sending a replacement would duplicate text.
      return undefined;

    case "tool-execution-output-chunk":
      return outputUpdate(sessionId, event.toolCallId, event.chunk, state);

    case "background-task-output":
      return outputUpdate(sessionId, event.task.id, event.chunk, state);

    case "background-task-changed": {
      if (!event.task.background) {
        return undefined;
      }
      const update = taskUpdate(sessionId, event.task, state, undefined, true);
      if (isBackgroundTaskTerminal(event.task.status)) {
        trackTerminalTask(state, event.task.id);
      }
      return update;
    }

    case "background-task-notification": {
      const update = taskUpdate(sessionId, event.task, state, event.content, false);
      forgetTask(state, event.task.id);
      return update;
    }

    case "background-task-error": {
      if (!event.taskId) {
        return {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: event.error },
          },
        };
      }
      // `background-task-error` can be non-terminal (e.g. persist failure while running or
      // output-preview read failure right before `background-task-notification`), so keep
      // `event.taskId` tracked until `background-task-notification` prunes it.
      const known = state.tasks.has(event.taskId);
      state.tasks.add(event.taskId);
      state.lastTaskSnapshots.delete(event.taskId);
      if (!known) {
        trackTerminalTask(state, event.taskId);
      }
      return {
        sessionId,
        update: {
          sessionUpdate: known ? "tool_call_update" : "tool_call",
          toolCallId: event.taskId,
          title: "Task Error",
          status: "failed",
          content: [{ type: "content", content: { type: "text", text: event.error } }],
        },
      };
    }

    case "background-tool-status":
      // Start and finish events already report this status with the tool call ID.
      return undefined;

    case "approval-requested":
    case "questions-requested":
    case "begin-assistant-response":
    case "assistant-response-completed":
    case "remove-pending-assistant":
    case "update-pending-assistant-compaction":
    case "approval-resolved":
    case "history-compacted":
      return undefined;
  }
}

function outputUpdate(
  sessionId: string,
  toolCallId: string,
  chunk: string,
  state: EventMapperState,
): schema.SessionNotification | undefined {
  if (chunk.length === 0) {
    return undefined;
  }
  const previous = state.outputs.get(toolCallId);
  const output =
    chunk.length >= 4000 ? chunk.slice(-4000) : ((previous ?? "") + chunk).slice(-4000);
  if (output === previous) {
    return undefined;
  }
  state.outputs.set(toolCallId, output);
  return {
    sessionId,
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId,
      content: [{ type: "content", content: { type: "text", text: output } }],
    },
  };
}

function taskUpdate(
  sessionId: string,
  task: BackgroundTaskRecord,
  state: EventMapperState,
  notice?: string,
  deduplicate = false,
): schema.SessionNotification | undefined {
  const known = state.tasks.has(task.id);
  const status = isBackgroundTaskTerminal(task.status)
    ? task.status === "completed"
      ? "completed"
      : "failed"
    : "in_progress";
  const title = buildToolCallTitle(task.kind, task.argumentsJson);
  const kind = mapToolNameToKind(task.kind);
  const elapsedSeconds = task.elapsedMs / 1000;
  const snapshot: TaskUpdateSnapshot = {
    title,
    kind,
    status,
    rawStatus: task.status,
    outputPath: task.outputPath,
    elapsedSeconds,
    parentTaskId: task.parentTaskId,
    exitCode: task.exitCode,
    error: task.error,
    notice,
  };
  if (deduplicate && known) {
    const prev = state.lastTaskSnapshots.get(task.id);
    if (
      prev &&
      prev.title === snapshot.title &&
      prev.kind === snapshot.kind &&
      prev.status === snapshot.status &&
      prev.rawStatus === snapshot.rawStatus &&
      prev.outputPath === snapshot.outputPath &&
      prev.elapsedSeconds === snapshot.elapsedSeconds &&
      prev.parentTaskId === snapshot.parentTaskId &&
      prev.exitCode === snapshot.exitCode &&
      prev.error === snapshot.error &&
      prev.notice === snapshot.notice
    ) {
      return undefined;
    }
  }
  state.tasks.add(task.id);
  state.lastTaskSnapshots.set(task.id, snapshot);
  const call: schema.ToolCall = {
    toolCallId: task.id,
    title,
    kind,
    status,
    rawOutput: {
      task_id: task.id,
      tool_call_id: task.toolCallId,
      status: task.status,
      output_path: task.outputPath,
      elapsed_seconds: elapsedSeconds,
      ...(task.parentTaskId ? { parent_task_id: task.parentTaskId } : {}),
      ...(task.exitCode !== undefined ? { exit_code: task.exitCode } : {}),
      ...(task.error ? { error: task.error } : {}),
    },
    ...(notice
      ? {
          content: [{ type: "content" as const, content: { type: "text" as const, text: notice } }],
        }
      : {}),
  };
  return {
    sessionId,
    update: known
      ? { ...call, sessionUpdate: "tool_call_update" }
      : { ...call, sessionUpdate: "tool_call" },
  };
}

function formatToolExecutionOutput(
  output: string | import("@spiritagent/agent-core").ToolExecutionOutput,
): schema.ToolCallContent[] | undefined {
  if (typeof output === "string") {
    if (output.length === 0) return undefined;
    return [{ type: "content", content: { type: "text", text: truncateOutput(output) } }];
  }

  if (typeof output === "object" && output !== null && "content" in output) {
    const execOutput = output as { content?: Array<{ type: string; text?: string }> };
    if (!execOutput.content || execOutput.content.length === 0) return undefined;

    return execOutput.content
      .filter((part) => part.type === "text" && part.text)
      .map((part) => ({
        type: "content" as const,
        content: { type: "text" as const, text: truncateOutput(part.text ?? "") },
      }));
  }

  return undefined;
}

function truncateOutput(text: string, maxLen = 4000): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + `\n… [truncated ${text.length - maxLen} chars]`;
}

function readProviderToolHostUi(
  hostUi: unknown,
): { headlines?: LocalizedToolCardHeadlines; suppressExpand?: boolean } | undefined {
  if (typeof hostUi !== "object" || hostUi === null || Array.isArray(hostUi)) {
    return undefined;
  }
  const providerTool = (hostUi as Record<string, unknown>)["providerTool"];
  if (typeof providerTool !== "object" || providerTool === null || Array.isArray(providerTool)) {
    return undefined;
  }
  const record = providerTool as Record<string, unknown>;
  const headlines = normalizeLocalizedToolCardHeadlines(record["headlines"]);
  const suppressExpand =
    typeof record["suppressExpand"] === "boolean" ? record["suppressExpand"] : undefined;
  if (headlines === undefined && suppressExpand === undefined) {
    return undefined;
  }
  return {
    ...(headlines !== undefined ? { headlines } : {}),
    ...(suppressExpand !== undefined ? { suppressExpand } : {}),
  };
}
