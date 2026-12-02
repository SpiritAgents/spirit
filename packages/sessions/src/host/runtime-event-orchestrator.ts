import {
  isResponsesBuiltInToolName,
  previewRequestFromStreamingArguments,
  resolveResponsesBuiltInToolStreamPhaseFromArgumentsJson,
  type JsonObject,
  type RuntimeEvent,
  type RuntimeToolExecution,
  type RuntimeTurnResult,
  type ToolExecutionHostUi,
} from "@spiritagent/agent-core";
import { toolCallPhaseShowsShimmer } from "../lib/tool-call-shimmer.js";
import {
  appendBackgroundTaskOutput,
  backgroundTaskNotificationTool,
} from "../lib/background-task-display.js";
import type { HostExtensionEvent } from "@spiritagent/extensions";

import {
  attachEditFileLineDelta,
  type AttachEditFileLineDeltaSource,
  type EditFileLineDelta,
  preserveDeleteFileBaseline,
  preserveDeleteFileLineDelta,
} from "../lib/edit-file-line-delta.js";
import {
  FILE_DIFF_TOOL_NAMES,
  preserveFileToolDiffArguments,
  serializeFileToolDiffArgumentsJson,
} from "../lib/file-tool-diff-source.js";
import i18n from "../lib/i18n-host.js";
import { buildApprovalPromptView } from "../lib/approval-prompt.js";
import {
  diagnosticsPathsHeadlineDetail,
  parseDiagnosticsPathsFromRequest,
} from "../lib/diagnostics-path-display.js";
import { resolveTodoWriteBeforeSnapshot } from "../lib/todo-tool-display.js";
import {
  buildContextUsagePercent,
  type ContextUsageModelProfile,
  parseModelContextLength,
  resolveModelContextLength,
} from "../lib/context-usage.js";
import type {
  ConversationContextUsageSnapshot,
  ConversationMessageSnapshot,
  DesktopModelCatalogHint,
  ToolBlockSnapshot,
} from "../types.js";
import {
  parseProviderToolSpiritUiPreview,
  providerToolInputJsonFromRequest,
} from "./provider-tool-preview.js";
import { boundToolOutputExcerpt } from "./tool-output-excerpt.js";
import type { DesktopToolRequest } from "./contracts.js";
import type { DesktopHostRuntime } from "./runtime.js";
import type { DesktopMessageTimeline, DesktopTimelineSegmentKind } from "./message-timeline.js";
import { hasAssistantToolInCurrentTurn } from "../lib/conversation-thinking-ui.js";
import {
  assistantPrefixBeforeFirstToolInCurrentTurn,
  assistantTurnHasPlainPrefixMessage,
  finishTaskNoticeFromExecution,
  finishTaskSummaryFromExecution,
  applyToolCallSummaryCopy,
  isSubagentStatusSurfaceText,
  providerToolCallSummaryCopy,
  toolCallSummaryCopyForResponsesBuiltInTool,
  toolCallSummaryForPhase,
  toolCallSummaryForStreamingPreview,
  type ToolCallSummaryCopy,
  type ToolCallSummaryOptions,
  isFinishTaskToolName,
  lastAssistantPlainTextInHistory,
  latestUnsyncedAssistantTextInCurrentTurn,
  messageOrderDebugLevel,
  summarizeMessagesTailForOrderDebug,
  summarizeToolRowsForDebug,
  toolMessageKey,
} from "./message-ordering.js";

export interface DesktopRuntimeEventOrchestratorOptions {
  runtime: () => DesktopHostRuntime | undefined;
  messageTimeline: () => DesktopMessageTimeline;
  takeNextAssistantSegmentKind?: () => DesktopTimelineSegmentKind;
  clearCurrentTurnSkills: () => void;
  setLastRuntimeError: (error: string) => void;
  refreshArchiveFromRuntime: () => void;
  dispatchExtensionEvent: (event: HostExtensionEvent) => void;
  onTodoStoreMutated?: () => void;
  /** Incremental copy for the todo_write tool card: returns the session TODOs from before execution. */
  todoItemsBeforeWrite?: () => ReadonlyArray<{
    title: string;
    status: "pending" | "in_progress" | "completed";
  }>;
  /** delete_file: reads the file from disk by path before deletion and counts lines */
  lineDeltaForDeleteFile?: (inputPath: string) => EditFileLineDelta | undefined;
  /** delete_file: reads the full file from disk by path before deletion as the baseline */
  deleteFileBaselineForPath?: (inputPath: string) => string | undefined;
  resolveActiveModel?: () => ContextUsageModelProfile | undefined;
  /** Gates the one-shot catalog re-fetch for unknown context lengths (provider has a catalog descriptor). */
  supportsCatalogRefresh?: (model: ContextUsageModelProfile) => boolean;
  resolveCatalogHints?: () => DesktopModelCatalogHint[] | undefined;
  setContextUsage?: (usage: ConversationContextUsageSnapshot | undefined) => void;
  /** Records real input usage for conditional tiers even when the model context length is unknown. */
  setLastInputTokens?: (inputTokens: number) => void;
  refreshContextUsageCatalog?: (input: {
    usage: { inputTokens: number };
    activeModel: ContextUsageModelProfile;
  }) => void;
  currentWorkspaceRoot?: () => string;
  /** Advertised MCP display names; tool cards fall back to readable ids when absent. */
  mcpToolDisplayTitles?: ToolCallSummaryOptions["mcpToolDisplayTitles"];
}

type ProviderToolHostUi = {
  label: string;
  suppressExpand?: boolean;
};

function providerToolFromHostUi(
  hostUi: ToolExecutionHostUi | undefined,
): ProviderToolHostUi | undefined {
  const providerTool = (
    hostUi as (ToolExecutionHostUi & { providerTool?: ProviderToolHostUi }) | undefined
  )?.providerTool;
  if (!providerTool || typeof providerTool.label !== "string" || !providerTool.label.trim()) {
    return undefined;
  }
  return {
    label: providerTool.label.trim(),
    ...(providerTool.suppressExpand === true ? { suppressExpand: true } : {}),
  };
}

export class DesktopRuntimeEventOrchestrator {
  private lastApplyEventBatchId = 0;
  private messageOrderDebugLastVerboseLogMs = 0;
  private activeGenerateImageTools = new Map<string, ToolBlockSnapshot>();
  private activeGenerateVideoTools = new Map<string, ToolBlockSnapshot>();
  /**
   * In a tool-less turn, defer splitting the after-stream thinking into its own row: keep it on the
   * current assistant row's aux until body text arrives and collapses within the same AnimatedCollapse
   * instance; split it into a standalone thinking row when this segment completes.
   */
  private deferredAfterStreamThinking: string | undefined;
  /** Set when an inner `finish_task` call succeeds during the current turn. */
  private turnFinishTaskNotice: { notice: string; summary: string } | undefined;

  constructor(private readonly options: DesktopRuntimeEventOrchestratorOptions) {}

  private clearTurnErrorRetryUi(): void {
    this.options.messageTimeline().removeTurnErrorRetryMessage();
  }

  clearTurnErrorRetryState(): void {
    this.clearTurnErrorRetryUi();
  }

  private toolSummaryOptions() {
    const workspaceRoot = this.options.currentWorkspaceRoot?.().trim();
    const todosBeforeWrite = this.options.todoItemsBeforeWrite?.();
    const mcpToolDisplayTitles = this.options.mcpToolDisplayTitles;
    return {
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(todosBeforeWrite !== undefined ? { todosBeforeWrite } : {}),
      ...(mcpToolDisplayTitles ? { mcpToolDisplayTitles } : {}),
    };
  }

  private todoWriteBeforeSnapshot(toolCallId: string | undefined) {
    return resolveTodoWriteBeforeSnapshot(
      this.findExistingToolSnapshot(toolCallId)?.todoWriteBeforeTodos,
      this.options.todoItemsBeforeWrite?.() ?? [],
    );
  }

  private findExistingToolSnapshot(toolCallId: string | undefined): ToolBlockSnapshot | undefined {
    return this.options.messageTimeline().findToolSnapshot(toolCallId);
  }

  private attachLineDelta(
    tool: ToolBlockSnapshot,
    source: Omit<
      AttachEditFileLineDeltaSource,
      "resolveDeleteFileLines" | "resolveDeleteFileBaseline"
    >,
  ): ToolBlockSnapshot {
    const prior = this.findExistingToolSnapshot(tool.toolCallId);
    const attached = attachEditFileLineDelta(tool, {
      ...source,
      resolveDeleteFileLines: this.options.lineDeltaForDeleteFile,
      resolveDeleteFileBaseline: this.options.deleteFileBaselineForPath,
    });
    const withDelta = preserveDeleteFileLineDelta(tool.toolName, attached, prior?.editLineDelta);
    return preserveFileToolDiffArguments(
      tool.toolName,
      preserveDeleteFileBaseline(tool.toolName, withDelta, prior?.deleteFileBaselineText),
      prior,
    );
  }

  reset(): void {
    this.lastApplyEventBatchId = 0;
    this.messageOrderDebugLastVerboseLogMs = 0;
    this.activeGenerateImageTools.clear();
    this.activeGenerateVideoTools.clear();
    this.deferredAfterStreamThinking = undefined;
    this.turnFinishTaskNotice = undefined;
  }

  /** After-stream thinking deferred in a tool-less turn: split into a standalone thinking row when the segment completes or ends with an empty body. */
  private flushDeferredAfterStreamThinking(
    placement: "after-stream" | "before-next-tool" = "after-stream",
  ): void {
    const deferred = this.deferredAfterStreamThinking;
    if (!deferred) {
      return;
    }
    this.deferredAfterStreamThinking = undefined;
    this.options.messageTimeline().finalizeThinkingSegment(deferred, placement);
  }

  /**
   * User interrupted a streaming thought: drain first, then finalize the deferred aux, to avoid duplicating the split row with the pending row and shifting the layout down.
   */
  finalizeInterruptedDeferredThinking(
    input: {
      thinkingText?: string;
      compactionText?: string;
    } = {},
  ): void {
    const thinking = input.thinkingText?.trim() || this.deferredAfterStreamThinking?.trim() || "";
    this.deferredAfterStreamThinking = undefined;
    const timeline = this.options.messageTimeline();
    if (thinking) {
      timeline.finalizeThinkingSegment(thinking, "after-stream");
      return;
    }
    const compaction = input.compactionText?.trim() ?? "";
    if (compaction) {
      timeline.finalizeCompactionSegment(compaction);
    }
  }

  consumeCompletedTurnResult(): boolean {
    const runtime = this.options.runtime();
    if (!runtime) {
      return false;
    }

    const result = runtime.takeCompletedTurnResult();
    if (!result) {
      return false;
    }

    this.applyCompletedTurnResult(result);
    return true;
  }

  applyCompletedTurnResult(result: RuntimeTurnResult<unknown, DesktopToolRequest>): void {
    this.integrateToolExecutions(result.toolExecutions, "turn-result");
    const timeline = this.options.messageTimeline();
    switch (result.kind) {
      case "completed": {
        this.options.clearCurrentTurnSkills();
        const aux = timeline.takeLatestPendingAux();
        const finishNotice = this.turnFinishTaskNotice;
        this.turnFinishTaskNotice = undefined;
        if (finishNotice) {
          timeline.materializeFinishTaskNotice(
            finishNotice.notice,
            finishNotice.summary || result.assistantText,
          );
        } else if (result.assistantText.trim()) {
          this.clearTurnErrorRetryUi();
          timeline.materializeCompletedAssistantText(result.assistantText, aux);
        } else {
          // On streaming done with an empty body, only remove-pending-assistant runs, then clearStreamingUiState
          // finalizes the thinking; no assistant-response-completed is emitted, so consume the deferred aux and split the row here.
          this.flushDeferredAfterStreamThinking();
          timeline.completeActiveAssistantSegment();
        }
        this.options.setLastRuntimeError("");
        break;
      }
      case "failed":
        this.options.clearCurrentTurnSkills();
        this.turnFinishTaskNotice = undefined;
        {
          const aux = timeline.takeLatestPendingAux();
          const errorAux = {
            ...aux,
            turnError: true as const,
            ...(result.providerError ? { turnErrorDetail: result.providerError } : {}),
          };
          timeline.materializeTurnErrorFailureMessage(result.error, errorAux);
        }
        this.options.setLastRuntimeError(result.error);
        break;
      case "requires-approval":
      case "requires-questions":
        this.syncPendingToolStates();
        this.syncAssistantPrefixFromHistoryBeforeToolRow();
        this.options.setLastRuntimeError("");
        break;
      default:
        break;
    }

    this.options.refreshArchiveFromRuntime();
  }

  syncTurnTailState(): void {
    this.syncPendingToolStates();
    this.syncAssistantPrefixFromHistoryBeforeToolRow();
  }

  applyRuntimeHostEvents(events: RuntimeEvent<DesktopToolRequest>[]): void {
    // Child streams arrive separately through session.subagentEvents, not this root event stream.
    const timeline = this.options.messageTimeline();
    const batchId =
      events.length > 0 ? (this.lastApplyEventBatchId += 1) : this.lastApplyEventBatchId;
    for (const event of events) {
      if (event.kind === "tool-execution-ui-updated") {
        const existing = this.findExistingToolSnapshot(event.toolCallId);
        const providerTool = providerToolFromHostUi(event.hostUi);
        const providerToolLabel = providerTool?.label ?? existing?.providerToolLabel;
        const suppressExpand = providerTool?.suppressExpand ?? existing?.suppressExpand;
        const phase = existing && existing.phase !== "preview" ? existing.phase : "running";
        const providerSummary =
          providerToolLabel !== undefined
            ? providerToolCallSummaryCopy(providerToolLabel, phase)
            : undefined;
        const tool: ToolBlockSnapshot = applyToolCallSummaryCopy(
          {
            ...existing,
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            phase,
            headline: providerSummary?.headline ?? existing?.headline ?? event.toolName,
            detailLines: existing?.detailLines ?? [],
            argsExcerpt: event.argumentsJson,
            ...(event.hostUi.delay ? { delay: event.hostUi.delay } : {}),
            ...(providerToolLabel !== undefined ? { providerToolLabel } : {}),
            ...(suppressExpand ? { suppressExpand: true } : {}),
          },
          providerSummary ?? {
            headline: existing?.headline ?? event.toolName,
            ...(existing?.headlineDetail ? { headlineDetail: existing.headlineDetail } : {}),
          },
        );
        timeline.upsertToolMessage(event.toolCallId, tool);
        continue;
      }
      if (event.kind === "background-task-error") {
        this.options.setLastRuntimeError(event.error);
        continue;
      }
      if (event.kind === "background-task-notification") {
        const runtime = this.options.runtime();
        const tool = backgroundTaskNotificationTool(event, (key, options) => i18n.t(key, options));
        timeline.upsertToolMessage(tool.toolCallId!, tool);
        if (runtime?.isBusy()) {
          // Task notices precede begin-assistant-response, so the notified turn needs the same
          // post-tool placeholder as an ordinary tool completion while model output is pending.
          const placeholder = timeline.ensureAfterToolsThinkingPlaceholderRow();
          if (placeholder) {
            runtime.expectLiveReasoningPlaceholder?.();
          }
        }
        continue;
      }
      if (event.kind === "background-task-changed" || event.kind === "background-task-output") {
        const existing = this.findExistingToolSnapshot(event.task.toolCallId);
        if (!existing?.backgroundTask || existing.backgroundTask.id !== event.task.id) continue;
        const tool: ToolBlockSnapshot = {
          ...existing,
          backgroundTask: event.task,
          ...(event.kind === "background-task-output"
            ? { backgroundTaskOutput: appendBackgroundTaskOutput(existing, event.chunk) }
            : {}),
        };
        timeline.upsertToolMessage(event.task.toolCallId, tool);
        continue;
      }
      if (event.kind === "begin-assistant-response") {
        this.deferredAfterStreamThinking = undefined;
        this.turnFinishTaskNotice = undefined;
        timeline.beginAssistantSegment(this.options.takeNextAssistantSegmentKind?.() ?? "initial");
        continue;
      }
      if (event.kind === "context-usage-updated") {
        this.options.setLastInputTokens?.(event.usage.inputTokens);
        const activeModel = this.options.resolveActiveModel?.();
        const contextLength = resolveModelContextLength(
          activeModel,
          this.options.resolveCatalogHints?.(),
        );
        // A missing context length triggers one catalog re-fetch when the provider entry has a
        // catalog descriptor; the fetch itself no-ops without resolvable credentials.
        const shouldRefreshCatalog =
          activeModel !== undefined &&
          contextLength === undefined &&
          (this.options.supportsCatalogRefresh?.(activeModel) ?? false) &&
          parseModelContextLength(activeModel.contextLength) === undefined;
        if (shouldRefreshCatalog) {
          this.options.refreshContextUsageCatalog?.({
            usage: event.usage,
            activeModel,
          });
          continue;
        }
        if (!activeModel || contextLength === undefined) {
          this.options.setContextUsage?.(undefined);
        } else {
          this.options.setContextUsage?.({
            inputTokens: event.usage.inputTokens,
            contextLength,
            percent: buildContextUsagePercent(event.usage.inputTokens, contextLength),
          });
        }
        continue;
      }
      if (event.kind === "turn-error-retry") {
        timeline.upsertTurnErrorRetryMessage({
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
        });
        continue;
      }
      if (event.kind === "turn-error-retry-cleared") {
        this.clearTurnErrorRetryUi();
        continue;
      }
      if (event.kind === "update-pending-assistant-thinking") {
        if (event.text.trim() && timeline.hasFinalizedAuxInActiveSegment("thinking", event.text)) {
          continue;
        }
        timeline.updatePendingAssistantAux("thinking", event.text);
        continue;
      }
      if (event.kind === "update-pending-assistant-compaction") {
        timeline.updatePendingAssistantAux("compacting", event.text);
        continue;
      }
      if (event.kind === "assistant-chunk") {
        timeline.appendAssistantTextChunk(event.text);
        continue;
      }
      if (event.kind === "replace-pending-assistant") {
        timeline.replaceAssistantText(event.text);
        continue;
      }
      if (event.kind === "assistant-response-completed") {
        this.finalizeResponsesBuiltInToolPreviews(timeline.toMessages());
        // The collapse animation has already finished on the same instance; now split the thinking into its own row (consistent with the persisted structure).
        this.flushDeferredAfterStreamThinking();
        timeline.completeActiveAssistantSegment();
        continue;
      }
      if (event.kind === "remove-pending-assistant") {
        timeline.removePendingAssistantText();
        const runtime = this.options.runtime();
        if (runtime?.isBusy()) {
          timeline.ensureAfterToolsThinkingPlaceholderRow();
          runtime.expectLiveReasoningPlaceholder?.();
        }
        continue;
      }
      if (event.kind === "assistant-thinking-segment-finalized") {
        if (event.text.trim()) {
          const messages = timeline.toMessages();
          const turnHasTools =
            messages.length > 0 && hasAssistantToolInCurrentTurn(messages, messages.length - 1);
          const activeTurnHasTools = timeline.activeTurnHasToolRows();
          const segmentHasPreToolBody = timeline.activeSegmentHasPreToolAssistantBody();
          const deferAfterStream =
            event.placement === "after-stream" &&
            !activeTurnHasTools &&
            !turnHasTools &&
            !segmentHasPreToolBody;
          if (deferAfterStream) {
            if (timeline.hasFinalizedAuxInActiveSegment("thinking", event.text)) {
              continue;
            }
            // Tool-less: do not split the row yet. Keep the thinking on the current assistant row's aux;
            // when body text arrives it transitions from expanded to collapsed within the same
            // AnimatedCollapse instance; split the row when this segment completes.
            timeline.updatePendingAssistantAux("thinking", event.text);
            this.deferredAfterStreamThinking = event.text;
          } else {
            timeline.finalizeThinkingSegment(event.text, event.placement);
          }
        }
        continue;
      }
      if (event.kind === "tool-call-started") {
        // Inner finish_task becomes the turn's finish notice on completion, not a tool card.
        if (isFinishTaskToolName(event.toolName)) {
          continue;
        }
        const runningSummary =
          event.toolName === "generate_image"
            ? { headline: i18n.t("tool.generateImage", { context: "running" }) }
            : event.toolName === "generate_video"
              ? { headline: i18n.t("tool.generateVideo", { context: "running" }) }
              : event.toolName === "get_diagnostics"
                ? diagnosticsCheckingSummary(event.request)
                : toolCallSummaryForPhase(
                    "running",
                    event.toolName,
                    event.request,
                    this.toolSummaryOptions(),
                  );
        const runningTool: ToolBlockSnapshot = this.attachLineDelta(
          applyToolCallSummaryCopy(
            {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              ...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}),
              phase: "running",
              headline: runningSummary.headline,
              detailLines: [],
              argsExcerpt: JSON.stringify(event.request, null, 2),
              ...(event.toolName === "todo_write"
                ? { todoWriteBeforeTodos: [...this.todoWriteBeforeSnapshot(event.toolCallId)] }
                : {}),
            },
            runningSummary,
          ),
          { request: event.request },
        );
        if (event.toolName === "generate_image") {
          this.activeGenerateImageTools.set(event.toolCallId, runningTool);
        }
        if (event.toolName === "generate_video") {
          this.activeGenerateVideoTools.set(event.toolCallId, runningTool);
        }
        timeline.upsertToolMessage(event.toolCallId, runningTool);
        this.options.dispatchExtensionEvent({
          type: "onToolCall",
          detail: {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            request: event.request as JsonObject,
          },
        });
        continue;
      }
      if (event.kind === "approval-resolved") {
        this.integrateApprovalResolution(event);
        this.options.dispatchExtensionEvent({
          type: "onApprovalResolved",
          detail: {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            decisionKind: event.decisionKind,
            request: event.request as JsonObject,
          },
        });
        continue;
      }
      if (event.kind === "tool-execution-output-chunk") {
        const existing = this.findExistingToolSnapshot(event.toolCallId);
        if (!existing || existing.backgroundTask) {
          continue;
        }
        const updated: ToolBlockSnapshot = {
          ...existing,
          outputExcerpt: boundToolOutputExcerpt(`${existing.outputExcerpt ?? ""}${event.chunk}`),
        };
        timeline.upsertToolMessage(event.toolCallId, updated);
        continue;
      }
      if (event.kind === "tool-execution-finished") {
        if (event.execution.toolName === "generate_image" && event.execution.toolCallId) {
          this.activeGenerateImageTools.delete(event.execution.toolCallId);
        }
        if (event.execution.toolName === "generate_video" && event.execution.toolCallId) {
          this.activeGenerateVideoTools.delete(event.execution.toolCallId);
        }
        this.integrateToolExecutions([event.execution], "event");
        if (!this.turnFinishTaskNotice && this.options.runtime()?.isBusy()) {
          const placeholder = timeline.ensureAfterToolsThinkingPlaceholderRow();
          if (placeholder) {
            this.options.runtime()?.expectLiveReasoningPlaceholder?.();
          }
        }
        this.options.dispatchExtensionEvent({
          type: "onToolResult",
          detail: {
            toolCallId: event.execution.toolCallId,
            toolName: event.execution.toolName,
            output: event.execution.output,
            failed: event.execution.failed,
            request: event.execution.request as JsonObject,
          },
        });
        continue;
      }
      if (event.kind !== "streaming-tool-preview") {
        continue;
      }
      // Before the tool preview, materialize the thinking deferred on the body aux into its own row (before-tools), so inserting the tool does not strip it away.
      this.flushDeferredAfterStreamThinking("before-next-tool");
      const isResponsesBuiltIn = isResponsesBuiltInToolName(event.toolName);
      // Provider-executed built-in calls carry `_spiritUi` excerpts and `suppressExpand`.
      const spiritUi = parseProviderToolSpiritUiPreview(event.argumentsJson);
      const suppressExpand = spiritUi?.suppressExpand === true;
      const previewRequest = previewRequestFromStreamingArguments(
        event.toolName,
        event.argumentsJson,
      );
      const argsExcerpt = spiritUi?.inputExcerpt?.trim()
        ? spiritUi.inputExcerpt
        : previewRequest !== undefined
          ? JSON.stringify(previewRequest, null, 2)
          : event.argumentsJson;
      const previewSummary = toolCallSummaryForStreamingPreview(
        timeline.toMessages(),
        event.toolCallId,
        event.toolName,
        previewRequest,
        this.toolSummaryOptions(),
      );
      const streamPhase = isResponsesBuiltIn
        ? resolveResponsesBuiltInToolStreamPhaseFromArgumentsJson(event.argumentsJson)
        : undefined;
      const toolPhase: ToolBlockSnapshot["phase"] =
        streamPhase === "succeeded" ? "succeeded" : streamPhase === "failed" ? "failed" : "preview";
      const summaryCopy = isResponsesBuiltIn
        ? toolCallSummaryCopyForResponsesBuiltInTool(
            event.toolName,
            toolPhase,
            previewSummary,
            spiritUi,
          )
        : previewSummary;
      const runningTool: ToolBlockSnapshot = applyToolCallSummaryCopy(
        {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          phase: toolPhase,
          headline: summaryCopy.headline,
          detailLines: spiritUi?.detailLines ?? [],
          argsExcerpt,
          ...(spiritUi?.outputExcerpt ? { outputExcerpt: spiritUi.outputExcerpt } : {}),
          ...(suppressExpand ? { suppressExpand: true } : {}),
        },
        summaryCopy,
      );
      timeline.upsertToolMessage(event.toolCallId, runningTool);
      if (
        isResponsesBuiltIn &&
        (toolPhase === "succeeded" || toolPhase === "failed") &&
        this.options.runtime()?.isBusy()
      ) {
        // On Gateway resume with pre-tool body text, remove-pending-assistant is not emitted (body non-empty),
        // so the placeholder row cannot hang off that event alone; seed the after-tools Thinking placeholder as soon as a built-in tool's final state lands.
        timeline.ensureAfterToolsThinkingPlaceholderRow();
      }
    }
    this.logMessageOrderApplyBatch(batchId, events, timeline.toMessages());
  }

  syncAssistantPrefixFromHistoryBeforeToolRow(): void {
    const runtime = this.options.runtime();
    if (!runtime) {
      return;
    }
    const messages = this.options.messageTimeline().toMessages();

    const pendingTrim = runtime.pendingAssistantText().trim();
    const awaitingInteractive =
      Boolean(runtime.currentPendingApproval()) || Boolean(runtime.currentPendingQuestions());

    if (pendingTrim && !awaitingInteractive) {
      return;
    }

    const history = runtime.history();
    const prefixFromUnsyncedLatest = latestUnsyncedAssistantTextInCurrentTurn(history, messages);
    const prefixFromBeforeFirst = assistantPrefixBeforeFirstToolInCurrentTurn(history);
    const prefixFromLastAssistant = lastAssistantPlainTextInHistory(history);
    const prefix =
      (awaitingInteractive && pendingTrim
        ? pendingTrim
        : awaitingInteractive
          ? (prefixFromUnsyncedLatest ?? prefixFromLastAssistant ?? prefixFromBeforeFirst)
          : (prefixFromUnsyncedLatest ?? prefixFromBeforeFirst)
      )?.trim() ?? "";
    const messageCount = messages.length;
    const lastMessage = messageCount > 0 ? messages[messageCount - 1] : undefined;

    if (!prefix || messageCount === 0) {
      return;
    }

    if (isSubagentStatusSurfaceText(prefix)) {
      return;
    }

    const hasPlainPrefix = assistantTurnHasPlainPrefixMessage(messages, prefix);
    if (hasPlainPrefix) {
      return;
    }

    const isLaterUnsyncedPrefix =
      !awaitingInteractive &&
      prefixFromUnsyncedLatest !== undefined &&
      prefix === prefixFromUnsyncedLatest &&
      prefixFromUnsyncedLatest !== prefixFromBeforeFirst;

    if (isLaterUnsyncedPrefix) {
      const insertAt = messages.length;
      const before = insertAt > 0 ? messages[insertAt - 1] : undefined;
      if (before?.role === "assistant" && !before.tool && before.content.trim() === prefix) {
        return;
      }
      this.insertAssistantPrefix(prefix, `append-unsynced-prefix@${insertAt}`);
      return;
    }

    if (awaitingInteractive) {
      const approval = runtime.currentPendingApproval();
      const questions = runtime.currentPendingQuestions();
      const key = approval
        ? toolMessageKey(approval)
        : questions
          ? toolMessageKey(questions)
          : undefined;
      if (key) {
        const index = messages.findIndex(
          (message) => message.role === "assistant" && message.tool?.toolCallId === key,
        );
        if (index >= 0) {
          const before = index > 0 ? messages[index - 1] : undefined;
          if (before?.role === "assistant" && !before.tool && before.content.trim() === prefix) {
            return;
          }
          this.insertAssistantPrefix(prefix, `splice-before-approval@${index}`);
        }
      }
      return;
    }

    if (lastMessage!.role === "user") {
      this.insertAssistantPrefix(prefix, "push-after-user");
      return;
    }

    if (lastMessage!.role === "assistant" && lastMessage!.tool) {
      this.insertAssistantPrefix(prefix, "append-prefix-after-tool");
      return;
    }

    if (
      lastMessage!.role === "assistant" &&
      !lastMessage!.tool &&
      lastMessage!.content.trim() &&
      lastMessage!.content.trim() !== prefix
    ) {
      if (!lastMessage!.content.trim().startsWith(prefix)) {
        this.insertAssistantPrefix(prefix, "append-prefix-before-tail");
      }
      return;
    }
  }

  syncPendingToolStates(): void {
    const runtime = this.options.runtime();
    const timeline = this.options.messageTimeline();
    const approval = runtime?.currentPendingApproval();
    if (approval && !approval.subagentSessionId) {
      const approvalSummary = toolCallSummaryForPhase(
        "pending-approval",
        approval.toolName,
        approval.request,
        this.toolSummaryOptions(),
      );
      const fileToolDiffArgumentsJson = FILE_DIFF_TOOL_NAMES.has(approval.toolName)
        ? serializeFileToolDiffArgumentsJson(approval.request)
        : undefined;
      const pendingTool: ToolBlockSnapshot = this.attachLineDelta(
        applyToolCallSummaryCopy(
          {
            toolCallId: toolMessageKey(approval),
            toolName: approval.toolName,
            phase: "pending-approval",
            headline: approvalSummary.headline,
            detailLines: [
              buildApprovalPromptView(approval.prompt, approval.toolName, i18n.t).body,
              ...(approval.autoReviewBlockReason?.trim()
                ? [approval.autoReviewBlockReason.trim()]
                : []),
            ],
            argsExcerpt: JSON.stringify(approval.request, null, 2),
            ...(fileToolDiffArgumentsJson ? { fileToolDiffArgumentsJson } : {}),
          },
          approvalSummary,
        ),
        { request: approval.request },
      );
      timeline.upsertToolMessage(toolMessageKey(approval), pendingTool);
    }

    const questions = runtime?.currentPendingQuestions();
    if (questions) {
      const pendingTool: ToolBlockSnapshot = {
        toolCallId: toolMessageKey(questions),
        toolName: questions.toolName,
        phase: "pending-approval",
        headline: i18n.t("tool.awaitingInfo", { toolName: questions.toolName }),
        detailLines: [questions.questions.title ?? i18n.t("tool.answerFormQuestions")],
        argsExcerpt: JSON.stringify(questions.questions, null, 2),
      };
      timeline.upsertToolMessage(toolMessageKey(questions), pendingTool);
    }

    for (const toolMap of [this.activeGenerateImageTools, this.activeGenerateVideoTools]) {
      for (const [toolCallId, tool] of toolMap) {
        const runningTool: ToolBlockSnapshot = {
          ...tool,
          phase: "running",
        };
        timeline.upsertToolMessage(toolCallId, runningTool);
      }
    }
  }

  private integrateToolExecutions(
    executions: RuntimeToolExecution<DesktopToolRequest>[],
    source: "event" | "turn-result",
  ): void {
    const timeline = this.options.messageTimeline();
    for (const execution of executions) {
      if (isFinishTaskToolName(execution.toolName)) {
        if (!execution.failed) {
          const summary = finishTaskSummaryFromExecution(execution);
          const notice = finishTaskNoticeFromExecution(execution);
          if (notice) {
            this.turnFinishTaskNotice = { notice, summary };
            timeline.materializeFinishTaskNotice(notice, summary);
          }
        }
        continue;
      }
      if (execution.toolName === "generate_image" && execution.toolCallId) {
        this.activeGenerateImageTools.delete(execution.toolCallId);
      }
      if (execution.toolName === "generate_video" && execution.toolCallId) {
        this.activeGenerateVideoTools.delete(execution.toolCallId);
      }
      const callId = execution.toolCallId || `tool:${execution.toolName}`;
      const existingSnapshot = this.findExistingToolSnapshot(callId);
      if (source === "turn-result") {
        if (existingSnapshot?.phase === "succeeded" || existingSnapshot?.phase === "failed") {
          continue;
        }
      }
      const imagePaths = imagePathsFromExecution(execution);
      const videoPaths = videoPathsFromExecution(execution);
      const todosBeforeWrite =
        execution.toolName === "todo_write" ? this.todoWriteBeforeSnapshot(callId) : undefined;
      const hostUiProviderTool = providerToolFromHostUi(execution.hostUi);
      const providerToolLabel = hostUiProviderTool?.label ?? existingSnapshot?.providerToolLabel;
      const suppressExpand = hostUiProviderTool?.suppressExpand ?? existingSnapshot?.suppressExpand;
      const executionSummary =
        providerToolLabel !== undefined
          ? providerToolCallSummaryCopy(
              providerToolLabel,
              execution.failed ? "failed" : "succeeded",
            )
          : execution.toolName === "generate_image"
            ? {
                headline: execution.failed
                  ? i18n.t("tool.imageGenFailed")
                  : i18n.t("tool.imageGenComplete"),
              }
            : execution.toolName === "generate_video"
              ? {
                  headline: execution.failed
                    ? i18n.t("tool.videoGenFailed")
                    : i18n.t("tool.videoGenComplete"),
                }
              : toolCallSummaryForPhase(
                  execution.failed ? "failed" : "succeeded",
                  execution.toolName,
                  execution.request,
                  execution.toolName === "todo_write"
                    ? {
                        ...this.toolSummaryOptions(),
                        executionOutput: execution.output,
                        todosBeforeWrite,
                      }
                    : execution.toolName === "read_file"
                      ? {
                          ...this.toolSummaryOptions(),
                          executionOutput: execution.output,
                        }
                      : this.toolSummaryOptions(),
                );
      // The executed request is the authoritative full-fidelity record: refresh it on completion
      // (the preview/approval-phase excerpt may be a different shape or stale). Provider tool
      // cards show the call arguments JSON as the Input (MCP-style); responses built-in tools
      // keep their curated provider-UI excerpt (e.g. the search query).
      const providerToolInputJson =
        providerToolLabel !== undefined
          ? providerToolInputJsonFromRequest(execution.request)
          : undefined;
      const curatedExcerpt =
        providerToolInputJson ??
        (isResponsesBuiltInToolName(execution.toolName)
          ? existingSnapshot?.argsExcerpt?.trim()
          : undefined);
      const argsExcerpt = curatedExcerpt || JSON.stringify(execution.request, null, 2);
      const fileToolDiffArgumentsJson = FILE_DIFF_TOOL_NAMES.has(execution.toolName)
        ? serializeFileToolDiffArgumentsJson(execution.request)
        : undefined;
      const toolBlock: ToolBlockSnapshot = this.attachLineDelta(
        applyToolCallSummaryCopy(
          {
            toolCallId: callId,
            toolName: execution.toolName,
            phase: execution.failed ? "failed" : "succeeded",
            headline: executionSummary.headline,
            detailLines: [],
            argsExcerpt,
            // The snapshot is copied into every live delta and every persisted timeline, so it
            // carries a bounded excerpt. Output above the model context budget, which is smaller
            // than this bound, is archived in full by the runtime's tool output archive.
            outputExcerpt: boundToolOutputExcerpt(execution.output),
            ...((execution.hostUi?.delay ?? existingSnapshot?.delay)
              ? { delay: execution.hostUi?.delay ?? existingSnapshot?.delay }
              : {}),
            ...(execution.hostUi?.backgroundTask
              ? { backgroundTask: execution.hostUi.backgroundTask }
              : {}),
            ...(execution.hostUi?.backgroundTaskOutput
              ? { backgroundTaskOutput: execution.hostUi.backgroundTaskOutput }
              : {}),
            ...(suppressExpand ? { suppressExpand: true } : {}),
            ...(providerToolLabel !== undefined ? { providerToolLabel } : {}),
            ...(fileToolDiffArgumentsJson ? { fileToolDiffArgumentsJson } : {}),
            ...(imagePaths.length > 0 ? { imagePaths } : {}),
            ...(videoPaths.length > 0 ? { videoPaths } : {}),
            ...(execution.hostUi?.lspWriteDiagnostics
              ? { lspWriteDiagnostics: execution.hostUi.lspWriteDiagnostics }
              : {}),
            ...(execution.hostUi?.fileChangeDiff
              ? { fileChangeDiff: execution.hostUi.fileChangeDiff }
              : {}),
            ...(execution.hostUi?.mcpApp ? { mcpApp: execution.hostUi.mcpApp } : {}),
            ...(todosBeforeWrite !== undefined
              ? { todoWriteBeforeTodos: [...todosBeforeWrite] }
              : {}),
          },
          executionSummary,
        ),
        { request: execution.request },
      );
      const message = timeline.upsertToolMessage(callId, toolBlock);
      if (execution.toolName.startsWith("todo_") || execution.toolName === "execute") {
        this.options.onTodoStoreMutated?.();
      }
      this.logToolExecutionIntegration(source, execution, message.id);
    }
  }

  private logToolExecutionIntegration(
    source: "event" | "turn-result",
    execution: RuntimeToolExecution<DesktopToolRequest>,
    messageId: number,
  ): void {
    if (messageOrderDebugLevel() !== "verbose") {
      return;
    }

    const messages = this.options.messageTimeline().toMessages();
    const callId = execution.toolCallId || `tool:${execution.toolName}`;
    const images = imagePathsFromExecution(execution).length;
    const videos = videoPathsFromExecution(execution).length;
    console.warn(
      `[desktop-host][tool-flow] integrate source=${source} call=${callId} name=${execution.toolName} phase=${execution.failed ? "failed" : "succeeded"} msg=${messageId} images=${images} videos=${videos} tools=${summarizeToolRowsForDebug(messages, 8)} tail=${summarizeMessagesTailForOrderDebug(messages, 8)}`,
    );
  }

  private finalizeResponsesBuiltInToolPreviews(messages: ConversationMessageSnapshot[]): void {
    const timeline = this.options.messageTimeline();
    for (const message of messages) {
      const tool = message.tool;
      if (!tool || !isResponsesBuiltInToolName(tool.toolName)) {
        continue;
      }
      if (!toolCallPhaseShowsShimmer(tool.phase)) {
        continue;
      }
      const toolCallId = tool.toolCallId?.trim();
      if (!toolCallId) {
        continue;
      }
      const succeededTool: ToolBlockSnapshot = {
        ...tool,
        phase: "succeeded",
      };
      timeline.upsertToolMessage(toolCallId, succeededTool);
    }
  }

  private integrateApprovalResolution(
    event: Extract<RuntimeEvent<DesktopToolRequest>, { kind: "approval-resolved" }>,
  ): void {
    const denied = event.decisionKind === "deny" || event.decisionKind === "guidance";
    if (denied) {
      this.activeGenerateImageTools.delete(event.toolCallId);
      this.activeGenerateVideoTools.delete(event.toolCallId);
      // Keep the pending tool row in place; the following tool-execution-finished event
      // updates it to failed. Removing here races with inline approval guidance and
      // re-inserts the tool card after the user's reply.
      return;
    }

    const runningSummary = toolCallSummaryForPhase(
      "running",
      event.toolName,
      event.request,
      this.toolSummaryOptions(),
    );
    const runningTool: ToolBlockSnapshot = this.attachLineDelta(
      applyToolCallSummaryCopy(
        {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          phase: "running",
          headline: runningSummary.headline,
          detailLines: [],
          argsExcerpt: JSON.stringify(event.request, null, 2),
        },
        runningSummary,
      ),
      { request: event.request },
    );
    this.options.messageTimeline().upsertToolMessage(event.toolCallId, runningTool);
  }

  private insertAssistantPrefix(prefix: string, logLabel: string): void {
    const timeline = this.options.messageTimeline();
    timeline.insertAssistantPrefix(prefix);
    this.logMessageOrderPrefixSync(logLabel, timeline.toMessages());
  }

  private logMessageOrderApplyBatch(
    batchId: number,
    events: RuntimeEvent<DesktopToolRequest>[],
    messages: ConversationMessageSnapshot[],
  ): void {
    const mode = messageOrderDebugLevel();
    if (mode === "off") return;

    const tags: string[] = [];
    let previewCount = 0;
    for (const event of events) {
      if (event.kind === "begin-assistant-response") {
        tags.push("begin");
      } else if (event.kind === "assistant-response-completed") {
        tags.push("resp-done");
      } else if (event.kind === "remove-pending-assistant") {
        tags.push("rm-pending");
      } else if (event.kind === "assistant-thinking-segment-finalized") {
        tags.push(event.text.trim() ? "finalize" : "finalize-empty");
      } else if (event.kind === "tool-call-started") {
        tags.push(`tool-start:${event.toolName}`);
      } else if (event.kind === "tool-execution-finished") {
        tags.push(`tool-done:${event.execution.toolName}`);
      } else if (event.kind === "approval-resolved") {
        tags.push(`approval-${event.decisionKind}`);
      } else if (event.kind === "approval-requested") {
        tags.push(`approval:${event.approval.toolName}`);
      } else if (event.kind === "questions-requested") {
        tags.push(`questions:${event.questions.toolName}`);
      } else if (event.kind === "streaming-tool-preview") {
        previewCount += 1;
      }
    }

    const hasOrderTags = tags.length > 0;
    if (!hasOrderTags && previewCount === 0) {
      return;
    }

    if (mode === "compact" && !hasOrderTags) {
      return;
    }

    if (!hasOrderTags && previewCount > 0 && mode === "verbose") {
      const now = Date.now();
      if (now - this.messageOrderDebugLastVerboseLogMs < 1200) {
        return;
      }
      this.messageOrderDebugLastVerboseLogMs = now;
      tags.push(`preview×${previewCount}`);
    } else if (hasOrderTags && previewCount > 0 && mode === "verbose") {
      tags.push(`pv×${previewCount}`);
    }

    const tail = summarizeMessagesTailForOrderDebug(messages, 12);
    console.warn(
      `[desktop-host][msg-order] apply#${batchId} kinds=${tags.join(",")} placement=timeline len=${messages.length} tail=${tail}`,
    );
  }

  private logMessageOrderPrefixSync(how: string, messages: ConversationMessageSnapshot[]): void {
    if (messageOrderDebugLevel() === "off") {
      return;
    }
    const tail = summarizeMessagesTailForOrderDebug(messages, 10);
    console.warn(
      `[desktop-host][msg-order] prefix-sync ${how} len=${messages.length} tail=${tail}`,
    );
  }
}

function imagePathsFromExecution(execution: RuntimeToolExecution<DesktopToolRequest>): string[] {
  return (execution.artifacts ?? [])
    .filter((artifact) => artifact.kind === "image" && artifact.path.trim().length > 0)
    .map((artifact) => artifact.path.trim());
}

function videoPathsFromExecution(execution: RuntimeToolExecution<DesktopToolRequest>): string[] {
  return (execution.artifacts ?? [])
    .filter((artifact) => artifact.kind === "video" && artifact.path.trim().length > 0)
    .map((artifact) => artifact.path.trim());
}

function diagnosticsCheckingSummary(request: unknown): ToolCallSummaryCopy {
  const detail = diagnosticsPathsHeadlineDetail(parseDiagnosticsPathsFromRequest(request));
  return {
    headline: i18n.t("tool.diagnosticsCheck", { context: "running" }),
    ...(detail ? { headlineDetail: detail } : {}),
  };
}

export function splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview(
  events: RuntimeEvent<DesktopToolRequest>[],
  previewSeenCallIds: ReadonlySet<string> = new Set(),
): {
  toApply: RuntimeEvent<DesktopToolRequest>[];
  deferred: RuntimeEvent<DesktopToolRequest>[];
} {
  const inProgressCallIds = new Set<string>();
  const hasTerminal = new Set<string>();

  for (const event of events) {
    if (event.kind !== "streaming-tool-preview" || !isResponsesBuiltInToolName(event.toolName)) {
      continue;
    }
    const phase = resolveResponsesBuiltInToolStreamPhaseFromArgumentsJson(event.argumentsJson);
    if (phase === "succeeded" || phase === "failed") {
      hasTerminal.add(event.toolCallId);
      continue;
    }
    inProgressCallIds.add(event.toolCallId);
  }

  if (hasTerminal.size === 0) {
    return { toApply: events, deferred: [] };
  }

  const toApply: RuntimeEvent<DesktopToolRequest>[] = [];
  const deferred: RuntimeEvent<DesktopToolRequest>[] = [];

  for (const event of events) {
    if (event.kind !== "streaming-tool-preview" || !isResponsesBuiltInToolName(event.toolName)) {
      toApply.push(event);
      continue;
    }
    const phase = resolveResponsesBuiltInToolStreamPhaseFromArgumentsJson(event.argumentsJson);
    if (phase === "succeeded" || phase === "failed") {
      const deferTerminal =
        inProgressCallIds.has(event.toolCallId) || !previewSeenCallIds.has(event.toolCallId);
      if (deferTerminal) {
        deferred.push(event);
        continue;
      }
    }
    toApply.push(event);
  }

  return { toApply, deferred };
}

export function runtimeEventsIncludeAppliedResponsesBuiltInToolPreview(
  events: RuntimeEvent<DesktopToolRequest>[],
): boolean {
  return events.some((event) => {
    if (event.kind !== "streaming-tool-preview" || !isResponsesBuiltInToolName(event.toolName)) {
      return false;
    }
    // Gateway streaming preview argumentsJson is often empty/incomplete JSON (tool-input-start/delta),
    // so phase parses as undefined; both UI and split treat it as preview, and registering "preview seen" must stay consistent,
    // otherwise the final-state event is deferred forever due to the missing previewSeenCallIds entry.
    const phase = resolveResponsesBuiltInToolStreamPhaseFromArgumentsJson(event.argumentsJson);
    return phase !== "succeeded" && phase !== "failed";
  });
}

export function runtimeEventsIncludeAppliedResponsesBuiltInToolStreamingUpdate(
  events: RuntimeEvent<DesktopToolRequest>[],
): boolean {
  return events.some(
    (event) =>
      event.kind === "streaming-tool-preview" && isResponsesBuiltInToolName(event.toolName),
  );
}

/**
 * Shared drain-and-split helper for main sessions, subagent projections, and automation projections.
 * Defers terminal provider-builtin previews until an in-progress preview for that callId has been seen.
 */
export function applyDrainedRuntimeEvents(input: {
  drained: RuntimeEvent<DesktopToolRequest>[];
  deferredEvents: RuntimeEvent<DesktopToolRequest>[];
  responsesBuiltInPreviewSeenCallIds: Set<string>;
  applyEvents: (events: RuntimeEvent<DesktopToolRequest>[]) => void;
}): {
  appliedCount: number;
  deferredEvents: RuntimeEvent<DesktopToolRequest>[];
} {
  const queued = [...input.deferredEvents, ...input.drained];
  const splitBuiltin = splitRuntimeEventsForIncrementalResponsesBuiltInToolPreview(
    queued,
    input.responsesBuiltInPreviewSeenCallIds,
  );
  input.applyEvents(splitBuiltin.toApply);
  for (const event of splitBuiltin.toApply) {
    if (
      event.kind === "streaming-tool-preview" &&
      runtimeEventsIncludeAppliedResponsesBuiltInToolPreview([event])
    ) {
      input.responsesBuiltInPreviewSeenCallIds.add(event.toolCallId);
    }
  }
  return {
    appliedCount: splitBuiltin.toApply.length,
    deferredEvents: splitBuiltin.deferred,
  };
}

export function runtimeEventsIncludeAppliedHostToolStreamingUpdate(
  events: RuntimeEvent<DesktopToolRequest>[],
): boolean {
  return events.some((event) => {
    if (event.kind === "tool-call-started") {
      return !isFinishTaskToolName(event.toolName);
    }
    if (event.kind !== "streaming-tool-preview") {
      return false;
    }
    return !isResponsesBuiltInToolName(event.toolName);
  });
}
