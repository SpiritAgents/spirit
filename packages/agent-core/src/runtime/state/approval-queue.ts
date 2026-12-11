import type {
  AskQuestionsResult,
  PermissionMemoryTarget,
  ToolApprovalPrompt,
} from "../../ports.js";
import type {
  CodeModePendingApprovalState,
  EarlyStreamApprovalQueueItem,
  PendingApprovalState,
  PendingManualApprovalState,
  PendingQuestionsState,
  RuntimeApprovalDecision,
  RuntimeEvent,
  RuntimePendingApproval,
  RuntimeTurnContext,
} from "../types.js";

export interface ApprovalQueueCallbacks<State, ToolRequest> {
  emitEvent(event: RuntimeEvent<ToolRequest>): void;
  resolveTurnToolState(turn: RuntimeTurnContext<ToolRequest>, fallback: State): State;
}

export function createRuntimePendingApproval<ToolRequest>(
  prompt: ToolApprovalPrompt,
  request: ToolRequest,
  toolCallId: string,
  toolName: string,
  rememberTarget: PermissionMemoryTarget | undefined,
): RuntimePendingApproval<ToolRequest> & { requestId: string } {
  return {
    requestId: crypto.randomUUID(),
    prompt,
    request,
    ...(rememberTarget !== undefined ? { rememberTarget } : {}),
    toolCallId,
    toolName,
  };
}

/**
 * Owns the single-slot approval & questions queues across formal, early-stream,
 * Code Mode inner, and manual tool approvals.
 */
export class ApprovalQueueController<State, ToolRequest> {
  pendingApproval: PendingApprovalState<State, ToolRequest> | undefined;
  earlyApprovalQueue: EarlyStreamApprovalQueueItem<State, ToolRequest>[] = [];
  codeModeApprovalQueue: CodeModePendingApprovalState<ToolRequest>[] = [];
  pendingApprovalSlotWaiters: Array<(canProceed: boolean) => void> = [];
  earlyApprovalOrderChain: Promise<void> = Promise.resolve();
  pendingQuestions: PendingQuestionsState<ToolRequest> | undefined;
  codeModeQuestionsQueue: PendingQuestionsState<ToolRequest>[] = [];
  pendingManualApproval: PendingManualApprovalState<ToolRequest> | undefined;

  attachEarlyOrderTurn(): { waitTurn: Promise<void>; releaseTurn: () => void } {
    const waitTurn = this.earlyApprovalOrderChain;
    let releaseTurn: () => void = () => {};
    this.earlyApprovalOrderChain = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    return { waitTurn, releaseTurn };
  }

  waitForSlot(): Promise<boolean> {
    return new Promise((resolve) => {
      this.pendingApprovalSlotWaiters.push(resolve);
    });
  }

  notifySlotWaiters(canProceed: boolean): void {
    if (this.pendingApprovalSlotWaiters.length === 0) {
      return;
    }
    const waiters = this.pendingApprovalSlotWaiters;
    this.pendingApprovalSlotWaiters = [];
    for (const resolve of waiters) {
      resolve(canProceed);
    }
  }

  enqueueEarlyApproval(
    callbacks: ApprovalQueueCallbacks<State, ToolRequest>,
    item: Omit<EarlyStreamApprovalQueueItem<State, ToolRequest>, "resolveDecision">,
  ): Promise<RuntimeApprovalDecision> {
    return new Promise((resolve) => {
      const queued: EarlyStreamApprovalQueueItem<State, ToolRequest> = {
        ...item,
        resolveDecision: resolve,
      };
      if (this.pendingApproval) {
        this.earlyApprovalQueue.push(queued);
        return;
      }
      this.showEarlyStreamApproval(callbacks, queued);
    });
  }

  pumpEarlyQueue(callbacks: ApprovalQueueCallbacks<State, ToolRequest>): void {
    try {
      if (this.pendingApproval) {
        return;
      }
      const next = this.earlyApprovalQueue.shift();
      if (!next) {
        return;
      }
      this.showEarlyStreamApproval(callbacks, next);
    } finally {
      this.notifySlotWaiters(true);
    }
  }

  enqueueCodeModeApproval(
    emitEvent: (event: RuntimeEvent<ToolRequest>) => void,
    pending: CodeModePendingApprovalState<ToolRequest>,
  ): void {
    if (this.pendingApproval) {
      this.codeModeApprovalQueue.push(pending);
      return;
    }
    this.pendingApproval = pending;
    emitEvent({
      kind: "approval-requested",
      approval: {
        requestId: pending.requestId,
        prompt: pending.prompt,
        request: pending.request,
        ...(pending.rememberTarget !== undefined ? { rememberTarget: pending.rememberTarget } : {}),
        toolCallId: pending.toolCallId,
        toolName: pending.toolName,
        codeModeInner: true,
      },
    });
  }

  promoteNextCodeModeApproval(emitEvent: (event: RuntimeEvent<ToolRequest>) => void): void {
    if (this.pendingApproval) {
      return;
    }
    const next = this.codeModeApprovalQueue.shift();
    if (!next) {
      return;
    }
    this.pendingApproval = next;
    emitEvent({
      kind: "approval-requested",
      approval: {
        requestId: next.requestId,
        prompt: next.prompt,
        request: next.request,
        ...(next.rememberTarget !== undefined ? { rememberTarget: next.rememberTarget } : {}),
        toolCallId: next.toolCallId,
        toolName: next.toolName,
        codeModeInner: true,
      },
    });
  }

  enqueueCodeModeQuestions(
    emitEvent: (event: RuntimeEvent<ToolRequest>) => void,
    pending: PendingQuestionsState<ToolRequest>,
  ): void {
    if (this.pendingQuestions) {
      this.codeModeQuestionsQueue.push(pending);
      return;
    }
    this.pendingQuestions = pending;
    emitEvent({
      kind: "questions-requested",
      questions: {
        requestId: pending.requestId,
        questions: pending.questions,
        request: pending.request,
        toolCallId: pending.toolCallId,
        toolName: pending.toolName,
        codeModeInner: true,
      },
    });
  }

  promoteNextCodeModeQuestions(emitEvent: (event: RuntimeEvent<ToolRequest>) => void): void {
    if (this.pendingQuestions) {
      return;
    }
    const next = this.codeModeQuestionsQueue.shift();
    if (!next) {
      return;
    }
    this.pendingQuestions = next;
    emitEvent({
      kind: "questions-requested",
      questions: {
        requestId: next.requestId,
        questions: next.questions,
        request: next.request,
        toolCallId: next.toolCallId,
        toolName: next.toolName,
        codeModeInner: true,
      },
    });
  }

  tryInvalidateUnapprovedEarly(
    callbacks: ApprovalQueueCallbacks<State, ToolRequest>,
    toolCallId: string,
  ): boolean {
    const queuedIndex = this.earlyApprovalQueue.findIndex((item) => item.toolCallId === toolCallId);
    const isQueued = queuedIndex >= 0;
    const isPending =
      this.pendingApproval?.source === "early-stream" &&
      this.pendingApproval.toolCallId === toolCallId;

    if (!isQueued && !isPending) {
      return false;
    }

    const deny: RuntimeApprovalDecision = {
      kind: "deny",
      resultText: "[cancelled] tool arguments changed before approval",
    };

    if (isQueued) {
      const [removed] = this.earlyApprovalQueue.splice(queuedIndex, 1);
      removed?.resolveDecision(deny);
    }

    if (isPending && this.pendingApproval?.source === "early-stream") {
      this.pendingApproval.resolveEarlyDecision?.(deny);
      this.pendingApproval = undefined;
      this.pumpEarlyQueue(callbacks);
    }

    return true;
  }

  clearEarlyWaiters(resultText = "[aborted] tool approval cancelled"): void {
    const deny: RuntimeApprovalDecision = { kind: "deny", resultText };
    if (this.pendingApproval?.source === "early-stream") {
      this.pendingApproval.resolveEarlyDecision?.(deny);
      this.pendingApproval = undefined;
    }
    while (this.earlyApprovalQueue.length > 0) {
      this.earlyApprovalQueue.shift()?.resolveDecision(deny);
    }
    this.notifySlotWaiters(false);
  }

  clearCodeModeApprovals(resultText = "Tool call aborted."): void {
    const deny: RuntimeApprovalDecision = { kind: "deny", resultText };
    if (this.pendingApproval?.source === "code-mode") {
      this.pendingApproval.resolveCodeModeDecision(deny);
      this.pendingApproval = undefined;
    }
    while (this.codeModeApprovalQueue.length > 0) {
      this.codeModeApprovalQueue.shift()?.resolveCodeModeDecision(deny);
    }
  }

  clearCodeModeQuestions(): void {
    const skipped: AskQuestionsResult = { status: "skipped" };
    if (this.pendingQuestions) {
      const pending = this.pendingQuestions;
      this.pendingQuestions = undefined;
      pending.resolveCodeModeQuestions(skipped);
    }
    while (this.codeModeQuestionsQueue.length > 0) {
      this.codeModeQuestionsQueue.shift()?.resolveCodeModeQuestions(skipped);
    }
  }

  removeCodeModeApprovalById(
    requestId: string,
    emitEvent: (event: RuntimeEvent<ToolRequest>) => void,
    pumpEarly: () => void,
  ): void {
    if (this.pendingApproval?.requestId === requestId) {
      this.pendingApproval = undefined;
      pumpEarly();
      this.promoteNextCodeModeApproval(emitEvent);
      return;
    }
    const index = this.codeModeApprovalQueue.findIndex((item) => item.requestId === requestId);
    if (index >= 0) {
      this.codeModeApprovalQueue.splice(index, 1);
    }
  }

  removeCodeModeQuestionsById(
    requestId: string,
    emitEvent: (event: RuntimeEvent<ToolRequest>) => void,
  ): void {
    if (this.pendingQuestions?.requestId === requestId) {
      this.pendingQuestions = undefined;
      this.promoteNextCodeModeQuestions(emitEvent);
      return;
    }
    const index = this.codeModeQuestionsQueue.findIndex((item) => item.requestId === requestId);
    if (index >= 0) {
      this.codeModeQuestionsQueue.splice(index, 1);
    }
  }

  private showEarlyStreamApproval(
    callbacks: ApprovalQueueCallbacks<State, ToolRequest>,
    item: EarlyStreamApprovalQueueItem<State, ToolRequest>,
  ): void {
    const state = callbacks.resolveTurnToolState(item.turn, item.state);
    const approval = createRuntimePendingApproval(
      item.prompt,
      item.request,
      item.toolCallId,
      item.toolName,
      item.rememberTarget,
    );
    this.pendingApproval = {
      requestId: approval.requestId,
      source: "early-stream",
      pendingUserInput: item.pendingUserInput,
      state,
      request: item.request,
      prompt: item.prompt,
      ...(item.rememberTarget !== undefined ? { rememberTarget: item.rememberTarget } : {}),
      toolCallId: item.toolCallId,
      toolName: item.toolName,
      argumentsJson: item.argumentsJson,
      remainingCalls: [],
      turn: item.turn,
      resumeAsStreaming: item.resumeAsStreaming,
      streamingEmitBeginResponse: item.streamingEmitBeginResponse,
      earlyToolExecutions: item.earlyToolExecutions,
      resolveEarlyDecision: item.resolveDecision,
    };
    callbacks.emitEvent({
      kind: "approval-requested",
      approval,
    });
  }
}
