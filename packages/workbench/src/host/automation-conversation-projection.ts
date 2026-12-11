import { setImmediate as waitForImmediate } from "node:timers/promises";

import type { RuntimeEvent, RuntimeTurnResult } from "@spiritagent/agent-core";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import {
  DesktopMessageTimeline,
  type DesktopTimelineSegmentKind,
  type DesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/message-timeline";
import {
  applyDrainedRuntimeEvents,
  DesktopRuntimeEventOrchestrator,
} from "@spiritagent/sessions/host/runtime-event-orchestrator";
import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import {
  buildArchiveAssistantAuxFromConversation,
  buildArchiveMessagesFromConversation,
  sanitizeConversationMessagesForPersistence,
} from "@spiritagent/sessions/host/sessions";

function nextMessageIdFromMessages(messages: ConversationMessageSnapshot[]): number {
  return Math.max(0, ...messages.map((message) => message.id)) + 1;
}

export class AutomationConversationProjection {
  readonly messageTimeline: DesktopMessageTimeline;
  private readonly runtimeEvents: DesktopRuntimeEventOrchestrator;
  private messageIdCounter: number;
  private deferredRuntimeHostEvents: RuntimeEvent<DesktopToolRequest>[] = [];
  private responsesBuiltInPreviewSeenCallIds = new Set<string>();
  private nextTimelineAssistantSegmentKind: DesktopTimelineSegmentKind = "initial";
  private runtime: RemoteDesktopRuntime | undefined;

  private constructor(messages: ConversationMessageSnapshot[]) {
    this.messageIdCounter = nextMessageIdFromMessages(messages);
    this.messageTimeline = DesktopMessageTimeline.fromMessages(messages, {
      allocateMessageId: () => this.allocateMessageId(),
      reserveMessageId: (messageId) => {
        this.messageIdCounter = Math.max(this.messageIdCounter, messageId + 1);
      },
    });
    this.runtimeEvents = new DesktopRuntimeEventOrchestrator({
      runtime: () => this.runtime,
      messageTimeline: () => this.messageTimeline,
      takeNextAssistantSegmentKind: () => this.nextTimelineAssistantSegmentKind,
      clearCurrentTurnSkills: () => {},
      setLastRuntimeError: () => {},
      refreshArchiveFromRuntime: () => {},
      dispatchExtensionEvent: () => {},
    });
  }

  static create(): AutomationConversationProjection {
    return new AutomationConversationProjection([]);
  }

  bindRuntime(runtime: RemoteDesktopRuntime): void {
    this.runtime = runtime;
  }

  beginUserTurn(userContent: string): void {
    const trimmed = userContent.trim();
    if (!trimmed) {
      return;
    }
    this.messageTimeline.beginUserTurn(trimmed, { messageId: this.allocateMessageId() });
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

  applyCompletedTurnResult(result: RuntimeTurnResult<unknown, DesktopToolRequest>): void {
    this.runtimeEvents.applyCompletedTurnResult(result);
    this.runtimeEvents.syncTurnTailState();
    this.nextTimelineAssistantSegmentKind = "initial";
  }

  toMessages(): ConversationMessageSnapshot[] {
    return sanitizeConversationMessagesForPersistence(this.messageTimeline.toMessages());
  }

  timelineSnapshot(): DesktopTimelineTurnSnapshot[] {
    return this.messageTimeline.snapshot();
  }

  buildArchivePayload(): {
    messages: ReturnType<typeof buildArchiveMessagesFromConversation>;
    assistantAux: ReturnType<typeof buildArchiveAssistantAuxFromConversation>;
  } {
    const desktopMessages = this.toMessages();
    return {
      messages: buildArchiveMessagesFromConversation(desktopMessages),
      assistantAux: buildArchiveAssistantAuxFromConversation(desktopMessages),
    };
  }

  private allocateMessageId(): number {
    const next = this.messageIdCounter;
    this.messageIdCounter += 1;
    return next;
  }
}

export async function runAutomationStreamingTurn(
  runtime: RemoteDesktopRuntime,
  projection: AutomationConversationProjection,
  startTurn: () => Promise<void>,
): Promise<RuntimeTurnResult<unknown, DesktopToolRequest>> {
  await startTurn();
  while (true) {
    const completed = runtime.takeCompletedTurnResult();
    if (completed) {
      projection.applyDrainedEvents(runtime.drainEvents());
      projection.applyCompletedTurnResult(completed);
      return completed;
    }
    if (!runtime.isBusy()) {
      throw new Error("Automation runtime ended without a turn result.");
    }
    runtime.tickThinkingSpinner();
    await runtime.poll();
    projection.applyDrainedEvents(runtime.drainEvents());
    await waitForImmediate();
  }
}
