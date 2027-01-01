import { llmMessageTextContent, type ChatArchive } from "@spiritagent/agent-core";
import type { StoredSessionFork } from "@spiritagent/api/stored-sessions";
import type { ConversationMessageSnapshot, MessageSender } from "@spiritagent/api/types";
import {
  filterSubagentSessionsForTruncatedMessages,
  resolveForkAnchorIndex,
  truncateMessagesThroughIndex,
} from "../lib/fork-session-utils.js";
import type { RuntimePresentationState } from "../runtime-presentation.js";
import type { SessionStore, StoredTimeline } from "../store/session-store.js";
import { nestedThreadCallId } from "../subagent-viewer.js";
import { normalizeTimelineSnapshotForPersistence } from "./chat-schema.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import { projectConversationMessagesFromSession } from "./timeline-projection.js";

export { deriveForkedSessionDisplayName } from "../lib/fork-session-utils.js";

/** Only the same model history can reuse the context meter. Pending user sends stay
 * attached to the original pane even when the whole conversation is copied. */
export function forkSessionClientState(
  state: Record<string, unknown> | undefined,
  paneId: string | undefined,
): Record<string, unknown> {
  return {
    ...(state?.["contextUsage"] ? { contextUsage: state["contextUsage"] } : {}),
    ...(paneId ? { paneId } : {}),
  };
}

/**
 * A visible tool card belongs to a complete assistant call batch. Cutting in the middle
 * would leave unmatched tool calls in the provider request. A missing boundary must fail
 * rather than silently passing a later user message to the fork.
 */
function historyThrough(
  archive: ChatArchive,
  anchor: ConversationMessageSnapshot,
  newerOccurrences: number,
): ChatArchive["llmHistory"] {
  const history = archive.llmHistory;
  const toolId = anchor.tool?.toolCallId;
  const notice = toolId?.startsWith("task-notice:")
    ? archive.backgroundTaskNotifications?.find(
        ({ task }) => task.terminalEventId && `task-notice:${task.terminalEventId}` === toolId,
      )
    : undefined;
  for (let i = history.length - 1; i >= 0; --i) {
    const message = history[i]!;
    if (notice) {
      if (message.role === "user" && llmMessageTextContent(message.content) === notice.content) {
        return history.slice(0, i + 1);
      }
      continue;
    }
    if (message.role !== "assistant") continue;
    if (
      toolId
        ? !message.toolCalls?.some((call) => call.id === toolId) &&
          !message.content.some((part) => part.type === "provider-tool" && part.id === toolId)
        : llmMessageTextContent(message.content).trim() !== anchor.content.trim()
    )
      continue;
    if (newerOccurrences-- > 0) continue;
    let end = i + 1;
    while (history[end]?.role === "tool") ++end;
    return history.slice(0, end);
  }
  throw new Error("No saved model history matches this fork point.");
}

export function historicalForkSnapshot(
  store: SessionStore,
  sessionId: string,
  anchor: NonNullable<StoredSessionFork["anchor"]>,
  current: ChatArchive,
  timeline: StoredTimeline | undefined,
  presentation: RuntimePresentationState,
  resolveSender: (senderThreadId: string) => MessageSender,
) {
  const messages = projectConversationMessagesFromSession({
    timeline: timeline?.turns,
    presentationEntries: presentation.entries.filter(
      (entry) => entry.sequence > (timeline?.presentationSequence ?? 0),
    ),
    llmHistory: current.llmHistory,
    taskNotifications: current.backgroundTaskNotifications,
    resolveSender,
  });
  const index = resolveForkAnchorIndex(messages, anchor.messageId, anchor.listIndex);
  if (index === null) throw new Error("Invalid fork anchor.");
  if (index === messages.length - 1) return undefined;

  const selected = messages[index]!;
  const prefix = truncateMessagesThroughIndex(messages, index);
  const checkpoints = store.listRewindCheckpoints(sessionId);
  const previous = [...prefix].reverse().find((message) => message.role === "user");
  const suffix = messages.slice(index + 1);
  const next = suffix.find((message) => message.role === "user");
  const after = checkpoints.find((entry) => entry.messageId === previous?.id)?.sequence ?? 0;
  const before =
    checkpoints.find((entry) => entry.messageId === next?.id)?.sequence ?? Number.MAX_SAFE_INTEGER;
  // A tool card has no answer text of its own. Locate the enclosing reply checkpoint,
  // then stop at the card's call batch within that reply's model history.
  const isAnswer = (row: ConversationMessageSnapshot) =>
    row.role === "assistant" && !row.tool && Boolean(row.content.trim());
  const nextIndex = next ? suffix.indexOf(next) : suffix.length;
  const reply = selected.tool ? suffix.slice(0, nextIndex).find(isAnswer) : selected;
  const summary = selected.aux?.manualCompaction ? selected.aux.compaction?.trim() : undefined;
  const answer = reply?.content.trim() ?? "";
  const countReplies = (rows: ConversationMessageSnapshot[]) =>
    rows.filter((row) =>
      summary
        ? row.aux?.manualCompaction && row.aux.compaction?.trim() === summary
        : row !== reply && isAnswer(row) && row.content.trim() === answer,
    ).length;
  const newerOccurrences = countReplies(
    before === Number.MAX_SAFE_INTEGER ? suffix : suffix.slice(0, nextIndex),
  );
  const point = store.readForkPoint(sessionId, {
    answer: summary ? { compaction: summary } : answer,
    newerOccurrences,
    after,
    before,
  });
  if (summary && !point) throw new Error("No saved model history matches this compaction.");
  const archive = point?.archive ?? current;
  let skipReplies = 0;
  if (!selected.tool) {
    if (!point) skipReplies = countReplies(suffix);
    else if (point.sequence === before) skipReplies = newerOccurrences;
  }
  // The pinned compaction ends in a harness message, with no assistant text to search for.
  const history = summary ? archive.llmHistory : historyThrough(archive, selected, skipReplies);
  const partial = history.length !== archive.llmHistory.length;
  const branch: ChatArchive = { ...archive, llmHistory: history };
  if (partial) {
    // The checkpoint's hashes may cover instructions delivered after the selected call.
    delete branch.nestedAgentsSeen;
    const children = archive.subagentSessions ?? [];
    const retained = filterSubagentSessionsForTruncatedMessages(children, prefix);
    // Nested cards live in their parent's history, outside the main timeline.
    const byCall = new Map(children.map((entry) => [entry.summary.parentToolCallId, entry]));
    const seen = new Set(retained);
    for (const child of retained) {
      for (const row of child.llmHistory) {
        for (const call of row.toolCalls ?? []) {
          const nested = byCall.get(nestedThreadCallId(child.summary.sessionId, call.id));
          if (nested && !seen.has(nested)) {
            seen.add(nested);
            retained.push(nested);
          }
        }
      }
    }
    branch.subagentSessions = retained;
    const visible = new Set(
      history.filter((row) => row.role === "user").map((row) => llmMessageTextContent(row.content)),
    );
    branch.backgroundTaskNotifications = (archive.backgroundTaskNotifications ?? []).filter(
      (notice) => visible.has(notice.content),
    );
  }
  let nextId = prefix.reduce((max, row) => Math.max(max, row.id), 0) + 1;
  const branchTimeline = DesktopMessageTimeline.fromMessages(prefix, {
    allocateMessageId: () => nextId++,
  });
  return {
    archive: branch,
    timeline: normalizeTimelineSnapshotForPersistence(branchTimeline.snapshot()),
    presentation: { sequence: 0, entries: [] },
    cursor: 0,
    todos: partial ? [] : (point?.todos ?? []),
    through: point ? point.sequence - (partial ? 1 : 0) : after,
  };
}
