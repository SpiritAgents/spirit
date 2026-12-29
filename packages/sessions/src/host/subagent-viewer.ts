import i18n from "@spiritagent/i18n/host";
import type { SubagentSessionArchiveEntry } from "@spiritagent/agent-core";
import {
  buildSubagentConversationSnapshots,
  nestedThreadCallId,
  matchesSubagentNotices,
  projectedTaskNoticeMatcher,
  resolveSubagentPromptFromTaskFields,
  type SubagentViewerMessage,
} from "../subagent-viewer.js";

import type {
  ConversationMessageSnapshot,
  PendingAssistantAux,
  SubagentViewerSnapshot,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import {
  applyToolCallSummaryCopy,
  toolCallSummaryForPhase,
  type ToolCallSummaryOptions,
} from "./message-ordering.js";
import { mapPendingAuxState } from "./snapshot-mappers.js";
import type { SessionBundle } from "./session-bundle.js";
import {
  ensureSubagentConversationProjection,
  syncSubagentConversationProjections,
} from "./subagent-conversation-projection.js";

import { WORKTREE_BOOTSTRAP_TOOL_NAME } from "./worktree-bootstrap-card.js";

interface CachedSubagentHistoryProjection {
  noticeContents: string[];
  language: string;
  length: number;
  lastEntry: unknown;
  status: SubagentSessionArchiveEntry["summary"]["status"];
  toolExecutor: SessionBundle["toolExecutor"];
  mcpCatalogRevision: number;
  messages: ConversationMessageSnapshot[];
}

interface CachedSubagentViewerSnapshot {
  noticeContents: string[];
  language: string;
  session: SubagentSessionArchiveEntry;
  sessionId: string;
  status: SubagentSessionArchiveEntry["summary"]["status"];
  title: string;
  finalOutput: string | undefined;
  llmHistory: SubagentSessionArchiveEntry["llmHistory"];
  llmHistoryLength: number;
  llmHistoryLastEntry: unknown;
  projected: ConversationMessageSnapshot[] | undefined;
  projectedLength: number;
  pendingAuxRuntime: PendingAssistantAux | undefined;
  conversationRevision: number;
  messageTimeline: SessionBundle["messageTimeline"];
  timelineRevision: number;
  toolExecutor: SessionBundle["toolExecutor"];
  mcpCatalogRevision: number;
  runtimeChildSessions: readonly unknown[] | undefined;
  runtimeChildSessionsLength: number;
  archiveSubagentSessions: SessionBundle["archiveSubagentSessions"];
  archiveSubagentSessionsLength: number;
  snapshot: SubagentViewerSnapshot;
}

const subagentHistoryProjectionCache = new WeakMap<
  SubagentSessionArchiveEntry["llmHistory"],
  CachedSubagentHistoryProjection
>();

/** By parent tool call: pages can show different subagents of one session at the same time. */
const subagentViewerSnapshotCache = new WeakMap<
  SessionBundle,
  Map<string, CachedSubagentViewerSnapshot>
>();

function summarizeViewerProcessMetadata(messages: readonly ConversationMessageSnapshot[]) {
  let worktreeCards = 0;
  let thinkingRows = 0;
  let toolRows = 0;
  for (const message of messages) {
    if (message.tool?.toolName === WORKTREE_BOOTSTRAP_TOOL_NAME) {
      worktreeCards += 1;
    }
    if (message.tool) {
      toolRows += 1;
    }
    if (message.aux?.thinking?.trim()) {
      thinkingRows += 1;
    }
  }
  return { worktreeCards, thinkingRows, toolRows };
}

function projectedHasRicherProcessMetadata(
  projected: readonly ConversationMessageSnapshot[],
  history: readonly ConversationMessageSnapshot[],
): boolean {
  const projectedMeta = summarizeViewerProcessMetadata(projected);
  const historyMeta = summarizeViewerProcessMetadata(history);
  return (
    projectedMeta.worktreeCards > historyMeta.worktreeCards ||
    projectedMeta.thinkingRows > historyMeta.thinkingRows ||
    projectedMeta.toolRows > historyMeta.toolRows
  );
}

function lastAssistantBodyMessage(
  messages: readonly ConversationMessageSnapshot[],
  end = messages.length,
): ConversationMessageSnapshot | undefined {
  for (let index = end - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.tool?.taskNotification) continue;
    if (message?.role === "user") break;
    if (message?.role === "assistant" && !message.tool && message.content.trim()) {
      return message;
    }
  }
  return undefined;
}

function hasAssistantBodyText(messages: readonly ConversationMessageSnapshot[]): boolean {
  return lastAssistantBodyMessage(messages) !== undefined;
}

function appendAssistantBodyFromHistory(
  messages: ConversationMessageSnapshot[],
  history: readonly ConversationMessageSnapshot[],
  finalOutput: string | undefined,
): ConversationMessageSnapshot[] {
  if (hasAssistantBodyText(messages)) {
    return patchCompletedAssistantOutput(messages, finalOutput);
  }

  const text = finalOutput?.trim() || lastAssistantBodyMessage(history)?.content.trim();
  if (!text) {
    return messages;
  }

  return appendAssistantBody(messages, text);
}

function appendAssistantBody(
  messages: ConversationMessageSnapshot[],
  content: string,
): ConversationMessageSnapshot[] {
  // History uses a different id space, and filtered timeline rows can leave gaps.
  const id = messages.reduce((max, row) => Math.max(max, row.id), 0) + 1;
  return [...messages, { id, role: "assistant", content, pending: false }];
}

function enrichSubagentToolBlock(input: {
  toolName: string;
  phase: ToolBlockSnapshot["phase"];
  request: unknown;
  tool: SubagentViewerMessage["tool"];
  mcpToolDisplayTitles?: ToolCallSummaryOptions["mcpToolDisplayTitles"];
}): ToolBlockSnapshot {
  const base = input.tool ?? {
    toolName: input.toolName,
    phase: input.phase,
    headline: input.toolName,
    detailLines: [],
  };
  const summary = toolCallSummaryForPhase(
    input.phase,
    input.toolName,
    input.request,
    input.mcpToolDisplayTitles ? { mcpToolDisplayTitles: input.mcpToolDisplayTitles } : undefined,
  );
  return applyToolCallSummaryCopy(base as ToolBlockSnapshot, summary);
}

function toConversationMessages(messages: SubagentViewerMessage[]): ConversationMessageSnapshot[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    pending: message.pending,
    ...(message.sender ? { sender: message.sender } : {}),
    ...(message.tool ? { tool: message.tool as ToolBlockSnapshot } : {}),
    ...(message.aux ? { aux: message.aux } : {}),
  }));
}

export function resolveSubagentSessionByToolCallId(
  bundle: SessionBundle,
  toolCallId: string,
): SubagentSessionArchiveEntry | undefined {
  const trimmed = toolCallId.trim();
  if (!trimmed) {
    return undefined;
  }

  const runtime = bundle.runtime;
  if (runtime) {
    for (const entry of runtime.childSessionArchives()) {
      if (entry.summary.parentToolCallId === trimmed) {
        return entry;
      }
    }
  }

  return bundle.archiveSubagentSessions.find(
    (session) => session.summary.parentToolCallId === trimmed,
  );
}

/** Only a daemon-confirmed creation link can turn an MCP call into a navigable child card. */
export function projectInlineThreads(
  bundle: SessionBundle,
  messages: ConversationMessageSnapshot[],
  parentId?: string,
): ConversationMessageSnapshot[] {
  // Later entries win: what was known at load, then the last archive, then the live runtime.
  const children = new Map(
    [
      ...(bundle.runtime ? [] : bundle.storedChildSessions),
      ...bundle.archiveSubagentSessions.map((entry) => entry.summary),
      ...(bundle.runtime?.childSessions() ?? []),
    ].map((child) => [child.parentToolCallId, child]),
  );
  if (!children.size) return messages;
  return messages.map((message) => {
    const tool = message.tool;
    if (!tool?.toolCallId || tool.toolName !== "tool_call") return message;
    const toolCallId = parentId ? nestedThreadCallId(parentId, tool.toolCallId) : tool.toolCallId;
    const child = children.get(toolCallId);
    if (!child) return message;
    const phase =
      child.status === "completed" ? "succeeded" : child.status === "failed" ? "failed" : "running";
    return {
      ...message,
      tool: applyToolCallSummaryCopy(
        { ...tool, toolName: "subagent", toolCallId, phase },
        toolCallSummaryForPhase(phase, "subagent", { prompt: child.title }),
      ),
    };
  });
}

export function resolveSubagentPromptText(bundle: SessionBundle, toolCallId: string): string {
  const trimmed = toolCallId.trim();
  if (!trimmed) {
    return "";
  }

  const timelineMessages = bundle.messageTimeline.toMessages();
  for (let index = timelineMessages.length - 1; index >= 0; index -= 1) {
    const message = timelineMessages[index];
    if (message?.tool?.toolCallId === trimmed && message.tool.toolName === "subagent") {
      const detail = message.tool.headlineDetail?.trim();
      if (detail) {
        return detail;
      }
    }
  }

  const session = resolveSubagentSessionByToolCallId(bundle, trimmed);
  return resolveSubagentPromptFromTaskFields({
    title: session?.summary.title,
  });
}

function countThinkingRows(messages: readonly ConversationMessageSnapshot[]): number {
  return messages.filter((message) => message.aux?.thinking?.trim()).length;
}

function lastAssistantTextContent(messages: readonly ConversationMessageSnapshot[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.tool?.taskNotification) continue;
    if (message?.role === "user") break;
    if (message?.role === "assistant" && typeof message.content === "string") {
      return message.content;
    }
  }
  return "";
}

function patchCompletedAssistantOutput(
  messages: ConversationMessageSnapshot[],
  finalOutput: string | undefined,
): ConversationMessageSnapshot[] {
  const trimmed = finalOutput?.trim();
  if (!trimmed) {
    return messages;
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.tool?.taskNotification) continue;
    if (message?.role === "user") {
      // A trailing internal delivery can outlive its history entry after compaction.
      if (
        message.sender?.kind === "internal" &&
        lastAssistantBodyMessage(messages, index)?.content.trim() === trimmed
      ) {
        return messages;
      }
      return appendAssistantBody(messages, trimmed);
    }
    if (message?.role !== "assistant") {
      continue;
    }

    if (message.tool || (!message.content && message.aux)) {
      return appendAssistantBody(messages, trimmed);
    }
    const current = typeof message.content === "string" ? message.content : "";
    if (current.length >= trimmed.length) {
      return messages;
    }

    const patched = messages.map((entry) => ({ ...entry }));
    patched[index] = {
      ...message,
      content: trimmed,
      pending: false,
    };
    return patched;
  }

  return messages;
}

/** Older projections inserted a notice as a prompt, then replayed the intervening
 * model calls and reasoning before the next prompt. Match only that recorded replay. */
function withoutTaskReplays(
  rows: readonly ConversationMessageSnapshot[],
  notifications: SubagentSessionArchiveEntry["backgroundTaskNotifications"],
) {
  if (!notifications?.length) return rows;
  const isNotice = projectedTaskNoticeMatcher(notifications);
  const calls = new Set<string>();
  const thoughts = new Set<string>();
  let replay = false;
  return rows.filter((row, index) => {
    if (isNotice(row, index)) {
      replay = true;
      return false;
    }
    const id = row.tool?.toolCallId;
    const thought = row.aux?.thinking;
    if (replay) {
      if (id && calls.has(id)) return false;
      const next = rows[index + 1]?.tool?.toolCallId;
      if (!row.tool && !row.content && thought && thoughts.has(thought) && next && calls.has(next))
        return false;
      replay = false;
    }
    if (row.role === "user") {
      calls.clear();
      thoughts.clear();
    }
    if (id) calls.add(id);
    if (thought) thoughts.add(thought);
    return true;
  });
}

export function resolveSubagentViewerMessages(input: {
  projected?: ConversationMessageSnapshot[];
  backgroundTaskNotifications?: SubagentSessionArchiveEntry["backgroundTaskNotifications"];
  historyMessages: ConversationMessageSnapshot[];
  isLiveSession: boolean;
  finalOutput?: string;
}): { messages: ConversationMessageSnapshot[]; source: string } {
  const projected = withoutTaskReplays(
    input.projected ?? [],
    input.backgroundTaskNotifications,
  ).map((message) => ({ ...message }));
  const history = input.historyMessages;

  // A restored timeline may predate turns received while the parent was disconnected.
  // Same-owner dispatches remain turn boundaries even though the UI hides their prompts.
  const projectedTurns = projected.filter((message) => message.role === "user").length;
  const historyTurns = history.filter((message) => message.role === "user").length;
  if (projected.length && history.length && projectedTurns !== historyTurns) {
    const newerHistory = historyTurns > projectedTurns;
    return {
      messages: patchCompletedAssistantOutput(
        newerHistory ? history : projected,
        input.finalOutput,
      ),
      source: newerHistory ? "history-more-turns" : "projected-more-turns",
    };
  }

  if (input.isLiveSession && projected.length > 0) {
    return {
      messages: patchCompletedAssistantOutput(projected, input.finalOutput),
      source: "projected-live",
    };
  }
  if (projected.length === 0) {
    return {
      messages: patchCompletedAssistantOutput(history, input.finalOutput),
      source: history.length > 0 ? "history-only" : "empty",
    };
  }
  if (history.length === 0) {
    return {
      messages: patchCompletedAssistantOutput(projected, input.finalOutput),
      source: "projected-only",
    };
  }

  if (!input.isLiveSession) {
    const projectedLast = lastAssistantTextContent(projected);
    const historyLast = lastAssistantTextContent(history);
    if (historyLast.length > projectedLast.length) {
      if (projectedHasRicherProcessMetadata(projected, history)) {
        return {
          messages: appendAssistantBodyFromHistory(projected, history, input.finalOutput),
          source: "projected-enriched-with-history-body",
        };
      }
      return {
        messages: patchCompletedAssistantOutput(history, input.finalOutput),
        source: "history-longer-completed",
      };
    }
    if (projectedLast.length > historyLast.length) {
      return {
        messages: patchCompletedAssistantOutput(projected, input.finalOutput),
        source: "projected-longer-completed",
      };
    }
  }

  const projectedThinking = countThinkingRows(projected);
  const historyThinking = countThinkingRows(history);
  if (projectedThinking > historyThinking) {
    return {
      messages: patchCompletedAssistantOutput(projected, input.finalOutput),
      source: "projected-richer-thinking",
    };
  }
  if (historyThinking > projectedThinking) {
    return {
      messages: patchCompletedAssistantOutput(history, input.finalOutput),
      source: "history-richer-thinking",
    };
  }

  if (projected.length >= history.length) {
    return {
      messages: patchCompletedAssistantOutput(projected, input.finalOutput),
      source: "projected-parity",
    };
  }
  return {
    messages: patchCompletedAssistantOutput(history, input.finalOutput),
    source: "history-parity",
  };
}

export function buildSubagentViewerSnapshot(
  bundle: SessionBundle,
  toolCallId: string,
): SubagentViewerSnapshot | undefined {
  const trimmed = toolCallId.trim();
  if (!trimmed) {
    return undefined;
  }

  const session = resolveSubagentSessionByToolCallId(bundle, trimmed);
  if (!session) {
    return undefined;
  }

  const runtime = bundle.runtime;
  const pendingAuxRuntime = runtime?.childSessionPendingAuxState(session.summary.sessionId);

  syncSubagentConversationProjections(bundle, runtime);

  const projected = bundle.subagentDesktopMessagesBySessionId.get(session.summary.sessionId);
  const isLiveSession =
    session.summary.status === "bootstrapping" ||
    session.summary.status === "running" ||
    session.summary.status === "blocked";
  const language = i18n.language ?? "";
  const notifications = session.backgroundTaskNotifications;
  const llmHistory = session.llmHistory;
  const llmHistoryLength = llmHistory.length;
  const llmHistoryLastEntry = llmHistoryLength > 0 ? llmHistory[llmHistoryLength - 1] : undefined;
  const projectedLength = projected?.length ?? 0;
  const timelineRevision = bundle.messageTimeline?.revision?.() ?? -1;
  const mcpCatalogRevision = bundle.toolExecutor?.mcpCatalogRevision?.() ?? -1;
  const runtimeChildSessions = runtime?.childSessions();
  const runtimeChildSessionsLength = runtimeChildSessions?.length ?? 0;
  const archiveSubagentSessions = bundle.archiveSubagentSessions;
  const archiveSubagentSessionsLength = archiveSubagentSessions.length;

  const cachedViewer = subagentViewerSnapshotCache.get(bundle)?.get(trimmed);
  if (
    cachedViewer &&
    !(isLiveSession && projectedLength === 0) &&
    cachedViewer.language === language &&
    cachedViewer.session === session &&
    cachedViewer.sessionId === session.summary.sessionId &&
    cachedViewer.status === session.summary.status &&
    cachedViewer.title === session.summary.title &&
    cachedViewer.finalOutput === session.summary.finalOutput &&
    matchesSubagentNotices(cachedViewer.noticeContents, notifications) &&
    cachedViewer.llmHistory === llmHistory &&
    cachedViewer.llmHistoryLength === llmHistoryLength &&
    cachedViewer.llmHistoryLastEntry === llmHistoryLastEntry &&
    cachedViewer.projected === projected &&
    cachedViewer.projectedLength === projectedLength &&
    cachedViewer.pendingAuxRuntime === pendingAuxRuntime &&
    cachedViewer.conversationRevision === bundle.conversationRevision &&
    cachedViewer.messageTimeline === bundle.messageTimeline &&
    cachedViewer.timelineRevision === timelineRevision &&
    cachedViewer.toolExecutor === bundle.toolExecutor &&
    cachedViewer.mcpCatalogRevision === mcpCatalogRevision &&
    cachedViewer.runtimeChildSessions === runtimeChildSessions &&
    cachedViewer.runtimeChildSessionsLength === runtimeChildSessionsLength &&
    cachedViewer.archiveSubagentSessions === archiveSubagentSessions &&
    cachedViewer.archiveSubagentSessionsLength === archiveSubagentSessionsLength
  ) {
    return cachedViewer.snapshot;
  }

  const pendingAuxState: PendingAssistantAux | undefined = pendingAuxRuntime
    ? mapPendingAuxState(pendingAuxRuntime)
    : undefined;

  let cachedHistory = subagentHistoryProjectionCache.get(llmHistory);
  if (
    !cachedHistory ||
    !matchesSubagentNotices(cachedHistory.noticeContents, notifications) ||
    cachedHistory.language !== language ||
    cachedHistory.length !== llmHistoryLength ||
    cachedHistory.lastEntry !== llmHistoryLastEntry ||
    cachedHistory.status !== session.summary.status ||
    cachedHistory.toolExecutor !== bundle.toolExecutor ||
    cachedHistory.mcpCatalogRevision !== mcpCatalogRevision
  ) {
    cachedHistory = {
      noticeContents: notifications?.map(({ content }) => content) ?? [],
      language,
      length: llmHistoryLength,
      lastEntry: llmHistoryLastEntry,
      status: session.summary.status,
      toolExecutor: bundle.toolExecutor,
      mcpCatalogRevision,
      messages: toConversationMessages(
        buildSubagentConversationSnapshots(llmHistory, {
          sessionStatus: session.summary.status,
          externalSenders: session.externalSenders,
          backgroundTaskNotifications: session.backgroundTaskNotifications,
          enrichToolBlock: ({ toolName, phase, request, tool }) =>
            enrichSubagentToolBlock({
              toolName,
              phase,
              request,
              tool,
              mcpToolDisplayTitles: (server, mcpTool) =>
                bundle.toolExecutor?.mcpToolDisplayTitles(server, mcpTool),
            }),
        }),
      ),
    };
    subagentHistoryProjectionCache.set(llmHistory, cachedHistory);
  }
  const historyMessages = cachedHistory.messages;

  const resolved = resolveSubagentViewerMessages({
    projected,
    backgroundTaskNotifications: session.backgroundTaskNotifications,
    historyMessages,
    isLiveSession,
    finalOutput: session.summary.finalOutput,
  });
  const messages = projectInlineThreads(bundle, resolved.messages, session.summary.sessionId);

  if (isLiveSession && !projected?.length) {
    ensureSubagentConversationProjection(bundle, session);
  }

  const snapshot: SubagentViewerSnapshot = {
    parentToolCallId: trimmed,
    sessionId: session.summary.sessionId,
    title: session.summary.title,
    status: session.summary.status,
    promptText: resolveSubagentPromptText(bundle, trimmed),
    messages,
    ...(pendingAuxState ? { pendingAuxState } : {}),
  };

  let cachedViewers = subagentViewerSnapshotCache.get(bundle);
  if (!cachedViewers) {
    cachedViewers = new Map();
    subagentViewerSnapshotCache.set(bundle, cachedViewers);
  }
  cachedViewers.set(trimmed, {
    language,
    session,
    sessionId: session.summary.sessionId,
    status: session.summary.status,
    title: session.summary.title,
    finalOutput: session.summary.finalOutput,
    noticeContents: cachedHistory.noticeContents,
    llmHistory,
    llmHistoryLength,
    llmHistoryLastEntry,
    projected,
    projectedLength,
    pendingAuxRuntime,
    conversationRevision: bundle.conversationRevision,
    messageTimeline: bundle.messageTimeline,
    timelineRevision,
    toolExecutor: bundle.toolExecutor,
    mcpCatalogRevision,
    runtimeChildSessions,
    runtimeChildSessionsLength,
    archiveSubagentSessions,
    archiveSubagentSessionsLength,
    snapshot,
  });

  return snapshot;
}
