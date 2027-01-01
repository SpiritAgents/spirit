import { isBoxedPrimitive, isProxy } from "node:util/types";

import i18n from "@spiritagent/i18n/host";
import { VALID_LANGUAGES } from "@spiritagent/i18n/ui-locale";
import type {
  LlmMessageContent,
  RuntimePendingApproval,
  RuntimePendingQuestions,
} from "@spiritagent/agent-core";
import {
  llmMessageTextContent,
  previewRequestFromStreamingArguments,
} from "@spiritagent/agent-core";

import {
  captureIdentitySnapshot,
  matchesIdentitySnapshot,
  type IdentitySnapshotNode,
} from "../identity-snapshot.js";
import { flattenExecuteCodeLine } from "../lib/background-task-display.js";
import {
  hasAssistantNonTerminalToolInCurrentTurn,
  hasAssistantToolLaterInTurn,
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
} from "@spiritagent/api/lib/lazy-tool-call-display";
import {
  normalizeLocalizedToolCardHeadlines,
  resolveLocalizedToolCardHeadline,
  type LocalizedToolCardHeadlines,
  type ToolCardVerbPhase,
} from "@spiritagent/api/lib/tool-card-headlines";
import { phaseToVerbContext } from "../lib/tool-verb-context.js";
import { boundToolOutputExcerpt } from "./tool-output-excerpt.js";
import {
  diagnosticsPathsHeadlineDetail,
  parseDiagnosticsPathsFromRequest,
} from "../lib/diagnostics-path-display.js";
import { todoWriteSummaryDetail, type TodoDisplayItem } from "../lib/todo-tool-display.js";
import {
  isLivePendingReasoningAux,
  isSubagentStatusSurfaceText,
  parsePendingSubagentStatusText,
} from "../lib/subagent-display.js";
import type {
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  PendingAssistantAux,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import type { DesktopToolRequest } from "@spiritagent/api/commands";

export { isSubagentStatusSurfaceText, parsePendingSubagentStatusText };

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
  artifact?: "image" | "video";
  headline: string;
  headlineDetail?: string;
  resultDetail?: string;
  toolCardHeadlines?: LocalizedToolCardHeadlines;
  mcpToolAction?: NonNullable<ToolBlockSnapshot["mcpToolAction"]>;
  mcpToolDetails?: Record<string, string>;
  argsExcerpt?: string;
}

export type ToolCallSummaryOptions = {
  workspaceRoot?: string;
  /** Host tool JSON output; used when request alone lacks display fields. */
  executionOutput?: unknown;
  /** Session todos before todo_write ran; used for incremental UI detail. */
  todosBeforeWrite?: ReadonlyArray<TodoDisplayItem>;
  /** Advertised MCP display names for lazy tool_call details. */
  mcpToolDisplayTitles?: (server: string, tool: string) => McpToolDisplayTitles | undefined;
};

const SUMMARY_DETAIL_MAX = 80;
const SUBAGENT_TASK_PREVIEW_MAX = 48;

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
    case "external": {
      const title = typeof record.title === "string" ? record.title.trim() : "";
      return title
        ? {
            headline: title,
            ...(record.input != null ? { argsExcerpt: JSON.stringify(record.input, null, 2) } : {}),
          }
        : undefined;
    }
    case "shell": {
      const reason = reasonForShellTool(toolName, request);
      const command = typeof record.command === "string" ? record.command.trim() : "";
      if (!reason && !command) {
        return undefined;
      }
      return {
        headline: reason ?? i18n.t("tool.run", tOpts),
        ...(command ? { headlineDetail: truncateSummaryDetail(command) } : {}),
      };
    }
    case "execute": {
      const code = typeof record.code === "string" ? record.code : "";
      const singleLineCode = flattenExecuteCodeLine(code);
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
    case "set_thread_title": {
      const title = typeof record.title === "string" ? record.title.trim() : "";
      return {
        headline: i18n.t("tool.renameThread", tOpts),
        ...(title ? { headlineDetail: truncateSummaryDetail(title) } : {}),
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
    case "tool_call": {
      const provider = typeof record.provider === "string" ? record.provider.trim() : "";
      const server = typeof record.server === "string" ? record.server.trim() : "";
      const tool = typeof record.tool === "string" ? record.tool.trim() : "";
      const titles =
        provider === "mcp" && server && tool
          ? options?.mcpToolDisplayTitles?.(server, tool)
          : undefined;
      const detail = formatLazyToolCallDetail(provider, server, tool, titles);
      return {
        headline: i18n.t("tool.lazyCall", tOpts),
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
      const task =
        typeof record.prompt === "string"
          ? record.prompt.trim()
          : typeof record.task === "string"
            ? record.task.trim()
            : "";
      return {
        headline: i18n.t("tool.subagent"),
        headlineDetail: task
          ? truncateSummaryDetail(task, SUBAGENT_TASK_PREVIEW_MAX)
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

function isMcpToolAction(value: unknown): value is NonNullable<ToolBlockSnapshot["mcpToolAction"]> {
  return value === "create" || value === "edit" || value === "delete";
}

function normalizeMcpToolDetails(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const details: Record<string, string> = {};
  for (const locale of VALID_LANGUAGES) {
    if (!Object.hasOwn(value, locale)) continue;
    const text = (value as Record<string, unknown>)[locale];
    if (typeof text === "string" && text.length <= 320 && text.trim())
      details[locale] = text.trim();
  }
  return Object.keys(details).length ? details : undefined;
}

function phaseToToolCardVerbPhase(phase: ToolBlockSnapshot["phase"]): ToolCardVerbPhase {
  if (phase === "running" || phase === "preview") {
    return "running";
  }
  if (phase === "succeeded") {
    return "succeeded";
  }
  if (phase === "failed") {
    return "failed";
  }
  return "default";
}

/** Only the gateway envelope carries trusted presentation fields. */
function mcpCardSummary(
  request: unknown,
  resolved: unknown,
  phase: ToolBlockSnapshot["phase"],
): ToolCallSummaryCopy | undefined {
  if (!request || typeof request !== "object" || !resolved || typeof resolved !== "object") {
    return undefined;
  }
  const gateway = request as Record<string, unknown>;
  if (
    gateway.kind !== "lazyToolGateway" ||
    gateway.name !== "tool_call" ||
    typeof gateway.argumentsJson !== "string" ||
    (resolved as Record<string, unknown>).provider !== "mcp"
  )
    return undefined;
  const card = gateway.mcpToolCard;
  if (!card || typeof card !== "object") return undefined;
  const {
    action,
    artifact,
    headlines: rawHeadlines,
    title,
    detail,
    localizedDetails,
  } = card as Record<string, unknown>;
  const toolCardHeadlines = normalizeLocalizedToolCardHeadlines(rawHeadlines);
  const trimmedTitle = typeof title === "string" && title.trim() ? title.trim() : undefined;
  const mcpToolDetails = normalizeMcpToolDetails(localizedDetails);
  if (toolCardHeadlines) {
    const resolvedHeadline =
      resolveLocalizedToolCardHeadline(
        toolCardHeadlines,
        i18n.language,
        phaseToToolCardVerbPhase(phase),
      ) ?? defaultToolHeadline(phase, "tool_call");
    return {
      toolCardHeadlines,
      ...(artifact === "image" || artifact === "video" ? { artifact } : {}),
      ...(mcpToolDetails ? { mcpToolDetails } : {}),
      headline: resolvedHeadline,
      ...(trimmedTitle ? { headlineDetail: truncateSummaryDetail(trimmedTitle) } : {}),
      ...(typeof detail === "string" && detail.trim() ? { resultDetail: detail.trim() } : {}),
      argsExcerpt: JSON.stringify(resolved, null, 2),
    };
  }
  if (!isMcpToolAction(action)) return undefined;
  if (!trimmedTitle) return undefined;
  const context = phaseToVerbContext(phase);
  return {
    mcpToolAction: action,
    ...(artifact === "image" || artifact === "video" ? { artifact } : {}),
    ...(mcpToolDetails ? { mcpToolDetails } : {}),
    headline: i18n.t(`tool.${action}`, context ? { context } : {}),
    headlineDetail: truncateSummaryDetail(trimmedTitle),
    ...(typeof detail === "string" && detail.trim() ? { resultDetail: detail.trim() } : {}),
    argsExcerpt: JSON.stringify(resolved, null, 2),
  };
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
  if (toolName === "tool_call") {
    const card = mcpCardSummary(request, summaryRequest, phase);
    if (card) return card;
  }
  const custom = toolCallSummaryCopyForRequest(toolName, summaryRequest, phase, options);
  if (custom) {
    return custom;
  }

  return { headline: defaultToolHeadline(phase, toolName) };
}

export function applyToolCallSummaryCopy(
  tool: ToolBlockSnapshot,
  summary: ToolCallSummaryCopy,
  mcpToolResultDetail?: string,
): ToolBlockSnapshot {
  const headlineDetail = summary.headlineDetail?.trim();
  const resultDetail =
    summary.resultDetail ??
    ((summary.mcpToolAction || summary.toolCardHeadlines) && tool.phase === "succeeded"
      ? mcpToolResultDetail?.trim()
      : undefined);
  const { headlineDetail: _previousDetail, ...rest } = tool;
  return {
    ...rest,
    headline: summary.headline,
    ...(headlineDetail ? { headlineDetail } : {}),
    ...(resultDetail ? { resultDetail } : {}),
    ...(summary.artifact ? { artifact: summary.artifact } : {}),
    ...(summary.toolCardHeadlines ? { toolCardHeadlines: summary.toolCardHeadlines } : {}),
    ...(summary.mcpToolAction ? { mcpToolAction: summary.mcpToolAction } : {}),
    ...(summary.mcpToolDetails ? { mcpToolDetails: summary.mcpToolDetails } : {}),
    ...(summary.argsExcerpt ? { argsExcerpt: summary.argsExcerpt } : {}),
  };
}

/** Returns the latest non-empty assistant plain text in the current turn's history not yet present in the current turn's messages. */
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

function isStandaloneSubagentStatusAux(pendingAux: PendingAssistantAux | undefined): boolean {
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

/** Presentation entries may contain raw tool output. Only project host-attached artifacts. */
export function toolArtifactPaths(
  artifacts: unknown,
): Pick<ToolBlockSnapshot, "imagePaths" | "videoPaths"> {
  const result: Pick<ToolBlockSnapshot, "imagePaths" | "videoPaths"> = {};
  if (!Array.isArray(artifacts)) return result;
  for (const artifact of artifacts) {
    if (!artifact || typeof artifact !== "object" || typeof artifact.path !== "string") continue;
    const path = artifact.path.trim();
    if (!path) continue;
    if (artifact.kind === "image") (result.imagePaths ??= []).push(path);
    if (artifact.kind === "video") (result.videoPaths ??= []).push(path);
  }
  return result;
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
  const toolCardHeadlines = normalizeLocalizedToolCardHeadlines(tool.toolCardHeadlines);
  const imagePaths = tool.imagePaths?.map((entry) => entry.trim()).filter(Boolean);
  const videoPaths = tool.videoPaths?.map((entry) => entry.trim()).filter(Boolean);
  const lspWriteDiagnostics = normalizeLspWriteDiagnosticsSnapshot(tool.lspWriteDiagnostics);
  const todoWriteBeforeTodos = normalizeTodoWriteBeforeTodosSnapshot(tool.todoWriteBeforeTodos);
  const mcpApp = normalizeMcpAppSnapshot(tool.mcpApp);
  const {
    mcpApp: _discardMcpApp,
    mcpToolAction,
    mcpToolDetails: storedDetails,
    toolCardHeadlines: _discardHeadlines,
    ...restTool
  } = tool;
  const mcpToolDetails =
    toolName === "tool_call" && (isMcpToolAction(mcpToolAction) || Boolean(toolCardHeadlines))
      ? normalizeMcpToolDetails(storedDetails)
      : undefined;

  return {
    ...restTool,
    toolName,
    headline,
    detailLines,
    ...(headlineDetail ? { headlineDetail } : {}),
    ...(argsExcerpt ? { argsExcerpt } : {}),
    ...(outputExcerpt ? { outputExcerpt } : {}),
    ...(toolCardHeadlines ? { toolCardHeadlines } : {}),
    ...(imagePaths && imagePaths.length > 0 ? { imagePaths } : {}),
    ...(videoPaths && videoPaths.length > 0 ? { videoPaths } : {}),
    ...(lspWriteDiagnostics ? { lspWriteDiagnostics } : {}),
    ...(todoWriteBeforeTodos ? { todoWriteBeforeTodos } : {}),
    ...(toolName === "tool_call" && isMcpToolAction(mcpToolAction) ? { mcpToolAction } : {}),
    ...(mcpToolDetails ? { mcpToolDetails } : {}),
    ...(mcpApp ? { mcpApp } : {}),
  };
}

const MAX_PERSISTED_MCP_APP_RESULT_BYTES = 2 * 1024 * 1024;

const MIN_CACHED_MCP_RESULT_LENGTH = 16 * 1024;
const MAX_CACHED_MCP_RESULT_FIELDS = 64;
// A result can replace a child with an equal copy. Hold the cache weakly so
// detached children can be collected even when the root stays live.
let mcpResultChecks: WeakRef<WeakMap<object, IdentitySnapshotNode | null>> | undefined;

// Streaming rebuilds a tool card even after its result has settled. Only reuse the size
// check for small trees of plain data. In particular, never read a getter a second time.
function isCacheableMcpResult(value: object, budget: { remaining: number }): boolean {
  if (isProxy(value) || isBoxedPrimitive(value)) return false;
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) return false;
  if ("toJSON" in value || (array && value.length > budget.remaining)) return false;
  const keys = Object.keys(value);
  if (keys.length > budget.remaining || (array && keys.length !== value.length)) return false;
  budget.remaining -= keys.length;
  for (const [index, key] of keys.entries()) {
    if (array && key !== String(index)) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, "value")) return false;
    const child: unknown = field.value;
    if (typeof child === "function" || typeof child === "bigint") return false;
    if (child !== null && typeof child === "object" && !isCacheableMcpResult(child, budget))
      return false;
  }
  return true;
}

function mcpResultFits(value: unknown): boolean {
  let validatedMcpResults = mcpResultChecks?.deref();
  if (!validatedMcpResults) {
    validatedMcpResults = new WeakMap();
    mcpResultChecks = new WeakRef(validatedMcpResults);
  }
  const key = value !== null && typeof value === "object" ? value : undefined;
  const cached = key ? validatedMcpResults.get(key) : undefined;
  const cacheable =
    key &&
    cached !== null &&
    isCacheableMcpResult(key, { remaining: MAX_CACHED_MCP_RESULT_FIELDS });
  if (key && cached) {
    if (cacheable && matchesIdentitySnapshot(key, cached)) return true;
    validatedMcpResults.delete(key);
  }

  const serialized = JSON.stringify(value);
  if (!serialized || Buffer.byteLength(serialized, "utf8") > MAX_PERSISTED_MCP_APP_RESULT_BYTES)
    return false;
  // Small or highly structured results are cheaper to serialize directly on later projections.
  if (key && cached !== null) {
    const snapshot =
      cacheable && serialized.length >= MIN_CACHED_MCP_RESULT_LENGTH
        ? captureIdentitySnapshot(key, { remaining: MAX_CACHED_MCP_RESULT_FIELDS + 1 })
        : null;
    validatedMcpResults.set(key, snapshot);
  }
  return true;
}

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
      if (mcpResultFits(value.toolResult)) {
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
  if (!thinking && !compaction && !turnError && !turnErrorDetail && !turnErrorRetry) {
    return undefined;
  }

  return {
    ...(thinking ? { thinking } : {}),
    ...(compaction ? { compaction } : {}),
    ...(compaction && aux.manualCompaction === true ? { manualCompaction: true } : {}),
    ...(turnError ? { turnError: true } : {}),
    ...(turnErrorDetail ? { turnErrorDetail } : {}),
    ...(turnErrorRetry ? { turnErrorRetry } : {}),
  };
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
    // Keep the loading indicator between tool batches, but avoid an empty row before a later tool.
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

/**
 * Builds summary copy from localized phase-aware tool card headlines (declared on a provider
 * built-in tool or MCP `spirit/toolCard`), falling back to `fallbackName` when absent.
 */
export function toolCardSummaryCopy(
  headlines: LocalizedToolCardHeadlines | undefined,
  fallbackName: string,
  phase: ToolBlockSnapshot["phase"],
  detail?: string,
): ToolCallSummaryCopy {
  const normalizedHeadlines = normalizeLocalizedToolCardHeadlines(headlines);
  const headline =
    resolveLocalizedToolCardHeadline(
      normalizedHeadlines,
      i18n.language,
      phaseToToolCardVerbPhase(phase),
    ) ??
    fallbackName.trim() ??
    defaultToolHeadline(phase, fallbackName);
  const trimmedDetail = detail?.trim();
  return {
    headline,
    ...(normalizedHeadlines ? { toolCardHeadlines: normalizedHeadlines } : {}),
    ...(trimmedDetail ? { headlineDetail: truncateSummaryDetail(trimmedDetail) } : {}),
  };
}

export function toolCallSummaryForStreamingPreview(
  messages: ConversationMessageSnapshot[],
  toolCallId: string,
  toolName: string,
  request?: unknown,
  options?: ToolCallSummaryOptions,
): ToolCallSummaryCopy {
  const custom =
    request !== undefined
      ? toolCallSummaryCopyForRequest(toolName, request, "running", options)
      : undefined;
  if (custom) {
    return custom;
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
  const lineRange =
    typeof record.rangeLabel === "string"
      ? " · " + record.rangeLabel
      : lineRangeForReadFile(record.offset, record.limit);
  const isSkillPath = isSkillMarkdownPath(rawPath);
  const skillMarkdownContent =
    isSkillPath && typeof options?.executionOutput === "string"
      ? options.executionOutput
      : undefined;
  const detail = readFileToolHeadlineDetail(rawPath, {
    emptyFileLabel: i18n.t("tool.file"),
    toolOutputLabel: i18n.t("tool.toolOutput"),
    lineRange,
    skillMarkdownContent,
  });

  return {
    headline: i18n.t(readFileVerbKey(rawPath), tOpts),
    ...(detail ? { headlineDetail: truncateSummaryDetail(detail) } : {}),
  };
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
