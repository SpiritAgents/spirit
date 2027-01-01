import type {
  RuntimeEvent,
  SubagentSessionArchiveEntry,
  SubagentSessionStatus,
} from "@spiritagent/agent-core";
import {
  buildSubagentConversationSnapshots,
  matchesSubagentNotices,
  projectedTaskNoticeMatcher,
  subagentPromptMatcher,
} from "../subagent-viewer.js";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import { DesktopMessageTimeline, type DesktopTimelineSegmentKind } from "./message-timeline.js";
import {
  currentWorktreeBootstrapLocale,
  isWorktreeSubagentSession,
  resolveWorktreeBootstrapCardPhaseFromSubagentStatus,
  upsertWorktreeBootstrapCardInTimeline,
} from "./worktree-bootstrap-card.js";
import {
  applyDrainedRuntimeEvents,
  DesktopRuntimeEventOrchestrator,
  type DesktopRuntimeEventOrchestratorOptions,
} from "./runtime-event-orchestrator.js";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { SessionBundle } from "./session-bundle.js";
import { sanitizeConversationMessagesForPersistence } from "./sessions.js";

function nextMessageIdFromMessages(messages: ConversationMessageSnapshot[]): number {
  let maxId = 0;
  for (const message of messages) {
    if (message.id > maxId) maxId = message.id;
  }
  return maxId + 1;
}

function countUserMessages(
  messages: readonly ConversationMessageSnapshot[],
  isNotice: ReturnType<typeof projectedTaskNoticeMatcher>,
): number {
  let count = 0;
  for (const [index, message] of messages.entries()) {
    if (message.role === "user" && !isNotice(message, index)) count += 1;
  }
  return count;
}

function recoverMissingTurns(
  session: SubagentSessionArchiveEntry,
  stored: ConversationMessageSnapshot[],
): ConversationMessageSnapshot[] {
  const turns = countUserMessages(
    stored,
    projectedTaskNoticeMatcher(session.backgroundTaskNotifications),
  );
  if (
    session.llmHistory.filter(subagentPromptMatcher(session.backgroundTaskNotifications)).length <=
    turns
  )
    return stored;

  // Replay missed turns up to the latest prompt. Its reply comes from the live event stream.
  const history = buildSubagentConversationSnapshots(session.llmHistory, {
    sessionStatus: session.summary.status,
    externalSenders: session.externalSenders,
    backgroundTaskNotifications: session.backgroundTaskNotifications,
  });
  const prompts = history.filter((message) => message.role === "user");
  const first = prompts[turns];
  const last = prompts.at(-1);
  if (!first || !last) return stored;
  let id = nextMessageIdFromMessages(stored);
  return [
    ...stored,
    ...history
      .slice(history.indexOf(first), history.indexOf(last) + 1)
      .map((message) => ({ ...message, id: id++ })),
  ];
}

export class SubagentConversationProjection {
  readonly messageTimeline: DesktopMessageTimeline;
  private readonly runtimeEvents: DesktopRuntimeEventOrchestrator;
  private messageIdCounter: number;
  private deferredRuntimeHostEvents: RuntimeEvent<DesktopToolRequest>[] = [];
  private responsesBuiltInPreviewSeenCallIds = new Set<string>();
  private nextTimelineAssistantSegmentKind: DesktopTimelineSegmentKind = "initial";
  private appliedWorktreeBootstrapKey: string | undefined;
  private cachedUserTurnCountRevision = -1;
  private cachedUserTurnCount = 0;
  private lastHistoryRef: SubagentSessionArchiveEntry["llmHistory"] | undefined;
  private lastHistoryLength = -1;
  private lastHistoryTail: SubagentSessionArchiveEntry["llmHistory"][number] | undefined;
  private lastHistoryUserTurns = 0;
  private noticeContents: string[] = [];
  private isNotice = projectedTaskNoticeMatcher(undefined);
  private cachedSanitizedRevision = -1;
  private cachedSanitizedMessages: ConversationMessageSnapshot[] = [];
  private lastPublishedRevision = -1;
  private lastPublishedMessagesRef: ConversationMessageSnapshot[] | undefined;
  private readonly sanitizedByRawMessage = new WeakMap<
    ConversationMessageSnapshot,
    ConversationMessageSnapshot | null
  >();

  private constructor(
    readonly sessionId: string,
    messages: ConversationMessageSnapshot[],
    mcpToolDisplayTitles?: DesktopRuntimeEventOrchestratorOptions["mcpToolDisplayTitles"],
  ) {
    this.messageIdCounter = nextMessageIdFromMessages(messages);
    this.messageTimeline = DesktopMessageTimeline.fromMessages(messages, {
      allocateMessageId: () => this.allocateMessageId(),
      reserveMessageId: (messageId) => {
        this.messageIdCounter = Math.max(this.messageIdCounter, messageId + 1);
      },
    });
    this.runtimeEvents = new DesktopRuntimeEventOrchestrator({
      runtime: () => undefined,
      messageTimeline: () => this.messageTimeline,
      takeNextAssistantSegmentKind: () => this.nextTimelineAssistantSegmentKind,
      clearCurrentTurnSkills: () => {},
      setLastRuntimeError: () => {},
      syncChildArchives: () => {},
      dispatchExtensionEvent: () => {},
      ...(mcpToolDisplayTitles ? { mcpToolDisplayTitles } : {}),
    });
  }

  static fromSession(
    session: SubagentSessionArchiveEntry,
    messages: ConversationMessageSnapshot[],
    mcpToolDisplayTitles?: DesktopRuntimeEventOrchestratorOptions["mcpToolDisplayTitles"],
  ): SubagentConversationProjection {
    const projection = new SubagentConversationProjection(
      session.summary.sessionId,
      messages,
      mcpToolDisplayTitles,
    );
    projection.syncNotices(session.backgroundTaskNotifications);
    if (isWorktreeSubagentSession(session.summary)) {
      projection.syncWorktreeBootstrapCard(session.summary.status);
    }
    return projection;
  }

  applyDrainedEvents(drained: RuntimeEvent<DesktopToolRequest>[]): void {
    const { deferredEvents } = applyDrainedRuntimeEvents({
      drained,
      deferredEvents: this.deferredRuntimeHostEvents,
      responsesBuiltInPreviewSeenCallIds: this.responsesBuiltInPreviewSeenCallIds,
      applyEvents: (events) => this.runtimeEvents.applyRuntimeHostEvents(events),
    });
    this.deferredRuntimeHostEvents = deferredEvents;
  }

  private syncNotices(
    notifications: SubagentSessionArchiveEntry["backgroundTaskNotifications"],
  ): void {
    if (matchesSubagentNotices(this.noticeContents, notifications)) return;
    this.noticeContents = notifications?.map(({ content }) => content) ?? [];
    this.isNotice = projectedTaskNoticeMatcher(notifications);
    this.cachedUserTurnCountRevision = -1;
    this.lastHistoryRef = undefined;
  }

  hasAllHistoryUserTurns({
    llmHistory,
    backgroundTaskNotifications,
  }: SubagentSessionArchiveEntry): boolean {
    this.syncNotices(backgroundTaskNotifications);
    const timelineTurns = this.timelineUserTurnCount();
    if (llmHistory.length <= timelineTurns) {
      return true;
    }
    let historyTurns: number;
    const tail = llmHistory.at(-1);
    if (
      llmHistory === this.lastHistoryRef &&
      llmHistory.length === this.lastHistoryLength &&
      tail === this.lastHistoryTail
    ) {
      historyTurns = this.lastHistoryUserTurns;
    } else {
      historyTurns = llmHistory.filter(subagentPromptMatcher(backgroundTaskNotifications)).length;
      this.lastHistoryRef = llmHistory;
      this.lastHistoryLength = llmHistory.length;
      this.lastHistoryTail = tail;
      this.lastHistoryUserTurns = historyTurns;
    }
    return historyTurns <= timelineTurns;
  }

  syncWorktreeBootstrapCard(status: SubagentSessionStatus): boolean {
    const phase = resolveWorktreeBootstrapCardPhaseFromSubagentStatus(status);
    if (!phase) {
      return false;
    }
    const key = `${phase}:${currentWorktreeBootstrapLocale()}`;
    if (this.appliedWorktreeBootstrapKey === key) {
      return false;
    }
    const changed = upsertWorktreeBootstrapCardInTimeline(
      this.messageTimeline,
      this.sessionId,
      phase,
    );
    this.appliedWorktreeBootstrapKey = key;
    return changed;
  }

  needsPublish(currentMessages: ConversationMessageSnapshot[] | undefined): boolean {
    return (
      currentMessages === undefined ||
      currentMessages !== this.lastPublishedMessagesRef ||
      this.lastPublishedRevision !== this.messageTimeline.revision()
    );
  }

  markPublished(messages: ConversationMessageSnapshot[]): void {
    this.lastPublishedRevision = this.messageTimeline.revision();
    this.lastPublishedMessagesRef = messages;
  }

  toMessages(): ConversationMessageSnapshot[] {
    const revision = this.messageTimeline.revision();
    if (this.cachedSanitizedRevision === revision) {
      return [...this.cachedSanitizedMessages];
    }
    const rawMessages = this.messageTimeline.toMessages();
    const sanitized: ConversationMessageSnapshot[] = [];
    let userTurns = 0;
    for (const [index, raw] of rawMessages.entries()) {
      if (raw.role === "user" && !this.isNotice(raw, index)) userTurns += 1;
      let cached = this.sanitizedByRawMessage.get(raw);
      if (cached === undefined) {
        const [normalized] = sanitizeConversationMessagesForPersistence([raw]);
        cached = normalized ?? null;
        this.sanitizedByRawMessage.set(raw, cached);
      }
      if (cached !== null) {
        sanitized.push(cached);
      }
    }
    this.cachedUserTurnCount = userTurns;
    this.cachedUserTurnCountRevision = revision;
    this.cachedSanitizedRevision = revision;
    this.cachedSanitizedMessages = sanitized;
    return [...sanitized];
  }

  private timelineUserTurnCount(): number {
    const revision = this.messageTimeline.revision();
    if (this.cachedUserTurnCountRevision !== revision) {
      this.cachedUserTurnCount = countUserMessages(
        this.messageTimeline.toMessages(),
        this.isNotice,
      );
      this.cachedUserTurnCountRevision = revision;
    }
    return this.cachedUserTurnCount;
  }

  private allocateMessageId(): number {
    const next = this.messageIdCounter;
    this.messageIdCounter += 1;
    return next;
  }
}

function resolveSubagentSessionForProjection(
  bundle: SessionBundle,
  runtime: RemoteDesktopRuntime | undefined,
  sessionId: string,
): SubagentSessionArchiveEntry | undefined {
  if (runtime) {
    for (const entry of runtime.childSessionArchives()) {
      if (entry.summary.sessionId === sessionId) {
        return entry;
      }
    }
  }
  return bundle.archiveSubagentSessions.find((entry) => entry.summary.sessionId === sessionId);
}

export function ensureSubagentConversationProjection(
  bundle: SessionBundle,
  session: SubagentSessionArchiveEntry,
): SubagentConversationProjection {
  const existing = bundle.subagentConversationProjections.get(session.summary.sessionId);
  if (existing && existing.hasAllHistoryUserTurns(session)) {
    return existing;
  }
  const stored =
    existing?.messageTimeline.toMessages() ??
    bundle.subagentDesktopMessagesBySessionId.get(session.summary.sessionId) ??
    [];
  const messages = recoverMissingTurns(session, stored);
  if (existing && messages === stored) return existing;

  const projection = SubagentConversationProjection.fromSession(session, messages, (server, tool) =>
    bundle.toolExecutor?.mcpToolDisplayTitles(server, tool),
  );
  bundle.subagentConversationProjections.set(session.summary.sessionId, projection);
  return projection;
}

function isTextDrain(
  drain: ReturnType<RemoteDesktopRuntime["drainActiveChildSessionEvents"]>[number],
): boolean {
  return (
    !drain.archive &&
    !drain.userTurn &&
    drain.events.every(
      (event) => event?.kind === "assistant-chunk" && typeof event.text === "string",
    )
  );
}

/** @returns Whether a sub-session event was applied (lets the tick decide whether to request a throttled push). */
export function syncSubagentConversationProjections(
  bundle: SessionBundle,
  runtime: RemoteDesktopRuntime | undefined,
): boolean {
  if (!runtime) {
    return false;
  }

  const childDrains = runtime.drainActiveChildSessionEvents();
  let index = 0;
  while (index < childDrains.length) {
    const childDrain = childDrains[index++]!;
    // A later drain in this batch may already include the next user turn.
    const session =
      childDrain.archive ??
      resolveSubagentSessionForProjection(bundle, runtime, childDrain.sessionId);
    if (!session) {
      continue;
    }

    const projection = ensureSubagentConversationProjection(bundle, session);
    projection.applyDrainedEvents(childDrain.events);
    let next = childDrains[index];
    if (childDrain.userTurn) {
      const { text, sender } = childDrain.userTurn;
      projection.messageTimeline.beginUserTurn(text, sender ? { sender } : {});
    } else if (
      next?.sessionId === childDrain.sessionId &&
      isTextDrain(childDrain) &&
      isTextDrain(next) &&
      projection.hasAllHistoryUserTurns(session)
    ) {
      // Consecutive text chunks cannot change the recovered prompts. Keep each runtime
      // batch intact, but only publish the messages the viewer can observe after this sync.
      do {
        projection.applyDrainedEvents(next.events);
        next = childDrains[++index];
      } while (next?.sessionId === childDrain.sessionId && isTextDrain(next));
    }
    const syncedMessages = projection.toMessages();
    bundle.subagentDesktopMessagesBySessionId.set(childDrain.sessionId, syncedMessages);
    projection.markPublished(syncedMessages);
  }
  syncSubagentWorktreeBootstrapCards(bundle, runtime);
  return childDrains.length > 0;
}

function syncSubagentWorktreeBootstrapCards(
  bundle: SessionBundle,
  runtime: RemoteDesktopRuntime,
): void {
  for (const session of runtime.childSessionArchives()) {
    if (!isWorktreeSubagentSession(session.summary)) {
      continue;
    }

    const sessionId = session.summary.sessionId;
    const projection = ensureSubagentConversationProjection(bundle, session);
    const cardUpdated = projection.syncWorktreeBootstrapCard(session.summary.status);
    if (
      cardUpdated ||
      projection.needsPublish(bundle.subagentDesktopMessagesBySessionId.get(sessionId))
    ) {
      const syncedMessages = projection.toMessages();
      bundle.subagentDesktopMessagesBySessionId.set(sessionId, syncedMessages);
      projection.markPublished(syncedMessages);
    }
  }
}
