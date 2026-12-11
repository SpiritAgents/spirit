import { formatNestedAgentsReminder, type NestedAgentsNotification } from "../../nested-agents.js";
import type { DeferredUserGuidance, RuntimeToolExecution } from "../types.js";

/**
 * Owns per-turn Code Mode execution queues and side-channel state (finish_task captures,
 * nested AGENTS.md notifications, deduplicated inner call IDs, deferred user guidances, and
 * foreground abort controller).
 */
export class CodeModeRuntimeState<ToolRequest> {
  foregroundAbortController = new AbortController();
  readonly finishTaskExecutions = new Map<string, RuntimeToolExecution<ToolRequest>>();
  readonly nestedAgentsByToolCallId = new Map<string, NestedAgentsNotification[]>();
  readonly deliveredToolCallIds = new Set<string>();
  readonly deferredUserGuidances: DeferredUserGuidance[] = [];

  abortForeground(reason?: unknown): void {
    this.foregroundAbortController.abort(reason);
    this.foregroundAbortController = new AbortController();
  }

  clearPerTurnCaches(): void {
    this.finishTaskExecutions.clear();
    this.nestedAgentsByToolCallId.clear();
    this.deliveredToolCallIds.clear();
  }

  clearAll(): void {
    this.clearPerTurnCaches();
    this.deferredUserGuidances.length = 0;
  }

  recordFinishTask(
    outerToolCallId: string,
    execution: RuntimeToolExecution<ToolRequest>,
    shuttingDown: boolean,
  ): void {
    if (!shuttingDown) {
      this.finishTaskExecutions.set(outerToolCallId, execution);
    }
  }

  takeFinishTask(outerToolCallId: string): RuntimeToolExecution<ToolRequest> | undefined {
    const captured = this.finishTaskExecutions.get(outerToolCallId);
    this.finishTaskExecutions.delete(outerToolCallId);
    return captured;
  }

  recordNestedAgents(
    outerToolCallId: string,
    notifications: readonly NestedAgentsNotification[],
    onLateReminder: (reminder: string) => void,
  ): void {
    if (notifications.length === 0) {
      return;
    }
    if (this.deliveredToolCallIds.has(outerToolCallId)) {
      const reminder = formatNestedAgentsReminder(notifications);
      if (reminder) {
        onLateReminder(reminder);
      }
      return;
    }
    const existing = this.nestedAgentsByToolCallId.get(outerToolCallId) ?? [];
    for (const item of notifications) {
      const index = existing.findIndex((candidate) => candidate.path === item.path);
      if (index >= 0) {
        existing[index] = item;
      } else {
        existing.push(item);
      }
    }
    this.nestedAgentsByToolCallId.set(outerToolCallId, existing);
  }

  takeNestedAgents(toolCallId: string): readonly NestedAgentsNotification[] {
    this.deliveredToolCallIds.add(toolCallId);
    const collected = this.nestedAgentsByToolCallId.get(toolCallId) ?? [];
    this.nestedAgentsByToolCallId.delete(toolCallId);
    return collected;
  }

  drainDeferredGuidances(): DeferredUserGuidance[] {
    if (this.deferredUserGuidances.length === 0) {
      return [];
    }
    return this.deferredUserGuidances.splice(0, this.deferredUserGuidances.length);
  }
}
