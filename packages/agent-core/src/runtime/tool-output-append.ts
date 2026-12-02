import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import { resolveHookSessionContext } from "../hooks/integration.js";
import { appendNestedAgentsReminder, type NestedAgentsNotification } from "../nested-agents.js";
import { prepareToolOutputForAppend } from "../tool-output-truncation.js";

import { syncPreparedToolResultContentToHistory } from "./tool-execution.js";
import type { AgentRuntimeOptions } from "./types.js";
import type { LlmMessage } from "../ports.js";

export interface RuntimeToolResultDiscoveryContext<ToolRequest> {
  toolName: string;
  request: ToolRequest;
  failed: boolean;
  /** True when the tool already applied its own output budget/truncation and archive spill. */
  outputBudgetManaged?: boolean;
  /** Notifications already discovered from Code Mode inner tool calls for this `execute` call. */
  nestedAgentsNotifications?: readonly NestedAgentsNotification[];
}

export async function prepareRuntimeToolResultContentForAppend<Config, State, ToolRequest>(
  options: AgentRuntimeOptions<Config, State, ToolRequest>,
  toolCallId: string,
  content: string,
  discoveryContext?: RuntimeToolResultDiscoveryContext<ToolRequest>,
): Promise<string> {
  const sessionId = resolveHookSessionContext(options).sessionId;
  const prepared =
    discoveryContext?.outputBudgetManaged === true
      ? content
      : await prepareToolOutputForAppend({
          content,
          toolCallId,
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(options.persistToolOutputArchive !== undefined
            ? { persistArchive: options.persistToolOutputArchive }
            : {}),
        });

  if (!discoveryContext) {
    return prepared;
  }

  if (discoveryContext.nestedAgentsNotifications !== undefined) {
    return appendNestedAgentsReminder(prepared, discoveryContext.nestedAgentsNotifications);
  }

  if (!options.nestedAgentsTracker || discoveryContext.toolName === EXECUTE_TOOL_NAME) {
    return prepared;
  }

  const notifications = await options.nestedAgentsTracker.discoverForToolCall({
    toolName: discoveryContext.toolName,
    request: discoveryContext.request,
    rawOutput: content,
    failed: discoveryContext.failed,
  });
  return appendNestedAgentsReminder(prepared, notifications);
}

export async function prepareAndSyncRuntimeToolResultToHistory<Config, State, ToolRequest>(
  runtime: {
    options: AgentRuntimeOptions<Config, State, ToolRequest>;
    historyStore: LlmMessage[];
    takeCodeModeNestedAgentsNotifications?: (
      toolCallId: string,
    ) => readonly NestedAgentsNotification[] | undefined;
  },
  toolCallId: string,
  content: string,
  discoveryContext?: RuntimeToolResultDiscoveryContext<ToolRequest>,
): Promise<string> {
  const codeModeNotifications =
    discoveryContext?.toolName === EXECUTE_TOOL_NAME
      ? (discoveryContext.nestedAgentsNotifications ??
        runtime.takeCodeModeNestedAgentsNotifications?.(toolCallId) ??
        [])
      : discoveryContext?.nestedAgentsNotifications;
  const resolvedDiscoveryContext =
    discoveryContext && codeModeNotifications !== undefined
      ? { ...discoveryContext, nestedAgentsNotifications: codeModeNotifications }
      : discoveryContext;
  const prepared = await prepareRuntimeToolResultContentForAppend(
    runtime.options,
    toolCallId,
    content,
    resolvedDiscoveryContext,
  );
  syncPreparedToolResultContentToHistory(runtime, toolCallId, prepared);
  return prepared;
}
