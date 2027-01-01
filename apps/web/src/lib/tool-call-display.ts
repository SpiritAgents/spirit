import { FILE_DIFF_TOOL_NAMES } from "@/lib/file-tool-diff-source.js";
import { backgroundTaskSummary } from "./background-task-display.js";
import { delayArguments, delayDisplaySeconds, durationText } from "./delay-tool-display.js";
import i18n from "@/lib/i18n";
import {
  parseShellToolCommand,
  shellExpandableDetailLines,
  shellHasExpandableContent,
} from "@/lib/shell-tool-display";
import {
  EXECUTE_TOOL_NAME,
  executeGroupFailed,
  executeGroupIsRunning,
  executeToolHasExpandableOutput,
} from "@spiritagent/sessions/lib/execute-tool-group";
import {
  isSkillMarkdownPath,
  lineRangeForReadFile,
  readFilePathFromArgs,
  storedReadFileHeadlineUsesSkillVerb,
} from "@/lib/read-file-skill-display";
import { readFileToolHeadlineDetail, readFileVerbKey } from "@/lib/read-file-tool-display";
import { truncateSummaryDetail } from "@/lib/diagnostics-path-display";
import { phaseToVerbContext } from "@/lib/tool-verb-context";
import { parseToolArgsExcerpt } from "@/lib/tool-args-excerpt";
import { grepToolHeadlineDetail, parseGrepRequestFromArgsExcerpt } from "@/lib/grep-tool-display";
import { resolveTodoWriteBeforeSnapshot, todoWriteSummaryDetail } from "@/lib/todo-tool-display.js";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import {
  resolveLocalizedToolCardHeadline,
  type ToolCardVerbPhase,
} from "@spiritagent/api/lib/tool-card-headlines";

export type ShellToolSummaryParts = {
  verb: string;
  reason: string;
};

export type ToolCallSummaryParts = {
  headline: string;
  detail?: string;
  resultDetail?: string;
  resultDetailTone?: "default" | "failed";
  shellSummary?: ShellToolSummaryParts;
};

export { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";

/**
 * Direct mapping from toolName to i18n verb key.
 * Used by the renderer to re-translate headlines at render time so that
 * switching the UI language instantly updates all tool cards.
 */
const TOOL_VERB_KEY_MAP: Record<string, string> = {
  create_file: "tool.create",
  edit_file: "tool.edit",
  delete_file: "tool.delete",
  grep: "tool.search",
  glob: "tool.match",
  web_fetch: "tool.fetch",
  ls: "tool.ls",
  ask_questions: "tool.askQuestions",
  subagent: "tool.subagent",
  dream_list: "tool.dreamList",
  dream_read: "tool.dreamRead",
  dream_update: "tool.dreamUpdate",
  dream_delete: "tool.dreamDelete",
  dream_record: "tool.dreamRecord",
  todo_write: "tool.todoWrite",
  todo_list: "tool.todoList",
  tool_call: "tool.lazyCall",
  fetch_mcp_resource: "tool.fetchMcpResource",
  set_thread_title: "tool.renameThread",
  [EXECUTE_TOOL_NAME]: "tool.execute",
};

/**
 * Known locale variants of `tool.run` (base + running/succeeded contexts).
 * Only consulted when `argsExcerpt` is absent or incomplete so a stored
 * default verb is not mistaken for a model-supplied shell reason.
 */
const RUN_SHELL_DEFAULT_HEADLINES = new Set([
  "Run",
  "Running",
  "Ran",
  "运行",
  "執行",
  "実行",
  "実行中",
  "実行しました",
  "실행",
  "실행 중",
  "실행 완료",
  "Ausführen",
  "Ausgeführt",
  "Exécuter",
  "Exécution",
  "Exécuté",
  "Ejecutar",
  "Ejecutando",
  "Ejecutado",
  "Executar",
  "Executando",
  "Executado",
  "Выполнить",
  "Выполнение",
  "Выполнено",
  "تشغيل",
  "قيد التشغيل",
  "تم التشغيل",
]);

const APPLY_PATCH_VERB_VARIANTS: ReadonlyArray<{ key: string; values: Set<string> }> = [
  {
    key: "tool.create",
    values: new Set(["创建", "创建中", "已创建", "Create", "Creating", "Created"]),
  },
  { key: "tool.edit", values: new Set(["编辑", "编辑中", "已编辑", "Edit", "Editing", "Edited"]) },
  {
    key: "tool.delete",
    values: new Set(["删除", "删除中", "已删除", "Delete", "Deleting", "Deleted"]),
  },
];

function resolveShellToolReason(
  tool: ToolBlockSnapshot,
  parsed: Record<string, unknown> | null,
): string | undefined {
  if (parsed) {
    const raw = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
    return raw || undefined;
  }
  if (tool.phase === "preview") {
    return undefined;
  }
  const trimmed = tool.headline.trim();
  if (!trimmed || RUN_SHELL_DEFAULT_HEADLINES.has(trimmed)) {
    return undefined;
  }
  if (
    trimmed === i18n.t("tool.run") ||
    trimmed === i18n.t("tool.run", { context: "running" }) ||
    trimmed === i18n.t("tool.run", { context: "succeeded" }) ||
    trimmed === i18n.t("tool.previewing", { toolName: tool.toolName }) ||
    trimmed === i18n.t("tool.pendingApproval", { toolName: tool.toolName }) ||
    trimmed === i18n.t("tool.running", { toolName: tool.toolName }) ||
    trimmed === i18n.t("tool.failed", { toolName: tool.toolName }) ||
    trimmed === i18n.t("tool.succeeded", { toolName: tool.toolName }) ||
    trimmed === i18n.t("tool.queued", { toolName: tool.toolName })
  ) {
    return undefined;
  }
  return trimmed;
}

function shellToolSummary(
  tool: ToolBlockSnapshot,
  parsed: Record<string, unknown> | null,
): Pick<ToolCallSummaryParts, "headline" | "shellSummary"> {
  const ctx = phaseToVerbContext(tool.phase);
  const verb = i18n.t("tool.run", ctx ? { context: ctx } : {});
  const reason = resolveShellToolReason(tool, parsed);
  if (!reason) {
    return { headline: verb };
  }
  return {
    headline: `${verb} ${reason}`,
    shellSummary: { verb, reason },
  };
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

function countDiagnosticsIssues(outputExcerpt: string | undefined): number {
  if (!outputExcerpt) {
    return 0;
  }
  // Prefer parsing the real total from the header to avoid underestimation caused by maxItems truncation:
  // "Diagnostics for src/x.ts (8 shown, 7 more omitted):" → 15
  const headerPattern = /^Diagnostics for .+?\((\d+) shown(?:,\s*(\d+) more omitted)?\):/gm;
  let total = 0;
  let headerCount = 0;
  let match: RegExpExecArray | null;
  while ((match = headerPattern.exec(outputExcerpt)) !== null) {
    headerCount += 1;
    total += (Number(match[1]) || 0) + (Number(match[2]) || 0);
  }
  if (headerCount > 0) {
    return total;
  }
  return outputExcerpt.split("\n").filter((line) => /^(error|warning)\s/.test(line.trim())).length;
}

function diagnosticsOutputIsAllClean(output: string): boolean {
  const trimmed = output.trim();
  if (!trimmed) {
    return true;
  }
  const sections = trimmed
    .split(/\n\n+/)
    .map((section) => section.trim())
    .filter(Boolean);
  return sections.every((section) => section.startsWith("No errors or warnings"));
}

/**
 * Failed get_diagnostics executions store the LLM-facing `[tool error] …` text in
 * outputExcerpt; strip that prefix and keep a single truncated summary line.
 */
function diagnosticsFailureReason(outputExcerpt: string | undefined): string | undefined {
  const trimmed = outputExcerpt?.trim() ?? "";
  if (!trimmed) {
    return undefined;
  }
  const firstLine =
    trimmed
      .replace(/^\[tool error\]\s*/u, "")
      .split("\n")[0]
      ?.trim() ?? "";
  return firstLine ? truncateSummaryDetail(firstLine) : undefined;
}

function readFileToolSummaryParts(
  tool: ToolBlockSnapshot,
  argsRecord: Record<string, unknown> | null,
): ToolCallSummaryParts {
  const ctx = phaseToVerbContext(tool.phase);
  const tOpts = ctx ? { context: ctx } : {};
  const snapshotDetail = tool.headlineDetail?.trim();
  const rawPath = readFilePathFromArgs(argsRecord);

  if (rawPath) {
    const lineRange =
      typeof argsRecord?.rangeLabel === "string"
        ? " · " + argsRecord.rangeLabel
        : argsRecord
          ? lineRangeForReadFile(argsRecord.offset, argsRecord.limit)
          : "";
    const isSkillPath = isSkillMarkdownPath(rawPath);
    const skillMarkdownContent = isSkillPath ? tool.outputExcerpt : undefined;
    const computedDetail = readFileToolHeadlineDetail(rawPath, {
      emptyFileLabel: i18n.t("tool.file"),
      toolOutputLabel: i18n.t("tool.toolOutput"),
      lineRange,
      skillMarkdownContent,
    }).trim();
    const detail = isSkillPath
      ? computedDetail || undefined
      : computedDetail || snapshotDetail || undefined;
    return {
      headline: i18n.t(readFileVerbKey(rawPath), tOpts),
      ...(detail ? { detail } : {}),
    };
  }

  const verbKey = storedReadFileHeadlineUsesSkillVerb(tool.headline) ? "tool.use" : "tool.read";
  return {
    headline: i18n.t(verbKey, tOpts),
    ...(snapshotDetail ? { detail: snapshotDetail } : {}),
  };
}

/** Pass null for incomplete previews so the display helpers skip their default parse. */
export function parseToolCardArgs(tool: ToolBlockSnapshot): Record<string, unknown> | null {
  return tool.toolName === "shell" || tool.toolName === "read_file"
    ? (parseToolArgsExcerpt(tool.argsExcerpt) ?? null)
    : null;
}

export function getToolCallSummaryParts(
  tool: ToolBlockSnapshot,
  args = parseToolCardArgs(tool),
): ToolCallSummaryParts {
  if (tool.toolName === "delay") {
    const waiting = Boolean(tool.delay?.taskId ?? delayArguments(tool).task_id);
    const context =
      tool.phase === "running" ? "running" : tool.phase === "succeeded" ? "succeeded" : undefined;
    const seconds = delayDisplaySeconds(tool);
    return {
      headline: i18n.t(waiting ? "tool.waitForTask" : "tool.delay", {
        ...(context ? { context } : {}),
        task: i18n.t(`tool.backgroundTaskName_${tool.delay?.taskKind ?? "task"}`),
      }),
      ...(seconds !== undefined
        ? { detail: durationText(seconds, i18n.resolvedLanguage ?? i18n.language) }
        : {}),
    };
  }
  if (tool.taskNotification) {
    return backgroundTaskSummary(tool, (key, options) => i18n.t(key, options));
  }
  const headline = tool.headline.trim();
  const snapshotDetail = tool.headlineDetail?.trim();

  if (tool.toolName === "tool_call" && tool.mcpToolAction) {
    const context = phaseToVerbContext(tool.phase);
    const resultDetail = tool.mcpToolDetails?.[i18n.language] ?? tool.resultDetail;
    return {
      headline: i18n.t(`tool.${tool.mcpToolAction}`, context ? { context } : {}),
      ...(snapshotDetail ? { detail: snapshotDetail } : {}),
      ...(resultDetail ? { resultDetail } : {}),
    };
  }

  if (tool.toolCardHeadlines) {
    const locale = i18n.resolvedLanguage ?? i18n.language;
    const resolvedHeadline =
      resolveLocalizedToolCardHeadline(
        tool.toolCardHeadlines,
        locale,
        phaseToToolCardVerbPhase(tool.phase),
      ) ?? headline;
    const resultDetail =
      tool.mcpToolDetails?.[locale] ?? tool.mcpToolDetails?.[i18n.language] ?? tool.resultDetail;
    return {
      headline: resolvedHeadline,
      ...(snapshotDetail ? { detail: snapshotDetail } : {}),
      ...(resultDetail ? { resultDetail } : {}),
      ...(resultDetail && tool.resultDetailTone ? { resultDetailTone: tool.resultDetailTone } : {}),
    };
  }

  if (tool.toolName === "read_file") {
    return readFileToolSummaryParts(tool, args);
  }

  if (tool.toolName === "shell") {
    const command = snapshotDetail || parseShellToolCommand(tool, args);
    return {
      ...shellToolSummary(tool, args),
      ...(command ? { detail: command } : {}),
    };
  }

  if (tool.toolName === EXECUTE_TOOL_NAME) {
    const ctx = executeGroupIsRunning(tool) ? "running" : phaseToVerbContext(tool.phase);
    return {
      headline: i18n.t("tool.execute", ctx ? { context: ctx } : {}),
    };
  }

  if (tool.toolName === "get_diagnostics") {
    const ctx = phaseToVerbContext(tool.phase);
    const headline = i18n.t("tool.diagnosticsCheck", ctx ? { context: ctx } : {});
    if (tool.phase === "succeeded") {
      const output = tool.outputExcerpt?.trim() ?? "";
      let resultDetail = i18n.t("tool.diagnosticsNoIssues");
      if (!diagnosticsOutputIsAllClean(output)) {
        const issueCount = countDiagnosticsIssues(tool.outputExcerpt);
        if (issueCount > 0) {
          resultDetail = i18n.t("tool.diagnosticsIssueCount", { count: issueCount });
        }
      }
      return {
        headline,
        ...(snapshotDetail ? { detail: snapshotDetail } : {}),
        resultDetail,
      };
    }
    if (tool.phase === "failed") {
      const reason = diagnosticsFailureReason(tool.outputExcerpt);
      return {
        headline,
        ...(snapshotDetail ? { detail: snapshotDetail } : {}),
        ...(reason ? { resultDetail: reason, resultDetailTone: "failed" as const } : {}),
      };
    }
    return {
      headline,
      ...(snapshotDetail ? { detail: snapshotDetail } : {}),
    };
  }

  // Rebuild verbs in the current locale when the user switches language.
  if (tool.toolName === "apply_patch") {
    const matched = APPLY_PATCH_VERB_VARIANTS.find((entry) => entry.values.has(headline));
    if (matched) {
      const ctx = phaseToVerbContext(tool.phase);
      return {
        headline: i18n.t(matched.key, ctx ? { context: ctx } : {}),
        ...(snapshotDetail ? { detail: snapshotDetail } : {}),
      };
    }
  }

  const verbKey = TOOL_VERB_KEY_MAP[tool.toolName];
  if (verbKey) {
    const ctx = tool.toolName === "subagent" ? undefined : phaseToVerbContext(tool.phase);
    const beforeItems =
      tool.toolName === "todo_write"
        ? resolveTodoWriteBeforeSnapshot(tool.todoWriteBeforeTodos, [])
        : [];
    const todoWriteDetail =
      tool.toolName === "todo_write"
        ? todoWriteSummaryDetail({
            before: beforeItems,
            afterPayload: tool.outputExcerpt ?? tool.argsExcerpt,
            t: (key, countOpts) => i18n.t(key, ctx ? { context: ctx, ...countOpts } : countOpts),
            separator: i18n.t("tool.todoWriteDeltaSeparator"),
          })
        : undefined;
    const grepDetail =
      tool.toolName === "grep"
        ? (() => {
            const request = parseGrepRequestFromArgsExcerpt(tool.argsExcerpt);
            return request
              ? grepToolHeadlineDetail(request, (key, opts) => i18n.t(key, opts))
              : undefined;
          })()
        : undefined;
    const inFlightTodoWrite =
      tool.toolName === "todo_write" &&
      (tool.phase === "running" || tool.phase === "pending-approval");
    let detail: string | undefined;
    if (tool.toolName === "todo_write") {
      if (inFlightTodoWrite) {
        // While running, headlineDetail is written by the host from the request; recomputing from argsExcerpt is unnecessary
        detail = snapshotDetail ?? todoWriteDetail;
      } else if (beforeItems.length === 0 && snapshotDetail) {
        detail = snapshotDetail;
      } else {
        detail = todoWriteDetail ?? snapshotDetail;
      }
    } else if (tool.toolName === "grep") {
      detail = grepDetail ?? snapshotDetail;
    } else {
      detail = todoWriteDetail || snapshotDetail;
    }
    return {
      headline: i18n.t(verbKey, ctx ? { context: ctx } : {}),
      ...(detail ? { detail } : {}),
    };
  }

  return {
    headline,
    ...(snapshotDetail ? { detail: snapshotDetail } : {}),
    ...(tool.resultDetail ? { resultDetail: tool.resultDetail } : {}),
    ...(tool.resultDetail && tool.resultDetailTone
      ? { resultDetailTone: tool.resultDetailTone }
      : {}),
  };
}

export function toolCallShowsFailureSuffix(tool: ToolBlockSnapshot): boolean {
  if (tool.taskNotification) return false;
  return tool.toolName === EXECUTE_TOOL_NAME ? executeGroupFailed(tool) : tool.phase === "failed";
}

export function formatToolCallSummaryPlainText(tool: ToolBlockSnapshot): string {
  const summary = getToolCallSummaryParts(tool);
  let text: string;
  if (summary.shellSummary) {
    text = summary.detail
      ? `${summary.shellSummary.verb} ${summary.shellSummary.reason} ${summary.detail}`
      : `${summary.shellSummary.verb} ${summary.shellSummary.reason}`;
  } else {
    text = summary.detail ? `${summary.headline} ${summary.detail}` : summary.headline;
  }
  if (summary.resultDetail) {
    text = `${text} ${summary.resultDetail}`;
  }
  if (toolCallShowsFailureSuffix(tool)) {
    text = `${text} ${i18n.t("settings.failed")}`;
  }
  return text;
}

function fileDiffToolHasExpandableContent(tool: ToolBlockSnapshot): boolean {
  if (!FILE_DIFF_TOOL_NAMES.has(tool.toolName)) {
    return false;
  }

  return (
    Boolean(tool.outputExcerpt?.trim()) ||
    tool.detailLines.some((line) => line.trim()) ||
    tool.deleteFileBaselineText !== undefined ||
    tool.fileChangeDiff !== undefined ||
    Boolean(tool.fileToolDiffArgumentsJson?.trim()) ||
    Boolean(tool.argsExcerpt?.trim())
  );
}

/** Provider tool cards (built-in or declaration-driven): expandable when input/output detail exists. */
function providerToolCardHasExpandableContent(tool: ToolBlockSnapshot): boolean {
  return (
    Boolean(tool.outputExcerpt?.trim()) ||
    Boolean(tool.argsExcerpt?.trim()) ||
    tool.detailLines.some((line) => line.trim())
  );
}

export function toolHasExpandableContent(
  tool: ToolBlockSnapshot,
  args?: Record<string, unknown> | null,
): boolean {
  if (tool.toolName === "delay") return false;
  if (tool.suppressExpand) {
    return false;
  }
  if (tool.taskNotification) {
    return tool.toolName === EXECUTE_TOOL_NAME && executeToolHasExpandableOutput(tool);
  }
  if (tool.toolName === "read_file") {
    return tool.phase === "failed" && Boolean(tool.outputExcerpt?.trim());
  }

  if (FILE_DIFF_TOOL_NAMES.has(tool.toolName)) {
    return fileDiffToolHasExpandableContent(tool);
  }

  if (tool.toolName === "external" || (tool.toolCardHeadlines && tool.toolName !== "tool_call")) {
    return providerToolCardHasExpandableContent(tool);
  }

  if (tool.toolName === "shell") {
    const command = tool.headlineDetail?.trim() || parseShellToolCommand(tool, args);
    return shellHasExpandableContent(tool, command);
  }

  if (tool.toolName === EXECUTE_TOOL_NAME) {
    return executeToolHasExpandableOutput(tool);
  }

  if (tool.toolName === "subagent") {
    return (
      Boolean(tool.outputExcerpt?.trim()) ||
      tool.detailLines.some((line) => line.trim()) ||
      Boolean(tool.argsExcerpt?.trim()) ||
      tool.phase === "running"
    );
  }

  return Boolean(tool.outputExcerpt?.trim()) || tool.detailLines.some((line) => line.trim());
}

export function genericExpandableDetailLines(tool: ToolBlockSnapshot): string[] {
  return tool.detailLines.filter((line) => line.trim().length > 0);
}

export function shellToolExpandableDetailLines(
  tool: ToolBlockSnapshot,
  command: string | undefined,
): string[] {
  return shellExpandableDetailLines(tool, command);
}

export function isMinimalToolCallMessage(message: {
  role: string;
  content: string;
  tool?: ToolBlockSnapshot;
}): boolean {
  if (message.role !== "assistant" || message.content.trim()) {
    return false;
  }
  if (!message.tool) {
    return false;
  }
  return !message.tool.artifact;
}
