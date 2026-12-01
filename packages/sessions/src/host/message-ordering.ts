import { formatTriggerLabel } from "@spiritagent/automations";

import i18n from "../lib/i18n-host.js";
import type {
  LlmMessageContent,
  RuntimePendingApproval,
  RuntimePendingQuestions,
} from "@spiritagent/agent-core";
import {
  finishTaskNoticeFromSummary,
  isGenericProviderWebSearchQuery,
  llmMessageTextContent,
  previewRequestFromStreamingArguments,
  RESPONSES_BUILT_IN_SPIRIT_UI_KEY,
  tryExtractPartialSubagentTask,
  tryExtractPartialWebSearchQuery,
} from "@spiritagent/agent-core";

import {
  hasAssistantNonTerminalToolInCurrentTurn,
  hasAssistantToolLaterInTurn,
  isStandaloneThinkingMessage,
} from "../lib/conversation-thinking-ui.js";
import { lsToolDisplayPath } from "@spiritagent/instructions/skill-paths";

import {
  isSkillMarkdownPath,
  parseReadFilePathFromRequest,
  lineRangeForReadFile,
} from "../lib/read-file-skill-display.js";
import { readFileToolHeadlineDetail, readFileVerbKey } from "../lib/read-file-tool-display.js";
import { grepToolHeadlineDetail } from "../lib/grep-tool-display.js";
import {
  formatLazyToolCallDetail,
  type McpToolDisplayTitles,
} from "../lib/lazy-tool-call-display.js";
import { phaseToVerbContext } from "../lib/tool-verb-context.js";
import { boundToolOutputExcerpt } from "./tool-output-excerpt.js";
import {
  diagnosticsPathsHeadlineDetail,
  parseDiagnosticsPathsFromRequest,
} from "../lib/diagnostics-path-display.js";
import { todoWriteSummaryDetail, type TodoDisplayItem } from "../lib/todo-tool-display.js";
import {
  builtInCreateAutomationToolCallSummaryParts,
  parseLazyToolGatewayFieldsFromJson,
} from "../lib/lazy-built-in-tool-display.js";
import {
  hasActiveSubagentToolInMessages,
  hasInFlightSubagentDelegationInMessages,
  hasSubagentToolInCurrentTurn,
  isLivePendingReasoningAux,
  isSubagentStatusSurfaceMessage,
  isSubagentStatusSurfaceText,
  parsePendingSubagentStatusText,
} from "../lib/subagent-display.js";
import type {
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  PendingAssistantAux,
  ToolBlockSnapshot,
} from "../types.js";
import type { DesktopToolRequest } from "./contracts.js";

export {
  hasActiveSubagentToolInMessages,
  hasInFlightSubagentDelegationInMessages,
  hasSubagentToolInCurrentTurn,
  isSubagentStatusSurfaceMessage,
  isSubagentStatusSurfaceText,
  parsePendingSubagentStatusText,
};

/** Env var `SPIRIT_DESKTOP_MESSAGE_ORDER_DEBUG`: unset means off; `1`/compact/on compact; `2`/verbose more detail with throttled pure previews; `0`/off explicitly off. */
export type MessageOrderDebugLevel = "off" | "compact" | "verbose";

export function messageOrderDebugLevel(): MessageOrderDebugLevel {
  const raw = process.env.SPIRIT_DESKTOP_MESSAGE_ORDER_DEBUG?.trim().toLowerCase() ?? "";
  if (raw === "") {
    return "off";
  }
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on" || raw === "compact") {
    return "compact";
  }
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") {
    return "off";
  }
  if (raw === "2" || raw === "verbose" || raw === "debug" || raw === "all") {
    return "verbose";
  }
  return "off";
}

export function summarizeMessagesTailForOrderDebug(
  messages: ConversationMessageSnapshot[],
  max: number,
): string {
  if (messages.length === 0) {
    return "∅";
  }
  const slice = messages.slice(Math.max(0, messages.length - max));
  return slice.map(formatMessageOrderToken).join("«");
}

export function summarizeToolRowsForDebug(
  messages: ReadonlyArray<ConversationMessageSnapshot>,
  max = 8,
): string {
  const tools = messages.filter((message) => message.role === "assistant" && Boolean(message.tool));
  if (tools.length === 0) {
    return "∅";
  }
  return tools
    .slice(Math.max(0, tools.length - max))
    .map(formatToolRowForDebug)
    .join(",");
}

function formatMessageOrderToken(m: ConversationMessageSnapshot): string {
  if (m.role === "user") {
    return "U";
  }
  const toolName = m.tool?.toolName;
  if (toolName) {
    const phase = m.tool?.phase ?? "?";
    const p =
      phase === "running"
        ? "~"
        : phase === "succeeded"
          ? "="
          : phase === "failed"
            ? "!"
            : phase === "pending-approval"
              ? "?"
              : ".";
    return `${p}${truncateOneLineForDebug(toolName, 20)}`;
  }
  if (m.aux?.thinking && !m.content.trim()) {
    return `H#${m.id}`;
  }
  if (m.aux?.compaction && !m.content.trim()) {
    return `C#${m.id}`;
  }
  const c = m.content.trim();
  if (!c) {
    return "Aε";
  }
  const hasThinking = Boolean(m.aux?.thinking?.trim());
  const hasCompaction = Boolean(m.aux?.compaction?.trim());
  const prefix = hasThinking ? (hasCompaction ? "aTC" : "aT") : hasCompaction ? "aC" : "a";
  return `${prefix}#${m.id}:${truncateOneLineForDebug(c, 18)}`;
}

function formatToolRowForDebug(message: ConversationMessageSnapshot): string {
  const tool = message.tool;
  if (!tool) {
    return `${message.id}:∅`;
  }
  const toolCallId = tool.toolCallId?.trim() || `tool:${tool.toolName}`;
  const phase =
    tool.phase === "running"
      ? "~"
      : tool.phase === "succeeded"
        ? "="
        : tool.phase === "failed"
          ? "!"
          : tool.phase === "pending-approval"
            ? "?"
            : ".";
  return `${message.id}:${phase}${truncateOneLineForDebug(tool.toolName, 18)}:${truncateOneLineForDebug(toolCallId, 20)}`;
}

export function truncateOneLineForDebug(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) {
    return t;
  }
  return `${t.slice(0, max)}…`;
}

export function reasonForShellTool(toolName: string, request: unknown): string | undefined {
  if (toolName !== "shell" || !request || typeof request !== "object") {
    return undefined;
  }

  const reason = (request as { reason?: unknown }).reason;
  if (typeof reason !== "string") {
    return undefined;
  }

  const trimmed = reason.trim();
  return trimmed || undefined;
}

export interface ToolCallSummaryCopy {
  headline: string;
  headlineDetail?: string;
}

export type ToolCallSummaryOptions = {
  workspaceRoot?: string;
  /** Host tool JSON output; used when request alone lacks display fields. */
  executionOutput?: unknown;
  /** Session todos before todo_write ran; used for incremental UI detail. */
  todosBeforeWrite?: ReadonlyArray<TodoDisplayItem>;
  /** Incomplete tool-call arguments JSON while streaming preview is in flight. */
  streamingArgumentsJson?: string;
  /** Advertised MCP display names for lazy tool_call / tool_describe details. */
  mcpToolDisplayTitles?: (server: string, tool: string) => McpToolDisplayTitles | undefined;
};

export { todoWriteSummaryDetail, type TodoDisplayItem } from "../lib/todo-tool-display.js";

const SUMMARY_DETAIL_MAX = 80;
const SUBAGENT_TASK_PREVIEW_MAX = 48;

/** Parsed host request uses `plan_name`; streaming preview JSON uses tool arg `name`. */
function planSlugFromCreatePlanRequest(record: Record<string, unknown>): string {
  const planName = typeof record.plan_name === "string" ? record.plan_name.trim() : "";
  if (planName) {
    return planName;
  }
  const streamedName = typeof record.name === "string" ? record.name.trim() : "";
  return streamedName === "create_plan" ? "" : streamedName;
}

export function toolCallSummaryCopyForRequest(
  toolName: string,
  request: unknown,
  phase?: ToolBlockSnapshot["phase"],
  options?: ToolCallSummaryOptions,
): ToolCallSummaryCopy | undefined {
  if (!request || typeof request !== "object") {
    return undefined;
  }

  const record = request as Record<string, unknown>;
  const ctx = phase ? phaseToVerbContext(phase) : undefined;
  const tOpts = ctx ? { context: ctx } : {};

  switch (toolName) {
    case "shell": {
      const reason = reasonForShellTool(toolName, request);
      const command = typeof record.command === "string" ? record.command.trim() : "";
      if (!reason && !command) {
        return undefined;
      }
      return {
        headline: reason ?? i18n.t("tool.runCommand", tOpts),
        ...(command ? { headlineDetail: truncateSummaryDetail(command) } : {}),
      };
    }
    case "execute": {
      const code = typeof record.code === "string" ? record.code : "";
      const singleLineCode = code
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" ");
      return {
        headline: i18n.t("tool.execute", tOpts),
        ...(singleLineCode ? { headlineDetail: truncateSummaryDetail(singleLineCode) } : {}),
      };
    }
    case "create_file":
    case "edit_file":
    case "delete_file": {
      const rawPath = typeof record.path === "string" ? record.path : "";
      const basename = displayBasename(rawPath);
      const verb =
        toolName === "create_file"
          ? i18n.t("tool.create", tOpts)
          : toolName === "edit_file"
            ? i18n.t("tool.edit", tOpts)
            : i18n.t("tool.delete", tOpts);
      return {
        headline: verb,
        headlineDetail: truncateSummaryDetail(basename),
      };
    }
    case "create_plan": {
      const planSlug = planSlugFromCreatePlanRequest(record);
      const label = planSlug
        ? `plans/${planSlug.endsWith(".md") ? planSlug : `${planSlug}.md`}`
        : "plans/";
      return {
        headline: i18n.t("tool.create", tOpts),
        headlineDetail: truncateSummaryDetail(displayBasename(label)),
      };
    }
    case "create_automation": {
      const title = typeof record.title === "string" ? record.title.trim() : "";
      return {
        headline: i18n.t("tool.create", tOpts),
        headlineDetail: truncateSummaryDetail(title || "automation"),
      };
    }
    case "apply_patch": {
      const operation =
        record.operation && typeof record.operation === "object"
          ? (record.operation as Record<string, unknown>)
          : undefined;
      const rawPath = typeof operation?.path === "string" ? operation.path : "";
      const basename = displayBasename(rawPath);
      const opType = typeof operation?.type === "string" ? operation.type : "";
      const verb =
        opType === "create_file"
          ? i18n.t("tool.create", tOpts)
          : opType === "update_file"
            ? i18n.t("tool.edit", tOpts)
            : opType === "delete_file"
              ? i18n.t("tool.delete", tOpts)
              : i18n.t("tool.applyPatch", tOpts);
      return {
        headline: verb,
        headlineDetail: truncateSummaryDetail(basename),
      };
    }
    case "grep": {
      const headlineDetail = grepToolHeadlineDetail(
        {
          pattern: typeof record.pattern === "string" ? record.pattern : undefined,
          glob: typeof record.glob === "string" ? record.glob : undefined,
        },
        (key, opts) => i18n.t(key, { ...tOpts, ...opts }),
      );
      return {
        headline: i18n.t("tool.search", tOpts),
        ...(headlineDetail ? { headlineDetail: truncateSummaryDetail(headlineDetail) } : {}),
      };
    }
    case "glob": {
      const pattern = typeof record.pattern === "string" ? record.pattern.trim() : "";
      return {
        headline: i18n.t("tool.match", tOpts),
        ...(pattern ? { headlineDetail: truncateSummaryDetail(pattern) } : {}),
      };
    }
    case "web_fetch": {
      const url = typeof record.url === "string" ? record.url.trim() : "";
      return {
        headline: i18n.t("tool.fetch", tOpts),
        ...(url ? { headlineDetail: truncateSummaryDetail(url) } : {}),
      };
    }
    case "tool_describe":
    case "tool_call": {
      if (toolName === "tool_call") {
        const builtInCopy = lazyBuiltInCreateAutomationSummaryCopy(record, tOpts, options);
        if (builtInCopy) {
          return builtInCopy;
        }
      }
      const provider = typeof record.provider === "string" ? record.provider.trim() : "";
      const server = typeof record.server === "string" ? record.server.trim() : "";
      const tool = typeof record.tool === "string" ? record.tool.trim() : "";
      const titles =
        provider === "mcp" && server && tool
          ? options?.mcpToolDisplayTitles?.(server, tool)
          : undefined;
      const detail = formatLazyToolCallDetail(provider, server, tool, titles);
      return {
        headline:
          toolName === "tool_call"
            ? i18n.t("tool.lazyCall", tOpts)
            : i18n.t("tool.lazyToolDescribe", tOpts),
        ...(detail ? { headlineDetail: truncateSummaryDetail(detail) } : {}),
      };
    }
    case "fetch_mcp_resource": {
      const server = typeof record.server === "string" ? record.server.trim() : "";
      const uri = typeof record.uri === "string" ? record.uri.trim() : "";
      const detail = [server, uri].filter((part) => part.length > 0).join(" / ");
      return {
        headline: i18n.t("tool.fetchMcpResource", tOpts),
        ...(detail ? { headlineDetail: truncateSummaryDetail(detail) } : {}),
      };
    }
    case "web_search": {
      const query = webSearchQueryFromArguments(record);
      return {
        headline: i18n.t("tool.webSearch", tOpts),
        ...(query && !isGenericProviderWebSearchQuery(query)
          ? { headlineDetail: truncateSummaryDetail(query) }
          : {}),
      };
    }
    case "code_interpreter": {
      const code = typeof record.code === "string" ? record.code.trim() : "";
      const firstLine =
        code
          .split(/\r?\n/u)
          .find((line) => line.trim().length > 0)
          ?.trim() ?? "";
      return {
        headline: i18n.t("tool.codeInterpreter", tOpts),
        ...(firstLine ? { headlineDetail: truncateSummaryDetail(firstLine) } : {}),
      };
    }
    case "ls": {
      const rawPath = typeof record.path === "string" ? record.path.trim() : "";
      return {
        headline: i18n.t("tool.ls", tOpts),
        ...(rawPath
          ? {
              headlineDetail: truncateSummaryDetail(
                displayPathForLs(rawPath, options?.workspaceRoot),
              ),
            }
          : {}),
      };
    }
    case "get_diagnostics": {
      const paths = parseDiagnosticsPathsFromRequest(record);
      const detail = diagnosticsPathsHeadlineDetail(paths);
      return {
        headline: i18n.t("tool.diagnosticsCheck", tOpts),
        ...(detail ? { headlineDetail: detail } : {}),
      };
    }
    case "ask_questions": {
      const questions = Array.isArray(record.questions) ? record.questions : [];
      return {
        headline: i18n.t("tool.askQuestions", tOpts),
        headlineDetail:
          questions.length > 0
            ? i18n.t("tool.nQuestions", { count: questions.length })
            : i18n.t("tool.question"),
      };
    }
    case "subagent": {
      let task =
        typeof record.prompt === "string"
          ? record.prompt.trim()
          : typeof record.task === "string"
            ? record.task.trim()
            : "";
      if (!task && options?.streamingArgumentsJson?.trim()) {
        task = tryExtractPartialSubagentTask(options.streamingArgumentsJson)?.trim() ?? "";
      }
      const previewSource = task;
      return {
        headline: i18n.t("tool.subagent", tOpts),
        headlineDetail: previewSource
          ? truncateSummaryDetail(previewSource, SUBAGENT_TASK_PREVIEW_MAX)
          : i18n.t("tool.unspecifiedTask"),
      };
    }
    case "dream_list":
      return { headline: i18n.t("tool.dreamList", tOpts) };
    case "dream_read":
      return dreamIdSummaryCopy(i18n.t("tool.dreamRead", tOpts), record);
    case "dream_update":
      return dreamIdSummaryCopy(i18n.t("tool.dreamUpdate", tOpts), record);
    case "dream_delete":
      return dreamIdSummaryCopy(i18n.t("tool.dreamDelete", tOpts), record);
    case "dream_record": {
      const title = typeof record.title === "string" ? record.title.trim() : "";
      const summary = typeof record.summary === "string" ? record.summary.trim() : "";
      const detail = title || summary;
      return {
        headline: i18n.t("tool.dreamRecord", tOpts),
        ...(detail ? { headlineDetail: truncateSummaryDetail(detail) } : {}),
      };
    }
    case "todo_write": {
      const headlineDetail = todoWriteSummaryDetail({
        before: options?.todosBeforeWrite ?? [],
        afterPayload: options?.executionOutput ?? record,
        t: (key, countOpts) => i18n.t(key, { ...tOpts, ...countOpts }),
        separator: i18n.t("tool.todoWriteDeltaSeparator"),
      });
      return {
        headline: i18n.t("tool.todoWrite", tOpts),
        ...(headlineDetail ? { headlineDetail: truncateSummaryDetail(headlineDetail) } : {}),
      };
    }
    case "todo_list":
      return { headline: i18n.t("tool.todoList", tOpts) };
    case "extension_tool": {
      const extensionToolName = typeof record.tool_name === "string" ? record.tool_name.trim() : "";
      if (!extensionToolName) {
        return undefined;
      }
      return { headline: extensionToolName };
    }
    default:
      return undefined;
  }
}

function dreamIdSummaryCopy(
  headline: string,
  record: Record<string, unknown>,
): ToolCallSummaryCopy {
  const id = typeof record.id === "string" ? record.id.trim() : "";
  return {
    headline,
    ...(id ? { headlineDetail: truncateSummaryDetail(id) } : {}),
  };
}

function lazyBuiltInCreateAutomationSummaryCopy(
  record: Record<string, unknown>,
  tOpts: Record<string, unknown>,
  options?: ToolCallSummaryOptions,
): ToolCallSummaryCopy | undefined {
  const gatewayJson = options?.streamingArgumentsJson?.trim() ?? "";
  const partialFields = gatewayJson ? parseLazyToolGatewayFieldsFromJson(gatewayJson) : {};
  const provider =
    (typeof record.provider === "string" ? record.provider.trim() : "") ||
    partialFields.provider ||
    "";
  const server =
    (typeof record.server === "string" ? record.server.trim() : "") || partialFields.server || "";
  const tool =
    (typeof record.tool === "string" ? record.tool.trim() : "") || partialFields.tool || "";
  if (provider !== "built-in" || server !== "desktop" || tool !== "create_automation") {
    return undefined;
  }

  const headline = i18n.t("tool.create", tOpts);
  const parts = builtInCreateAutomationToolCallSummaryParts({
    gatewayJson: gatewayJson || undefined,
    requestRecord: record,
    headline,
    formatTriggerLabel: (trigger) => formatTriggerLabel(trigger),
  });
  if (!parts) {
    return { headline };
  }
  return {
    headline: parts.headline,
    ...(parts.detail ? { headlineDetail: truncateSummaryDetail(parts.detail) } : {}),
  };
}

function resolveToolSummaryRequest(toolName: string, request: unknown): unknown {
  if (!request || typeof request !== "object") {
    return request;
  }
  const record = request as Record<string, unknown>;
  if (record.kind === "fetchMcpResource") {
    return {
      server: typeof record.server === "string" ? record.server : "",
      uri: typeof record.uri === "string" ? record.uri : "",
    };
  }
  if (record.kind !== "lazyToolGateway" || typeof record.argumentsJson !== "string") {
    return request;
  }
  const gatewayName = typeof record.name === "string" ? record.name : toolName;
  return previewRequestFromStreamingArguments(gatewayName, record.argumentsJson);
}

export function toolCallSummaryForPhase(
  phase: ToolBlockSnapshot["phase"],
  toolName: string,
  request: unknown,
  options?: ToolCallSummaryOptions,
): ToolCallSummaryCopy {
  if (toolName === "read_file") {
    return readFileSummaryCopy(request, phase, options);
  }

  const summaryRequest = resolveToolSummaryRequest(toolName, request);
  const custom = toolCallSummaryCopyForRequest(toolName, summaryRequest, phase, options);
  if (custom) {
    return custom;
  }

  return { headline: defaultToolHeadline(phase, toolName) };
}

export function headlineForToolPhase(
  phase: ToolBlockSnapshot["phase"],
  toolName: string,
  request: unknown,
  options?: ToolCallSummaryOptions,
): string {
  return toolCallSummaryForPhase(phase, toolName, request, options).headline;
}

export function applyToolCallSummaryCopy(
  tool: ToolBlockSnapshot,
  summary: ToolCallSummaryCopy,
): ToolBlockSnapshot {
  const headlineDetail = summary.headlineDetail?.trim();
  const { headlineDetail: _previousDetail, ...rest } = tool;
  return {
    ...rest,
    headline: summary.headline,
    ...(headlineDetail ? { headlineDetail } : {}),
  };
}

/** Scans backward from the end of history for the **last** non-empty `assistant` body (the OpenAI path often has no `role: tool` in `historyStore`, so this is the fallback while awaiting approval). */
export function lastAssistantPlainTextInHistory(
  hist: ReadonlyArray<{ role: string; content: string | LlmMessageContent }>,
): string | undefined {
  for (let i = hist.length - 1; i >= 0; i -= 1) {
    const m = hist[i];
    const text = m ? historyMessageText(m.content).trim() : "";
    if (m?.role === "assistant" && text) {
      return text;
    }
  }
  return undefined;
}

/**
 * From the "last user message" up to the first `tool`, take the **first** non-empty assistant body.
 * On the OpenAI path, tool results are usually not in `history()`'s LlmMessages; using the "last" assistant
 * would wrongly pick the post-tool final text, overwriting/mismatching the prefix already shown during streaming (e.g. "OK, let me check…").
 */
export function assistantPrefixBeforeFirstToolInCurrentTurn(
  hist: ReadonlyArray<{ role: string; content: string | LlmMessageContent }>,
): string | undefined {
  let lastUserIdx = -1;
  for (let i = hist.length - 1; i >= 0; i -= 1) {
    if (hist[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  let firstToolIdx = -1;
  for (let i = lastUserIdx + 1; i < hist.length; i += 1) {
    if (hist[i]?.role === "tool") {
      firstToolIdx = i;
      break;
    }
  }

  const end = firstToolIdx >= 0 ? firstToolIdx : hist.length;
  for (let i = lastUserIdx + 1; i < end; i += 1) {
    const m = hist[i];
    if (!m) {
      continue;
    }
    const text = historyMessageText(m.content).trim();
    if (m.role === "assistant" && text) {
      return text;
    }
  }

  return undefined;
}

export function latestUnsyncedAssistantTextInCurrentTurn(
  hist: ReadonlyArray<{ role: string; content: string | LlmMessageContent }>,
  messages: ReadonlyArray<ConversationMessageSnapshot>,
): string | undefined {
  const historyTexts = assistantPlainTextsInCurrentTurnHistory(hist);
  if (historyTexts.length === 0) {
    return undefined;
  }

  const existing = new Set(assistantPlainTextsInCurrentTurnMessages(messages));
  for (let i = historyTexts.length - 1; i >= 0; i -= 1) {
    const text = historyTexts[i]!;
    if (!existing.has(text)) {
      return text;
    }
  }

  return undefined;
}

/** Whether the current turn already shows this pre-tool prefix as plain assistant text. */
export function assistantTurnHasPlainPrefixMessage(
  messages: ReadonlyArray<ConversationMessageSnapshot>,
  prefix: string,
): boolean {
  const normalizedPrefix = prefix.trim();
  if (!normalizedPrefix) {
    return false;
  }
  return messages.some(
    (message) =>
      message.role === "assistant" && !message.tool && message.content.trim() === normalizedPrefix,
  );
}

function assistantPlainTextsInCurrentTurnHistory(
  hist: ReadonlyArray<{ role: string; content: string | LlmMessageContent }>,
): string[] {
  let lastUserIdx = -1;
  for (let i = hist.length - 1; i >= 0; i -= 1) {
    if (hist[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  const texts: string[] = [];
  for (let i = lastUserIdx + 1; i < hist.length; i += 1) {
    const item = hist[i];
    if (!item || item.role !== "assistant") {
      continue;
    }
    const text = historyMessageText(item.content).trim();
    if (text) {
      texts.push(text);
    }
  }
  return texts;
}

function historyMessageText(content: string | LlmMessageContent): string {
  return typeof content === "string" ? content : llmMessageTextContent(content);
}

function assistantPlainTextsInCurrentTurnMessages(
  messages: ReadonlyArray<ConversationMessageSnapshot>,
): string[] {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  const texts: string[] = [];
  for (let i = lastUserIdx + 1; i < messages.length; i += 1) {
    const item = messages[i];
    if (!item || item.role !== "assistant" || item.tool) {
      continue;
    }
    const text = item.content.trim();
    if (text) {
      texts.push(text);
    }
  }
  return texts;
}

export function stripPendingThinkingMatchingFinalized(
  aux: MessageAuxSnapshot | undefined,
  finalizedText: string,
): MessageAuxSnapshot | undefined {
  if (!aux?.thinking) {
    return aux;
  }
  if (aux.thinking.trim() !== finalizedText.trim()) {
    return aux;
  }
  const { thinking: _t, ...rest } = aux;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

export function stripThinkingFromAux(
  aux: MessageAuxSnapshot | undefined,
): MessageAuxSnapshot | undefined {
  if (!aux?.thinking) {
    return normalizeMessageAuxSnapshot(aux);
  }
  const { thinking: _thinking, ...rest } = aux;
  return normalizeMessageAuxSnapshot(rest);
}

/** Drop reasoning aux that duplicates visible body text or leaked subagent status. */
export function stripRedundantThinkingFromMessageAux(
  content: string,
  aux: MessageAuxSnapshot | undefined,
): MessageAuxSnapshot | undefined {
  const normalizedContent = content.trim();
  const normalizedAux = normalizeMessageAuxSnapshot(aux);
  if (!normalizedContent || !normalizedAux?.thinking?.trim()) {
    return normalizedAux;
  }

  const thinking = normalizedAux.thinking.trim();
  if (
    thinking === normalizedContent ||
    normalizedContent.startsWith(thinking) ||
    isSubagentStatusSurfaceText(thinking)
  ) {
    return stripThinkingFromAux(normalizedAux);
  }

  return normalizedAux;
}

export { isStandaloneThinkingMessage };

export function rewindStandalonePendingAuxInsertIndexForThinking(
  messages: ReadonlyArray<ConversationMessageSnapshot>,
  anchorIndex: number,
): number {
  let index = anchorIndex;
  while (index > 0 && isStandaloneThinkingMessage(messages[index - 1])) {
    index -= 1;
  }
  return index;
}

export function isStandaloneSubagentStatusAux(
  pendingAux: PendingAssistantAux | undefined,
): boolean {
  return Boolean(pendingAux && parsePendingSubagentStatusText(pendingAux.statusText));
}

export function shouldHidePendingAssistantThinkingForLiveStandaloneSubagentStatus(
  message: ConversationMessageSnapshot,
  livePendingAux: PendingAssistantAux | undefined,
): boolean {
  return Boolean(
    isStandaloneSubagentStatusAux(livePendingAux) &&
    message.role === "assistant" &&
    message.pending &&
    !message.tool &&
    !message.content.trim(),
  );
}

export function shouldReanchorPersistedStandaloneSubagentStatusOnBeginAssistantResponse(
  lastMessage: ConversationMessageSnapshot | undefined,
  persistedStandalonePendingAux: PendingAssistantAux | undefined,
): boolean {
  return Boolean(
    lastMessage?.role === "assistant" &&
    isStandaloneSubagentStatusAux(persistedStandalonePendingAux),
  );
}

export function messageIndexIsInCurrentTurn(
  messages: ReadonlyArray<ConversationMessageSnapshot>,
  index: number,
): boolean {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  return index > lastUserIdx;
}

export function hasStandaloneThinkingMessageInCurrentTurn(
  messages: ReadonlyArray<ConversationMessageSnapshot>,
): boolean {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }

  for (let i = lastUserIdx + 1; i < messages.length; i += 1) {
    const message = messages[i];
    if (
      message?.role === "assistant" &&
      !message.tool &&
      !message.content.trim() &&
      Boolean(message.aux?.thinking?.trim())
    ) {
      return true;
    }
  }

  return false;
}

export function describeAuxForDebug(aux: MessageAuxSnapshot): string {
  const parts: string[] = [];
  if (aux.thinking?.trim()) {
    parts.push(`T≈${truncateOneLineForDebug(aux.thinking, 28)}`);
  }
  if (aux.compaction?.trim()) {
    parts.push(`C≈${truncateOneLineForDebug(aux.compaction, 28)}`);
  }
  return parts.join("+") || "none";
}

export function describeOptionalAuxForDebug(aux: MessageAuxSnapshot | undefined): string {
  return aux ? describeAuxForDebug(aux) : "none";
}

export function normalizeToolBlockSnapshot(
  tool: ToolBlockSnapshot | undefined,
): ToolBlockSnapshot | undefined {
  if (!tool) {
    return undefined;
  }

  const toolName = tool.toolName.trim() || "unknown-tool";
  const headline = tool.headline.trim() || defaultToolHeadline(tool.phase, toolName);
  const headlineDetail = tool.headlineDetail?.trim() ? tool.headlineDetail.trim() : undefined;
  const detailLines = tool.detailLines.filter((line) => line.trim().length > 0);
  const argsExcerpt = tool.argsExcerpt?.trim() ? tool.argsExcerpt : undefined;
  const outputExcerpt = tool.outputExcerpt?.trim()
    ? boundToolOutputExcerpt(tool.outputExcerpt)
    : undefined;
  const providerToolLabel = tool.providerToolLabel?.trim() || undefined;
  const imagePaths = tool.imagePaths?.map((entry) => entry.trim()).filter(Boolean);
  const videoPaths = tool.videoPaths?.map((entry) => entry.trim()).filter(Boolean);
  const lspWriteDiagnostics = normalizeLspWriteDiagnosticsSnapshot(tool.lspWriteDiagnostics);
  const todoWriteBeforeTodos = normalizeTodoWriteBeforeTodosSnapshot(tool.todoWriteBeforeTodos);
  const mcpApp = normalizeMcpAppSnapshot(tool.mcpApp);
  const { mcpApp: _discardMcpApp, ...restTool } = tool;

  return {
    ...restTool,
    toolName,
    headline,
    detailLines,
    ...(headlineDetail ? { headlineDetail } : {}),
    ...(argsExcerpt ? { argsExcerpt } : {}),
    ...(outputExcerpt ? { outputExcerpt } : {}),
    ...(providerToolLabel ? { providerToolLabel } : {}),
    ...(imagePaths && imagePaths.length > 0 ? { imagePaths } : {}),
    ...(videoPaths && videoPaths.length > 0 ? { videoPaths } : {}),
    ...(lspWriteDiagnostics ? { lspWriteDiagnostics } : {}),
    ...(todoWriteBeforeTodos ? { todoWriteBeforeTodos } : {}),
    ...(mcpApp ? { mcpApp } : {}),
  };
}

const MAX_PERSISTED_MCP_APP_RESULT_BYTES = 2 * 1024 * 1024;

function normalizeMcpAppSnapshot(
  value: ToolBlockSnapshot["mcpApp"],
): ToolBlockSnapshot["mcpApp"] | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const server = typeof value.server === "string" ? value.server.trim() : "";
  const displayName =
    typeof value.displayName === "string" && value.displayName.trim()
      ? value.displayName.trim()
      : server;
  const toolName = typeof value.toolName === "string" ? value.toolName.trim() : "";
  const resourceUri = typeof value.resourceUri === "string" ? value.resourceUri.trim() : "";
  if (!server || !toolName || !resourceUri || !resourceUri.startsWith("ui://")) {
    return undefined;
  }
  const argumentsJson =
    typeof value.argumentsJson === "string" && value.argumentsJson.trim()
      ? value.argumentsJson
      : undefined;
  const extensionId =
    typeof value.extensionId === "string" && value.extensionId.trim()
      ? value.extensionId.trim()
      : undefined;
  const serverTitle =
    typeof value.serverTitle === "string" && value.serverTitle.trim()
      ? value.serverTitle.trim()
      : undefined;
  const toolTitle =
    typeof value.toolTitle === "string" && value.toolTitle.trim()
      ? value.toolTitle.trim()
      : undefined;

  let toolResult: NonNullable<ToolBlockSnapshot["mcpApp"]>["toolResult"] = undefined;
  if (value.toolResult !== undefined) {
    try {
      const serialized = JSON.stringify(value.toolResult);
      if (
        serialized &&
        Buffer.byteLength(serialized, "utf8") <= MAX_PERSISTED_MCP_APP_RESULT_BYTES
      ) {
        toolResult = value.toolResult;
      }
    } catch {
      toolResult = undefined;
    }
  }

  return {
    server,
    displayName,
    ...(serverTitle !== undefined ? { serverTitle } : {}),
    toolName,
    ...(toolTitle !== undefined ? { toolTitle } : {}),
    resourceUri,
    ...(argumentsJson !== undefined ? { argumentsJson } : {}),
    ...(toolResult !== undefined ? { toolResult } : {}),
    ...(extensionId !== undefined ? { extensionId } : {}),
  };
}

function normalizeTodoWriteBeforeTodosSnapshot(
  value: ToolBlockSnapshot["todoWriteBeforeTodos"],
): ToolBlockSnapshot["todoWriteBeforeTodos"] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const items = value
    .map((entry) => {
      if (!entry || typeof entry !== "object") {
        return undefined;
      }
      const title = typeof entry.title === "string" ? entry.title.trim() : "";
      if (!title) {
        return undefined;
      }
      return {
        title,
        status:
          entry.status === "completed"
            ? ("completed" as const)
            : entry.status === "in_progress"
              ? ("in_progress" as const)
              : ("pending" as const),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
  return items.length > 0 ? items : undefined;
}

function normalizeLspWriteDiagnosticsSnapshot(
  value: ToolBlockSnapshot["lspWriteDiagnostics"],
): ToolBlockSnapshot["lspWriteDiagnostics"] | undefined {
  if (!value || typeof value.relativePath !== "string" || !Array.isArray(value.items)) {
    return undefined;
  }
  const relativePath = value.relativePath.trim();
  if (!relativePath) {
    return undefined;
  }
  const items = value.items
    .filter(
      (item) =>
        item &&
        typeof item === "object" &&
        (item.severity === "error" || item.severity === "warning") &&
        typeof item.line === "number" &&
        typeof item.column === "number" &&
        typeof item.message === "string" &&
        item.message.trim().length > 0,
    )
    .map((item) => ({
      severity: item.severity,
      line: item.line,
      column: item.column,
      message: item.message.trim(),
      ...(item.code !== undefined ? { code: item.code } : {}),
      ...(item.source?.trim() ? { source: item.source.trim() } : {}),
    }));
  if (items.length === 0) {
    return undefined;
  }
  return { relativePath, items };
}

export function normalizeMessageAuxSnapshot(
  aux: MessageAuxSnapshot | undefined,
): MessageAuxSnapshot | undefined {
  if (!aux) {
    return undefined;
  }

  const thinking = aux.thinking?.trim() ? aux.thinking : undefined;
  const compaction = aux.compaction?.trim() ? aux.compaction : undefined;
  const finishTaskNotice = aux.finishTaskNotice?.trim() ? aux.finishTaskNotice : undefined;
  const turnError = aux.turnError === true ? true : undefined;
  const rawDetail = aux.turnErrorDetail;
  const turnErrorDetail =
    rawDetail && typeof rawDetail === "object"
      ? (() => {
          const code = typeof rawDetail.code === "string" ? rawDetail.code.trim() : "";
          const status =
            typeof rawDetail.status === "number" &&
            Number.isInteger(rawDetail.status) &&
            rawDetail.status >= 100 &&
            rawDetail.status <= 599
              ? rawDetail.status
              : undefined;
          const param = typeof rawDetail.param === "string" ? rawDetail.param.trim() : "";
          const requestId =
            typeof rawDetail.requestId === "string" ? rawDetail.requestId.trim() : "";
          const providerId =
            typeof rawDetail.providerId === "string" ? rawDetail.providerId.trim() : "";
          if (!code && status === undefined && !param && !requestId && !providerId) {
            return undefined;
          }
          return {
            ...(code ? { code } : {}),
            ...(status !== undefined ? { status } : {}),
            ...(param ? { param } : {}),
            ...(requestId ? { requestId } : {}),
            ...(providerId ? { providerId } : {}),
          };
        })()
      : undefined;
  const turnErrorRetry =
    aux.turnErrorRetry &&
    Number.isInteger(aux.turnErrorRetry.attempt) &&
    aux.turnErrorRetry.attempt > 0 &&
    Number.isInteger(aux.turnErrorRetry.maxAttempts) &&
    aux.turnErrorRetry.maxAttempts > 0
      ? {
          attempt: aux.turnErrorRetry.attempt,
          maxAttempts: aux.turnErrorRetry.maxAttempts,
        }
      : undefined;
  if (
    !thinking &&
    !compaction &&
    !finishTaskNotice &&
    !turnError &&
    !turnErrorDetail &&
    !turnErrorRetry
  ) {
    return undefined;
  }

  return {
    ...(thinking ? { thinking } : {}),
    ...(compaction ? { compaction } : {}),
    ...(finishTaskNotice ? { finishTaskNotice } : {}),
    ...(turnError ? { turnError: true } : {}),
    ...(turnErrorDetail ? { turnErrorDetail } : {}),
    ...(turnErrorRetry ? { turnErrorRetry } : {}),
  };
}

const FINISH_TASK_DEFAULT_OUTPUT = "Task marked complete.";

export {
  finishTaskArgumentsJsonComplete,
  finishTaskNoticeFromSummary,
  finishTaskNoticePreviewFromArguments,
  finishTaskSummaryFromStreamingArguments,
} from "@spiritagent/agent-core";

export function finishTaskSummaryFromExecution(input: {
  request: unknown;
  output?: string;
}): string {
  if (input.request && typeof input.request === "object") {
    const request = input.request as { name?: unknown; summary?: unknown };
    if (request.name === "finish_task" && typeof request.summary === "string") {
      const summary = request.summary.trim();
      if (summary) {
        return summary;
      }
    }
  }

  const output = (input.output ?? "").trim();
  if (output && output !== FINISH_TASK_DEFAULT_OUTPUT) {
    return output;
  }

  return "";
}

export function finishTaskNoticeFromExecution(input: {
  request: unknown;
  output?: string;
}): string {
  return finishTaskNoticeFromSummary(finishTaskSummaryFromExecution(input));
}

export function assistantContentDuplicatesFinishTaskSummary(
  content: string,
  summary: string,
  rawCompletionText: string,
): boolean {
  const normalizedContent = content.trim();
  if (!normalizedContent) {
    return false;
  }
  const normalizedSummary = summary.trim();
  const normalizedRaw = rawCompletionText.trim();
  return (
    (normalizedSummary.length > 0 && normalizedContent === normalizedSummary) ||
    (normalizedRaw.length > 0 && normalizedContent === normalizedRaw)
  );
}

export function isFinishTaskToolName(toolName: string): boolean {
  return toolName === "finish_task";
}

export function shouldDropEmptyAssistantMessage(
  message: ConversationMessageSnapshot,
  tool: ToolBlockSnapshot | undefined,
  aux: MessageAuxSnapshot | undefined,
): boolean {
  return (
    message.role === "assistant" && !message.pending && !message.content.trim() && !tool && !aux
  );
}

export function shouldHideEmptyPendingAssistantSnapshot(
  message: ConversationMessageSnapshot,
  livePendingAux?: PendingAssistantAux,
  messages?: readonly ConversationMessageSnapshot[],
  messageIndex?: number,
): boolean {
  const isEmptyPending =
    message.role === "assistant" &&
    message.pending &&
    !message.content.trim() &&
    !message.tool &&
    !normalizeMessageAuxSnapshot(message.aux);

  if (!isEmptyPending) {
    return false;
  }

  // Keep the pending row visible while runtime reports thinking/compacting so the
  // conversation UI can show the Thinking label before detailText is synced.
  if (isLivePendingReasoningAux(livePendingAux)) {
    // Hide the blank line only when a later tool exists and the Thinking placeholder UI would be suppressed, avoiding a pb-3 ghost placeholder.
    // Between tool batches (pending at the end, no tool after it) keep the Thinking loading indicator.
    if (
      messages !== undefined &&
      messageIndex !== undefined &&
      (hasAssistantToolLaterInTurn(messages, messageIndex) ||
        hasAssistantNonTerminalToolInCurrentTurn(messages, messageIndex))
    ) {
      return true;
    }
    return false;
  }

  return true;
}

function defaultToolHeadline(phase: ToolBlockSnapshot["phase"], toolName: string): string {
  switch (phase) {
    case "preview":
      return i18n.t("tool.previewing", { toolName });
    case "pending-approval":
      return i18n.t("tool.pendingApproval", { toolName });
    case "running":
      return i18n.t("tool.running", { toolName });
    case "failed":
      return i18n.t("tool.failed", { toolName });
    case "succeeded":
    default:
      return i18n.t("tool.succeeded", { toolName });
  }
}

/** Whether any other tool card after the last user message is "awaiting approval" or "running" (excluding the current toolCallId). */
function hasBlockingToolAheadOfSameTurnPreview(
  messages: ConversationMessageSnapshot[],
  thisToolCallId: string,
): boolean {
  let lastUser = -1;
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === "user") {
      lastUser = i;
    }
  }
  for (let i = lastUser + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role !== "assistant" || !m.tool) {
      continue;
    }
    if (m.tool.toolCallId === thisToolCallId) {
      continue;
    }
    const p = m.tool.phase;
    if (p === "preview" || p === "pending-approval" || p === "running") {
      return true;
    }
  }
  return false;
}

function internalWebSearchActionHeadlineKey(
  internalActionType: "search" | "open_page" | "find_in_page" | undefined,
): string {
  switch (internalActionType) {
    case "open_page":
      return "tool.fetch";
    case "find_in_page":
      return "tool.findInPage";
    default:
      return "tool.webSearch";
  }
}

/**
 * Declaration-driven provider tool calls render like MCP tool calls: the outer line is the
 * phase-aware Call verb with the declared entry label as the detail (`Calling Web Search`).
 */
export function providerToolCallSummaryCopy(
  label: string,
  phase: ToolBlockSnapshot["phase"],
): ToolCallSummaryCopy {
  const ctx = phaseToVerbContext(phase);
  const tOpts = ctx ? { context: ctx } : {};
  return {
    headline: i18n.t("tool.lazyCall", tOpts),
    headlineDetail: truncateSummaryDetail(label),
  };
}

export function toolCallSummaryCopyForResponsesBuiltInTool(
  toolName: string,
  phase: ToolBlockSnapshot["phase"],
  previewSummary: ToolCallSummaryCopy,
  providerUi?: {
    headlineDetail?: string;
    sourceCount?: number;
    internalActionType?: "search" | "open_page" | "find_in_page";
  },
): ToolCallSummaryCopy {
  if (toolName === "web_search") {
    const ctx = phaseToVerbContext(phase);
    const tOpts = ctx ? { context: ctx } : {};
    const headlineKey = internalWebSearchActionHeadlineKey(providerUi?.internalActionType);
    const headline = i18n.t(headlineKey, tOpts);
    const headlineDetail =
      previewSummary.headlineDetail?.trim() || providerUi?.headlineDetail?.trim();
    if (
      !headlineDetail &&
      phase === "succeeded" &&
      providerUi?.sourceCount &&
      providerUi.sourceCount > 0
    ) {
      return {
        headline,
        headlineDetail: i18n.t("tool.webSearchSourceCount", { count: providerUi.sourceCount }),
      };
    }
    return {
      headline,
      ...(headlineDetail ? { headlineDetail } : {}),
    };
  }
  if (providerUi?.headlineDetail) {
    return {
      headline: previewSummary.headline,
      headlineDetail: providerUi.headlineDetail,
    };
  }
  return previewSummary;
}

export function toolCallSummaryForStreamingPreview(
  messages: ConversationMessageSnapshot[],
  toolCallId: string,
  toolName: string,
  request?: unknown,
  options?: ToolCallSummaryOptions,
): ToolCallSummaryCopy {
  if (toolName === "read_file") {
    return readFileSummaryCopy(request, "running");
  }

  const streamingJson = options?.streamingArgumentsJson?.trim();
  let effectiveRequest: unknown = request;
  if (streamingJson && (toolName === "tool_call" || toolName === "tool_describe")) {
    const fromStream = previewRequestFromStreamingArguments(toolName, streamingJson);
    if (
      fromStream &&
      request !== undefined &&
      typeof request === "object" &&
      typeof fromStream === "object"
    ) {
      effectiveRequest = {
        ...(fromStream as Record<string, unknown>),
        ...(request as Record<string, unknown>),
      };
    } else if (fromStream !== undefined) {
      effectiveRequest = fromStream;
    }
  } else if (streamingJson && toolName === "subagent") {
    const fromStream = previewRequestFromStreamingArguments(toolName, streamingJson);
    if (fromStream !== undefined) {
      effectiveRequest = fromStream;
    }
  }
  const summaryOptions =
    streamingJson && options
      ? { ...options, streamingArgumentsJson: streamingJson }
      : streamingJson
        ? { streamingArgumentsJson: streamingJson }
        : options;
  const custom =
    effectiveRequest !== undefined
      ? toolCallSummaryCopyForRequest(toolName, effectiveRequest, "running", summaryOptions)
      : undefined;
  if (custom) {
    return custom;
  }

  if (toolName === "get_diagnostics" && request && typeof request === "object") {
    const detail = diagnosticsPathsHeadlineDetail(parseDiagnosticsPathsFromRequest(request));
    return {
      headline: i18n.t("tool.diagnosticsCheck", { context: "running" }),
      ...(detail ? { headlineDetail: detail } : {}),
    };
  }

  if (toolName === "tool_call" || toolName === "tool_describe") {
    const tOpts = { context: "running" as const };
    return {
      headline: hasBlockingToolAheadOfSameTurnPreview(messages, toolCallId)
        ? i18n.t("tool.queued", { toolName })
        : i18n.t(toolName === "tool_call" ? "tool.lazyCall" : "tool.lazyToolDescribe", tOpts),
    };
  }

  // apply_patch without parseable args yet (e.g. the model streams the diff first): the Patch
  // verb stands in for the generic "calling" line.
  if (toolName === "apply_patch") {
    return {
      headline: hasBlockingToolAheadOfSameTurnPreview(messages, toolCallId)
        ? i18n.t("tool.queued", { toolName })
        : i18n.t("tool.applyPatch", { context: "running" }),
    };
  }

  return {
    headline: hasBlockingToolAheadOfSameTurnPreview(messages, toolCallId)
      ? i18n.t("tool.queued", { toolName })
      : i18n.t("tool.running", { toolName }),
  };
}

export function headlineForStreamingToolPreview(
  messages: ConversationMessageSnapshot[],
  toolCallId: string,
  toolName: string,
  request?: unknown,
  options?: ToolCallSummaryOptions,
): string {
  return toolCallSummaryForStreamingPreview(messages, toolCallId, toolName, request, options)
    .headline;
}

function readFileSummaryCopy(
  request: unknown,
  phase?: ToolBlockSnapshot["phase"],
  options?: ToolCallSummaryOptions,
): ToolCallSummaryCopy {
  const ctx = phase ? phaseToVerbContext(phase) : undefined;
  const tOpts = ctx ? { context: ctx } : {};
  if (!request || typeof request !== "object") {
    return { headline: i18n.t("tool.read", tOpts), headlineDetail: i18n.t("tool.file") };
  }

  const record = request as Record<string, unknown>;
  const rawPath = parseReadFilePathFromRequest(request);
  const lineRange = lineRangeForReadFile(record.offset, record.limit);
  const isSkillPath = isSkillMarkdownPath(rawPath);
  const skillMarkdownContent =
    isSkillPath && typeof options?.executionOutput === "string"
      ? options.executionOutput
      : undefined;
  const detail = readFileToolHeadlineDetail(rawPath, {
    emptyFileLabel: i18n.t("tool.file"),
    toolOutputLabel: i18n.t("tool.toolOutput"),
    shellOutputLabel: i18n.t("tool.shellOutput"),
    subagentOutputLabel: i18n.t("tool.subagentOutput"),
    lineRange,
    skillMarkdownContent,
  });

  return {
    headline: i18n.t(readFileVerbKey(rawPath), tOpts),
    ...(detail ? { headlineDetail: truncateSummaryDetail(detail) } : {}),
  };
}

function webSearchQueryFromArguments(record: Record<string, unknown>): string {
  for (const key of ["query", "search_query", "q", "keywords"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }

  const spiritUi = record[RESPONSES_BUILT_IN_SPIRIT_UI_KEY];
  if (spiritUi && typeof spiritUi === "object" && !Array.isArray(spiritUi)) {
    const headlineDetail = (spiritUi as Record<string, unknown>).headlineDetail;
    if (typeof headlineDetail === "string" && headlineDetail.trim()) {
      return headlineDetail.trim();
    }
  }

  const argumentsJson = record.argumentsJson;
  if (typeof argumentsJson === "string" && argumentsJson.trim()) {
    try {
      const parsed = JSON.parse(argumentsJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return webSearchQueryFromArguments(parsed as Record<string, unknown>);
      }
    } catch {
      const partial = tryExtractPartialWebSearchQuery(argumentsJson);
      if (partial) {
        return partial;
      }
    }
  }

  const action = record.action;
  if (action && typeof action === "object" && !Array.isArray(action)) {
    return webSearchQueryFromArguments(action as Record<string, unknown>);
  }
  return "";
}

function truncateSummaryDetail(value: string, max = SUMMARY_DETAIL_MAX): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) {
    return normalized;
  }
  return `${normalized.slice(0, max)}…`;
}

function displayBasename(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) {
    return i18n.t("tool.file");
  }

  const normalized = trimmed.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] || normalized;
}

function displayPathForLs(path: string, workspaceRoot?: string): string {
  const displayed = lsToolDisplayPath(path, workspaceRoot, i18n.t("tool.directory"));
  if (displayed.length <= SUMMARY_DETAIL_MAX) {
    return displayed;
  }
  return displayPathForReadFile(displayed);
}

function displayPathForReadFile(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) {
    return i18n.t("tool.file");
  }

  const normalized = trimmed.replace(/\\/g, "/");
  const absolute = normalized.startsWith("/") || /^[A-Za-z]:\//u.test(normalized);
  if (!absolute) {
    return normalized;
  }

  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] || normalized;
}

export function toolMessageKey(
  pending: RuntimePendingApproval<DesktopToolRequest> | RuntimePendingQuestions<DesktopToolRequest>,
): string {
  return "toolCallId" in pending && pending.toolCallId
    ? pending.toolCallId
    : `pending:${pending.toolName}`;
}
