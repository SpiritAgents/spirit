import {
  previewRequestFromStreamingArguments,
  type JsonObject,
  type RuntimeEvent,
  type RuntimePendingApproval,
  type RuntimePendingQuestions,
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
  preserveDeleteFileBaseline,
  preserveDeleteFileLineDelta,
} from "./attach-edit-file-line-delta.js";
import type { EditFileLineDelta } from "../lib/edit-file-line-delta.js";
import {
  FILE_DIFF_TOOL_NAMES,
  preserveFileToolDiffArguments,
  serializeFileToolDiffArgumentsJson,
} from "../lib/file-tool-diff-source.js";
import i18n from "@spiritagent/i18n/host";
import { buildApprovalPromptView } from "@spiritagent/api/lib/approval-prompt";
import { normalizeLocalizedToolCardHeadlines } from "@spiritagent/api/lib/tool-card-headlines";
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
} from "@spiritagent/api/types";
import { providerToolInputJsonFromRequest } from "./provider-tool-preview.js";
import { boundToolOutputExcerpt } from "./tool-output-excerpt.js";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { DesktopMessageTimeline, DesktopTimelineSegmentKind } from "./message-timeline.js";
import { hasAssistantToolInCurrentTurn } from "../lib/conversation-thinking-ui.js";
import {
  assistantTurnHasPlainPrefixMessage,
  applyToolCallSummaryCopy,
  isSubagentStatusSurfaceText,
  toolCardSummaryCopy,
  toolCallSummaryForPhase,
  toolCallSummaryForStreamingPreview,
  type ToolCallSummaryCopy,
  type ToolCallSummaryOptions,
  latestUnsyncedAssistantTextInCurrentTurn,
  messageOrderDebugLevel,
  summarizeMessagesTailForOrderDebug,
  summarizeToolRowsForDebug,
  toolMessageKey,
  toolArtifactPaths,
} from "./message-ordering.js";

export interface DesktopRuntimeEventOrchestratorOptions {
  runtime: () => RemoteDesktopRuntime | undefined;
  messageTimeline: () => DesktopMessageTimeline;
  takeNextAssistantSegmentKind?: () => DesktopTimelineSegmentKind;
  clearCurrentTurnSkills: () => void;
  setLastRuntimeError: (error: string) => void;
  syncChildArchives: () => void;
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

type ProviderToolHostUi = NonNullable<ToolExecutionHostUi["providerTool"]>;

function providerToolFromHostUi(
  hostUi: ToolExecutionHostUi | undefined,
): ProviderToolHostUi | undefined {
  const providerTool = hostUi?.providerTool;
  if (!providerTool || typeof providerTool !== "object") {
    return undefined;
  }
  const headlines = normalizeLocalizedToolCardHeadlines(providerTool.headlines);
  const suppressExpand = providerTool.suppressExpand === true ? true : undefined;
  if (!headlines && suppressExpand === undefined) {
    return undefined;
  }
  return {
    ...(headlines ? { headlines } : {}),
    ...(typeof providerTool.detail === "string" ? { detail: providerTool.detail } : {}),
    ...(suppressExpand ? { suppressExpand } : {}),
  };
}

export class DesktopRuntimeEventOrchestrator {
  private lastApplyEventBatchId = 0;
  private messageOrderDebugLastVerboseLogMs = 0;
  private activeArtifactTools = new Map<string, ToolBlockSnapshot>();
  private lastSyncedPendingApproval:
    | {
        approval: RuntimePendingApproval<DesktopToolRequest>;
        timeline: DesktopMessageTimeline;
        toolCallId: string;
        workspaceRoot: string;
        language: string;
      }
    | undefined;
  private lastSyncedPendingQuestions:
    | {
        questions: RuntimePendingQuestions<DesktopToolRequest>;
        timeline: DesktopMessageTimeline;
        toolCallId: string;
        language: string;
      }
    | undefined;
  /**
   * Keep thinking on a tool-free assistant row until body text collapses the same AnimatedCollapse
   * instance. Split out the thinking row only after the segment ends.
   */
  private deferredAfterStreamThinking: string | undefined;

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
    this.activeArtifactTools.clear();
    this.lastSyncedPendingApproval = undefined;
    this.lastSyncedPendingQuestions = undefined;
    this.deferredAfterStreamThinking = undefined;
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
        if (result.assistantText.trim()) {
          this.clearTurnErrorRetryUi();
          timeline.materializeCompletedAssistantText(result.assistantText, aux);
        } else {
          // On streaming done with an empty body, only remove-pending-assistant runs, then clearStreamingUiState
          // finalizes the thinking; no assistant-response-completed is emitted, so consume the deferred aux and split the row here.
          this.flushDeferredAfterStreamThinking();
          timeline.completeActiveAssistantSegment();
        }
        // A usable final body can still be truncated or filtered by the provider.
        const complete = result.finishReason === undefined || result.finishReason === "stop";
        timeline.markActiveTurnCompleted(undefined, complete ? "completed" : "incomplete");
        this.options.setLastRuntimeError("");
        break;
      }
      case "failed":
        this.options.clearCurrentTurnSkills();
        {
          const aux = timeline.takeLatestPendingAux();
          const errorAux = {
            ...aux,
            turnError: true as const,
            ...(result.providerError ? { turnErrorDetail: result.providerError } : {}),
          };
          timeline.materializeTurnErrorFailureMessage(result.error, errorAux);
        }
        timeline.markActiveTurnCompleted(undefined, "failed");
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

    this.options.syncChildArchives();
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
      // A native tool can arrive without a preview or even a start event. Detach
      // opening reasoning from the streamed body before inserting the first card.
      if (
        event.kind === "streaming-tool-preview" ||
        event.kind === "provider-tool" ||
        event.kind === "tool-call-started" ||
        event.kind === "tool-execution-ui-updated" ||
        event.kind === "tool-execution-finished"
      ) {
        this.flushDeferredAfterStreamThinking("before-next-tool");
      }
      if (event.kind === "plan-updated") {
        this.options.onTodoStoreMutated?.();
        continue;
      }
      if (event.kind === "tool-execution-ui-updated") {
        const existing = this.findExistingToolSnapshot(event.toolCallId);
        const providerTool = providerToolFromHostUi(event.hostUi);
        const toolCardHeadlines = providerTool?.headlines ?? existing?.toolCardHeadlines;
        const suppressExpand = providerTool?.suppressExpand ?? existing?.suppressExpand;
        const phase = existing && existing.phase !== "preview" ? existing.phase : "running";
        const providerSummary =
          toolCardHeadlines !== undefined
            ? toolCardSummaryCopy(
                toolCardHeadlines,
                event.toolName,
                phase,
                providerTool?.detail ?? existing?.headlineDetail,
              )
            : undefined;
        const progress = event.hostUi.nativeProgress;
        const tool: ToolBlockSnapshot = applyToolCallSummaryCopy(
          {
            ...existing,
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            phase,
            headline:
              providerSummary?.headline ?? progress?.title ?? existing?.headline ?? event.toolName,
            ...(progress?.output !== undefined
              ? { outputExcerpt: boundToolOutputExcerpt(progress.output) }
              : {}),
            detailLines: existing?.detailLines ?? [],
            argsExcerpt: event.argumentsJson,
            ...(event.hostUi.delay ? { delay: event.hostUi.delay } : {}),
            ...(toolCardHeadlines ? { toolCardHeadlines } : {}),
            ...(suppressExpand ? { suppressExpand: true } : {}),
          },
          providerSummary ?? {
            headline: progress?.title ?? existing?.headline ?? event.toolName,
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
        timeline.updateBackgroundTask(event.task, event.output ? () => event.output : undefined);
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
        timeline.updateBackgroundTask(
          event.task,
          event.kind === "background-task-output"
            ? (existing) => appendBackgroundTaskOutput(existing, event.chunk)
            : undefined,
        );
        continue;
      }
      if (event.kind === "begin-assistant-response") {
        this.deferredAfterStreamThinking = undefined;
        // Consume the local hint even when the journal identifies the operation itself.
        const kind = this.options.takeNextAssistantSegmentKind?.() ?? "initial";
        if (event.origin === "manual-compaction") timeline.preserveCompletedResponse();
        if (event.origin === "continuation") timeline.clearContinuationMarkers();
        timeline.beginAssistantSegment(event.origin === "continuation" ? "continuation" : kind);
        continue;
      }
      if (event.kind === "context-usage-updated") {
        const inputTokens = event.usage.contextWindow?.used ?? event.usage.inputTokens;
        this.options.setLastInputTokens?.(inputTokens);
        const activeModel = this.options.resolveActiveModel?.();
        const contextLength =
          event.usage.contextWindow?.size ??
          resolveModelContextLength(activeModel, this.options.resolveCatalogHints?.());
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
            inputTokens,
            contextLength,
            percent: buildContextUsagePercent(inputTokens, contextLength),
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
      if (event.kind === "background-compaction-completed") {
        timeline.appendBackgroundCompaction(event.text);
        continue;
      }
      if (event.kind === "update-pending-assistant-compaction") {
        timeline.updatePendingAssistantAux("compacting", event.text);
        if (event.finalized)
          timeline.finalizeCompactionSegment(event.text, event.manualCompletedAt);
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
            timeline.updatePendingAssistantAux("thinking", event.text);
            this.deferredAfterStreamThinking = event.text;
          } else {
            timeline.finalizeThinkingSegment(event.text, event.placement);
          }
        }
        continue;
      }
      if (event.kind === "tool-call-started") {
        const presentation = providerToolFromHostUi(event.hostUi);
        const runningSummary = presentation?.headlines
          ? toolCardSummaryCopy(
              presentation.headlines,
              event.toolName,
              "running",
              presentation.detail,
            )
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
        if (runningTool.artifact) this.activeArtifactTools.set(event.toolCallId, runningTool);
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
        this.integrateToolExecutions([event.execution], "event");
        if (this.options.runtime()?.isBusy()) {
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
      if (event.kind === "provider-tool") {
        const toolPhase: ToolBlockSnapshot["phase"] =
          event.phase === "start" ? "running" : event.phase === "done" ? "succeeded" : "failed";
        const existing = timeline.findToolSnapshot(event.id);
        const toolCardHeadlines =
          normalizeLocalizedToolCardHeadlines(event.headlines) ?? existing?.toolCardHeadlines;
        const detail = event.detail?.trim() || existing?.headlineDetail;
        const summaryCopy = toolCardSummaryCopy(toolCardHeadlines, event.name, toolPhase, detail);
        const argsExcerpt =
          event.input !== undefined
            ? typeof event.input === "string"
              ? event.input
              : JSON.stringify(event.input, null, 2)
            : event.argumentsJson && event.argumentsJson.length > 0
              ? event.argumentsJson
              : (existing?.argsExcerpt ?? "");
        const outputExcerpt =
          event.output !== undefined
            ? boundToolOutputExcerpt(
                typeof event.output === "string"
                  ? event.output
                  : JSON.stringify(event.output, null, 2),
              )
            : existing?.outputExcerpt;
        const suppressExpand = event.expandable === false || existing?.suppressExpand === true;
        const providerToolBlock: ToolBlockSnapshot = applyToolCallSummaryCopy(
          {
            toolCallId: event.id,
            toolName: event.name,
            phase: toolPhase,
            headline: summaryCopy.headline,
            detailLines: existing?.detailLines ?? [],
            argsExcerpt,
            ...(outputExcerpt !== undefined ? { outputExcerpt } : {}),
            ...(suppressExpand ? { suppressExpand: true } : {}),
            ...(toolCardHeadlines ? { toolCardHeadlines } : {}),
          },
          summaryCopy,
        );
        timeline.upsertToolMessage(event.id, providerToolBlock);
        if (
          (event.phase === "done" || event.phase === "error") &&
          this.options.runtime()?.isBusy()
        ) {
          timeline.ensureAfterToolsThinkingPlaceholderRow();
        }
        continue;
      }
      if (event.kind !== "streaming-tool-preview") {
        continue;
      }
      const previewRequest = previewRequestFromStreamingArguments(
        event.toolName,
        event.argumentsJson,
      );
      const argsExcerpt =
        previewRequest !== undefined
          ? JSON.stringify(previewRequest, null, 2)
          : event.argumentsJson;
      const previewSummary = toolCallSummaryForStreamingPreview(
        timeline.toMessages(),
        event.toolCallId,
        event.toolName,
        previewRequest,
        this.toolSummaryOptions(),
      );
      const runningTool: ToolBlockSnapshot = applyToolCallSummaryCopy(
        {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          phase: "preview",
          headline: previewSummary.headline,
          detailLines: [],
          argsExcerpt,
        },
        previewSummary,
      );
      timeline.upsertToolMessage(event.toolCallId, runningTool);
    }
    if (messageOrderDebugLevel() !== "off") {
      this.logMessageOrderApplyBatch(batchId, events, timeline.toMessages());
    }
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

    const prefix =
      (awaitingInteractive && pendingTrim
        ? pendingTrim
        : latestUnsyncedAssistantTextInCurrentTurn(runtime.history(), messages)
      )?.trim() ?? "";
    const messageCount = messages.length;
    const lastMessage = messageCount > 0 ? messages[messageCount - 1] : undefined;

    if (!prefix || messageCount === 0) {
      return;
    }

    if (isSubagentStatusSurfaceText(prefix)) {
      return;
    }

    if (assistantTurnHasPlainPrefixMessage(messages, prefix)) {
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
      lastMessage!.content.trim() !== prefix &&
      !lastMessage!.content.trim().startsWith(prefix)
    ) {
      this.insertAssistantPrefix(prefix, "append-prefix-before-tail");
    }
  }

  private approvalToolSummary(
    phase: "pending-approval" | "running",
    call: Pick<
      RuntimePendingApproval<DesktopToolRequest>,
      "toolCallId" | "toolName" | "request" | "hostUi"
    >,
  ): ToolCallSummaryCopy {
    const { toolCallId, toolName, request } = call;
    const summary = toolCallSummaryForPhase(phase, toolName, request, this.toolSummaryOptions());
    if (toolName !== "external" || !toolCallId) return summary;
    const declared = providerToolFromHostUi(call.hostUi);
    if (declared?.headlines)
      return {
        ...summary,
        ...toolCardSummaryCopy(declared.headlines, toolName, phase, declared.detail),
      };
    const existing = this.findExistingToolSnapshot(toolCallId);
    if (existing?.toolName !== toolName || !existing.toolCardHeadlines) return summary;
    // Resolution events can reuse the localized card from the matching start.
    return {
      ...summary,
      ...toolCardSummaryCopy(existing.toolCardHeadlines, toolName, phase, existing.headlineDetail),
    };
  }

  syncPendingToolStates(): void {
    const runtime = this.options.runtime();
    const timeline = this.options.messageTimeline();
    const approval = runtime?.currentPendingApproval();
    const language = i18n.language ?? "";
    if (approval && !approval.subagentSessionId) {
      const toolCallId = toolMessageKey(approval);
      const workspaceRoot = this.options.currentWorkspaceRoot?.().trim() ?? "";
      const approvalAlreadySynced =
        this.lastSyncedPendingApproval?.approval === approval &&
        this.lastSyncedPendingApproval.timeline === timeline &&
        this.lastSyncedPendingApproval.toolCallId === toolCallId &&
        this.lastSyncedPendingApproval.workspaceRoot === workspaceRoot &&
        this.lastSyncedPendingApproval.language === language &&
        timeline.toolPhase(toolCallId) === "pending-approval";
      if (!approvalAlreadySynced) {
        const approvalSummary = this.approvalToolSummary("pending-approval", approval);
        const fileToolDiffArgumentsJson = FILE_DIFF_TOOL_NAMES.has(approval.toolName)
          ? serializeFileToolDiffArgumentsJson(approval.request)
          : undefined;
        const { hookMessage, primaryText, body, requestedApprovalLevel } = buildApprovalPromptView(
          approval.prompt,
          approval.toolName,
          i18n.t,
        );
        const detailLines = [hookMessage, primaryText, body].filter((line): line is string =>
          Boolean(line),
        );
        if (requestedApprovalLevel) {
          detailLines.push(
            i18n.t(
              requestedApprovalLevel === "bypass-approval"
                ? "composer.approvalBypass"
                : "composer.approvalDefault",
            ),
          );
        }
        const pendingTool: ToolBlockSnapshot = this.attachLineDelta(
          applyToolCallSummaryCopy(
            {
              toolCallId,
              toolName: approval.toolName,
              phase: "pending-approval",
              headline: approvalSummary.headline,
              detailLines,
              argsExcerpt: JSON.stringify(approval.request, null, 2),
              ...(fileToolDiffArgumentsJson ? { fileToolDiffArgumentsJson } : {}),
            },
            approvalSummary,
          ),
          { request: approval.request },
        );
        timeline.upsertToolMessage(toolCallId, pendingTool);
        this.lastSyncedPendingApproval = {
          approval,
          timeline,
          toolCallId,
          workspaceRoot,
          language,
        };
      }
    } else {
      this.lastSyncedPendingApproval = undefined;
    }

    const questions = runtime?.currentPendingQuestions();
    if (questions) {
      const toolCallId = toolMessageKey(questions);
      const questionsAlreadySynced =
        this.lastSyncedPendingQuestions?.questions === questions &&
        this.lastSyncedPendingQuestions.timeline === timeline &&
        this.lastSyncedPendingQuestions.toolCallId === toolCallId &&
        this.lastSyncedPendingQuestions.language === language &&
        timeline.toolPhase(toolCallId) === "pending-approval";
      if (!questionsAlreadySynced) {
        const pendingTool: ToolBlockSnapshot = {
          toolCallId,
          toolName: questions.toolName,
          phase: "pending-approval",
          headline: i18n.t("tool.awaitingInfo", { toolName: questions.toolName }),
          detailLines: [questions.questions.title ?? i18n.t("tool.answerFormQuestions")],
          argsExcerpt: JSON.stringify(questions.questions, null, 2),
        };
        timeline.upsertToolMessage(toolCallId, pendingTool);
        this.lastSyncedPendingQuestions = {
          questions,
          timeline,
          toolCallId,
          language,
        };
      }
    } else {
      this.lastSyncedPendingQuestions = undefined;
    }

    for (const [toolCallId, tool] of this.activeArtifactTools) {
      if (timeline.toolPhase(toolCallId) !== "running")
        timeline.upsertToolMessage(toolCallId, { ...tool, phase: "running" });
    }
  }

  private integrateToolExecutions(
    executions: RuntimeToolExecution<DesktopToolRequest>[],
    source: "event" | "turn-result",
  ): void {
    const timeline = this.options.messageTimeline();
    const delivered =
      source === "turn-result" && executions.length
        ? timeline.completedToolIdsBeforeInternalDeliveries()
        : undefined;
    for (const execution of executions) {
      this.activeArtifactTools.delete(execution.toolCallId);
      const callId = execution.toolCallId || `tool:${execution.toolName}`;
      const existingSnapshot = this.findExistingToolSnapshot(callId);
      if (source === "turn-result") {
        if (!existingSnapshot && delivered?.has(callId)) continue;
        if (existingSnapshot?.phase === "succeeded" || existingSnapshot?.phase === "failed") {
          continue;
        }
      }
      const paths = toolArtifactPaths(execution.artifacts);
      const todosBeforeWrite =
        execution.toolName === "todo_write" ? this.todoWriteBeforeSnapshot(callId) : undefined;
      const hostUiProviderTool = providerToolFromHostUi(execution.hostUi);
      const toolCardHeadlines =
        hostUiProviderTool?.headlines ?? existingSnapshot?.toolCardHeadlines;
      const suppressExpand = hostUiProviderTool?.suppressExpand ?? existingSnapshot?.suppressExpand;
      const executionSummary =
        toolCardHeadlines !== undefined && execution.toolName !== "tool_call"
          ? toolCardSummaryCopy(
              toolCardHeadlines,
              execution.toolName,
              execution.failed ? "failed" : "succeeded",
              hostUiProviderTool?.detail ?? existingSnapshot?.headlineDetail,
            )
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
      // Execution provides the complete request. Streaming previews and approval excerpts may differ.
      const providerToolInputJson =
        toolCardHeadlines !== undefined && execution.toolName !== "tool_call"
          ? providerToolInputJsonFromRequest(execution.request)
          : undefined;
      const argsExcerpt = providerToolInputJson || JSON.stringify(execution.request, null, 2);
      const fileToolDiffArgumentsJson = FILE_DIFF_TOOL_NAMES.has(execution.toolName)
        ? serializeFileToolDiffArgumentsJson(execution.request)
        : undefined;
      const toolBlock: ToolBlockSnapshot = this.attachLineDelta(
        applyToolCallSummaryCopy(
          {
            toolCallId: callId,
            toolName: execution.toolName,
            ...(existingSnapshot?.artifact ? { artifact: existingSnapshot.artifact } : {}),
            ...(existingSnapshot?.parentToolCallId
              ? { parentToolCallId: existingSnapshot.parentToolCallId }
              : {}),
            phase: execution.failed ? "failed" : "succeeded",
            headline: executionSummary.headline,
            detailLines: [],
            argsExcerpt,
            // Every live delta and saved timeline includes this excerpt. The runtime archives large outputs separately.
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
            ...(toolCardHeadlines ? { toolCardHeadlines } : {}),
            ...(fileToolDiffArgumentsJson ? { fileToolDiffArgumentsJson } : {}),
            ...paths,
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
          execution.hostUi?.mcpToolResultDetail,
        ),
        { request: execution.request },
      );
      const message = timeline.upsertToolMessage(callId, toolBlock);
      if (execution.toolName.startsWith("todo_") || execution.toolName === "execute") {
        this.options.onTodoStoreMutated?.();
      }
      this.logToolExecutionIntegration(source, execution, message.id, paths);
    }
  }

  private logToolExecutionIntegration(
    source: "event" | "turn-result",
    execution: RuntimeToolExecution<DesktopToolRequest>,
    messageId: number,
    paths: Pick<ToolBlockSnapshot, "imagePaths" | "videoPaths">,
  ): void {
    if (messageOrderDebugLevel() !== "verbose") {
      return;
    }

    const messages = this.options.messageTimeline().toMessages();
    const callId = execution.toolCallId || `tool:${execution.toolName}`;
    const images = paths.imagePaths?.length ?? 0;
    const videos = paths.videoPaths?.length ?? 0;
    console.warn(
      `[desktop-host][tool-flow] integrate source=${source} call=${callId} name=${execution.toolName} phase=${execution.failed ? "failed" : "succeeded"} msg=${messageId} images=${images} videos=${videos} tools=${summarizeToolRowsForDebug(messages, 8)} tail=${summarizeMessagesTailForOrderDebug(messages, 8)}`,
    );
  }

  private finalizeResponsesBuiltInToolPreviews(messages: ConversationMessageSnapshot[]): void {
    const timeline = this.options.messageTimeline();
    for (const message of messages) {
      const tool = message.tool;
      if (!tool || !tool.toolCardHeadlines) {
        continue;
      }
      if (!toolCallPhaseShowsShimmer(tool.phase)) {
        continue;
      }
      const toolCallId = tool.toolCallId?.trim();
      if (!toolCallId) {
        continue;
      }
      const summary = toolCardSummaryCopy(
        tool.toolCardHeadlines,
        tool.toolName,
        "succeeded",
        tool.headlineDetail,
      );
      const succeededTool: ToolBlockSnapshot = applyToolCallSummaryCopy(
        {
          ...tool,
          phase: "succeeded",
        },
        summary,
      );
      timeline.upsertToolMessage(toolCallId, succeededTool);
    }
  }

  private integrateApprovalResolution(
    event: Extract<RuntimeEvent<DesktopToolRequest>, { kind: "approval-resolved" }>,
  ): void {
    const denied = event.decisionKind === "deny" || event.decisionKind === "guidance";
    if (denied) {
      this.activeArtifactTools.delete(event.toolCallId);
      // Keep the pending tool row in place; the following tool-execution-finished event
      // updates it to failed. Removing here races with inline approval guidance and
      // re-inserts the tool card after the user's reply.
      return;
    }

    const runningSummary = this.approvalToolSummary("running", event);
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
    if (messageOrderDebugLevel() !== "off") {
      this.logMessageOrderPrefixSync(logLabel, timeline.toMessages());
    }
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

function diagnosticsCheckingSummary(request: unknown): ToolCallSummaryCopy {
  const detail = diagnosticsPathsHeadlineDetail(parseDiagnosticsPathsFromRequest(request));
  return {
    headline: i18n.t("tool.diagnosticsCheck", { context: "running" }),
    ...(detail ? { headlineDetail: detail } : {}),
  };
}

/**
 * Shared drain-and-apply helper for main sessions and subagent projections.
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
  input.applyEvents(queued);
  return {
    appliedCount: queued.length,
    deferredEvents: [],
  };
}
