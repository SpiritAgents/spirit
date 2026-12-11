import type {
  DeferredBackgroundToolExecutionSpec,
  PendingBackgroundToolExecution,
  RuntimeCompletedManualToolCommandResult,
} from "../types.js";

/**
 * Owns the single foreground-blocking background-tool execution slot, its FIFO deferred queue,
 * status line, and last completed manual tool command result.
 */
export class BackgroundToolSlot<State, ToolRequest> {
  pendingExecution: PendingBackgroundToolExecution<State, ToolRequest> | undefined;
  statusText: string | undefined;
  deferredExecutions: DeferredBackgroundToolExecutionSpec<State, ToolRequest>[] = [];
  completedManualResult: RuntimeCompletedManualToolCommandResult<ToolRequest> | undefined;

  takeCompletedManualResult(): RuntimeCompletedManualToolCommandResult<ToolRequest> | undefined {
    const result = this.completedManualResult;
    this.completedManualResult = undefined;
    return result;
  }

  isActive(): boolean {
    return this.pendingExecution !== undefined;
  }

  clearAll(): void {
    this.pendingExecution = undefined;
    this.statusText = undefined;
    this.deferredExecutions = [];
  }
}
