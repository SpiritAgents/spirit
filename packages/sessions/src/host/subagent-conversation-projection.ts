import type {
  RuntimeEvent,
  SubagentSessionArchiveEntry,
  SubagentSessionStatus,
} from "@spiritagent/agent-core";
import { buildSubagentConversationSnapshots } from "../subagent-viewer.js";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import { DesktopMessageTimeline, type DesktopTimelineSegmentKind } from "./message-timeline.js";
import {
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
  return Math.max(0, ...messages.map((message) => message.id)) + 1;
}

function recoverMissingTurns(
  session: SubagentSessionArchiveEntry,
  stored: ConversationMessageSnapshot[],
): ConversationMessageSnapshot[] {
  const turns = stored.filter((message) => message.role === "user").length;
  if (session.llmHistory.filter((entry) => entry.role === "user").length <= turns) return stored;

  // Replay missed turns up to the latest prompt. Its reply comes from the live event stream.
  const history = buildSubagentConversationSnapshots(session.llmHistory, {
    sessionStatus: session.summary.status,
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
      refreshArchiveFromRuntime: () => {},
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
    if (isWorktreeSubagentSession(session.summary)) {
      syncWorktreeBootstrapCardOnProjection(
        projection,
        session.summary.status,
        session.summary.sessionId,
      );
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

  toMessages(): ConversationMessageSnapshot[] {
    return sanitizeConversationMessagesForPersistence(this.messageTimeline.toMessages());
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

/** @returns Whether a sub-session event was applied (lets the tick decide whether to request a throttled push). */
export function syncSubagentConversationProjections(
  bundle: SessionBundle,
  runtime: RemoteDesktopRuntime | undefined,
): boolean {
  if (!runtime) {
    return false;
  }

  const childDrains = runtime.drainActiveChildSessionEvents();
  for (const childDrain of childDrains) {
    // A later drain in this batch may already include the next user turn.
    const session =
      childDrain.archive ??
      resolveSubagentSessionForProjection(bundle, runtime, childDrain.sessionId);
    if (!session) {
      continue;
    }

    const projection = ensureSubagentConversationProjection(bundle, session);
    projection.applyDrainedEvents(childDrain.events);
    if (childDrain.userText) projection.messageTimeline.beginUserTurn(childDrain.userText);
    const syncedMessages = projection.toMessages();
    bundle.subagentDesktopMessagesBySessionId.set(childDrain.sessionId, syncedMessages);
  }
  syncSubagentWorktreeBootstrapCards(bundle, runtime);
  return childDrains.length > 0;
}

function syncWorktreeBootstrapCardOnProjection(
  projection: SubagentConversationProjection,
  status: SubagentSessionStatus,
  sessionId: string,
): void {
  const phase = resolveWorktreeBootstrapCardPhaseFromSubagentStatus(status);
  if (!phase) {
    return;
  }
  upsertWorktreeBootstrapCardInTimeline(projection.messageTimeline, sessionId, phase);
}

function syncSubagentWorktreeBootstrapCards(
  bundle: SessionBundle,
  runtime: RemoteDesktopRuntime,
): void {
  for (const session of runtime.childSessionArchives()) {
    const isWorktreeSubagent = isWorktreeSubagentSession(session.summary);
    if (!isWorktreeSubagent) {
      continue;
    }

    const projection = ensureSubagentConversationProjection(bundle, session);
    syncWorktreeBootstrapCardOnProjection(
      projection,
      session.summary.status,
      session.summary.sessionId,
    );
    bundle.subagentDesktopMessagesBySessionId.set(
      session.summary.sessionId,
      projection.toMessages(),
    );
  }
}
