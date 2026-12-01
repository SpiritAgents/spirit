import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { DelayToolDuration } from "./delay-tool-duration";

import { Command, Square, SquareArrowOutUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DiffCodeScrollView } from "@/components/diff-code-scroll-view";
import { EditFileLineDeltaBadge } from "@/components/edit-file-line-delta-badge";
import { FileToolLspDiagnosticsBadge } from "@/components/file-tool-lsp-diagnostics-badge";
import {
  FileToolLspDiagnosticsHover,
  FileToolLspDiagnosticsHoverTrigger,
} from "@/components/file-tool-lsp-diagnostics-hover";
import {
  ExecuteToolCodeHighlight,
  JsonToolArgumentsHighlight,
  ShellToolCommandHighlight,
} from "@/components/shell-tool-command-highlight";
import { parseExecuteToolCode } from "@/lib/execute-tool-display";
import { ShellToolXtermOutput } from "@/components/shell-tool-xterm-output";
import { useToolCallDiffHost } from "@/components/tool-call-diff-host-context";
import { useCollapsibleChildMount } from "@/hooks/use-collapsible-child-mount";
import { TodoItemsList } from "@/components/composer-todo-card";
import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@spiritagent/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { desktopShellPlatform } from "@/lib/desktop-shell";
import { AnimatedCollapse, AnimatedCollapseContent } from "@/components/ui/animated-collapse";
import { ScrollArea } from "@/components/ui/scroll-area";
import { buildToolCallDiffLines } from "@/lib/diff-display-lines";
import { resolveToolLineDeltaForDisplay } from "@/lib/edit-file-line-delta";
import {
  type FileToolDiffSource,
  isFileDiffTool,
  resolveFileToolDiffSource,
  resolvePlanRelativePath,
} from "@/lib/file-tool-diff-source";
import {
  genericExpandableDetailLines,
  getToolCallSummaryParts,
  isResponsesBuiltInToolCard,
  shellToolExpandableDetailLines,
  toolCallPhaseShowsShimmer,
  toolHasExpandableContent,
  type ShellToolSummaryParts,
} from "@/lib/tool-call-display";
import { resolveLazyMcpToolCallInputJson } from "@/lib/lazy-mcp-tool-display";
import { AskQuestionsAnswerGroups } from "@/components/ask-questions-answer-groups";
import { resolveAskQuestionsAnswerGroups } from "@/lib/ask-questions-display";
import { resolveTodoToolSnapshotTodos } from "@/lib/todo-tool-display";
import { parseShellToolResult, resolveShellToolExpandedCommand } from "@/lib/shell-tool-display";
import {
  clickableToolCardTriggerClass,
  shouldShowLspDiagnosticsOnToolCard,
  toolCardFailedStatusClass,
  toolCardFileNameDetailClass,
} from "@/lib/file-tool-lsp-diagnostics-display";
import { instantHoverMotionClass } from "@/lib/desktop-chrome";
import { resolveFileDiffToolEditorTarget } from "@/lib/file-tool-navigation";
import { resolveReadFileTargetFromTool } from "@/lib/read-file-tool-navigation";
import { cn } from "@/lib/utils";
import type { EditorFileTarget } from "@/lib/workspace-editor-navigation";
import type { ToolBlockSnapshot } from "@/types";

export function MoveToBackgroundButton({
  toolCallId,
  onMoveToBackground,
  showShortcut,
}: {
  toolCallId: string;
  onMoveToBackground: (toolCallId: string) => void;
  showShortcut: boolean;
}) {
  const { t } = useTranslation();
  const darwin = desktopShellPlatform() === "darwin";
  return (
    <Tooltip delayDuration={300} disableHoverableContent>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          shape="pill"
          className="shrink-0 shadow-none [&_svg]:size-3"
          aria-label={t("tool.moveToBackground")}
          onClick={(event) => {
            event.stopPropagation();
            onMoveToBackground(toolCallId);
          }}
        >
          <SquareArrowOutUpRight className="size-3" strokeWidth={1.75} aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        <span>{t("tool.moveToBackground")}</span>
        {showShortcut ? (
          <KbdGroup>
            {darwin ? (
              <Kbd>
                <Command className="size-3" strokeWidth={1.75} aria-hidden />
              </Kbd>
            ) : (
              <Kbd>Ctrl</Kbd>
            )}
            <Kbd>B</Kbd>
          </KbdGroup>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

const summaryClass = "text-[13px] leading-relaxed text-muted-foreground";

const toolCallDetailScrollAreaClass =
  "w-full rounded-md border border-border/20 bg-muted/15 pr-2 [&>[data-radix-scroll-area-viewport]]:max-h-96 [&>[data-radix-scroll-area-viewport]]:overscroll-contain";

const toolCallDetailPreClass =
  "whitespace-pre-wrap break-words p-2 font-mono text-xs leading-relaxed text-muted-foreground";

function ToolCallDetailScrollPre({ children }: { children: string }) {
  return (
    <ScrollArea
      type="hover"
      scrollHideDelay={450}
      className={toolCallDetailScrollAreaClass}
      onWheel={(event) => {
        event.stopPropagation();
      }}
    >
      <pre data-spirit-selectable="text" className={toolCallDetailPreClass}>
        {children}
      </pre>
    </ScrollArea>
  );
}

export type ToolSummaryDetailTone = "default" | "shell-command" | "single-line";

export type ToolSummaryStatusSuffixTone = "filename-detail" | "failed-status";

const statusSuffixToneClass: Record<ToolSummaryStatusSuffixTone, string> = {
  "filename-detail": toolCardFileNameDetailClass,
  "failed-status": toolCardFailedStatusClass,
};

/**
 * Short tool-card summary grayscale: primary 100% + secondary hint level (`--foreground-subtle`);
 * shell commands additionally keep the lighter {@link toolCardFileNameDetailClass}.
 */
const summaryDetailToneClass: Record<ToolSummaryDetailTone, string> = {
  default: "text-foreground-subtle",
  "single-line": "text-foreground-subtle",
  "shell-command": toolCardFileNameDetailClass,
};

export type ToolSummaryResultDetailTone = "default" | "failed";

/** Result segment (e.g. diagnostics outcome) sits below detail in the grayscale hierarchy. */
const summaryResultDetailToneClass: Record<ToolSummaryResultDetailTone, string> = {
  default: toolCardFileNameDetailClass,
  failed: toolCardFailedStatusClass,
};

export function ToolCallSummaryRow({
  tool,
  headline,
  detail,
  resultDetail,
  resultDetailTone,
  shellSummary,
  shimmerActive = false,
  detailTone = "default",
  hideLineDelta = false,
  hideLspBadge = false,
}: {
  tool: ToolBlockSnapshot;
  headline: string;
  detail?: string;
  resultDetail?: string;
  resultDetailTone?: ToolSummaryResultDetailTone;
  shellSummary?: ShellToolSummaryParts;
  shimmerActive?: boolean;
  detailTone?: ToolSummaryDetailTone;
  hideLineDelta?: boolean;
  hideLspBadge?: boolean;
}) {
  const { t } = useTranslation();
  const editLineDelta = useMemo(() => resolveToolLineDeltaForDisplay(tool), [tool]);
  const statusSuffix =
    tool.phase === "failed" && !tool.taskNotification ? t("settings.failed") : undefined;
  const statusSuffixTone: ToolSummaryStatusSuffixTone | undefined = statusSuffix
    ? shellSummary
      ? "failed-status"
      : "filename-detail"
    : undefined;

  const truncateSummary = detailTone !== "default";

  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-2",
        !truncateSummary && "flex-wrap items-baseline",
      )}
    >
      <span className={cn("min-w-0", truncateSummary ? "flex-1 overflow-hidden" : undefined)}>
        <MinimalToolSummary
          headline={headline}
          detail={detail}
          detailNode={tool.toolName === "delay" ? <DelayToolDuration tool={tool} /> : undefined}
          resultDetail={resultDetail}
          resultDetailTone={resultDetailTone}
          shellSummary={shellSummary}
          shimmerActive={shimmerActive}
          detailTone={detailTone}
          statusSuffix={statusSuffix}
          statusSuffixTone={statusSuffixTone}
        />
      </span>
      {editLineDelta && !hideLineDelta ? (
        <span className="shrink-0">
          <EditFileLineDeltaBadge delta={editLineDelta} />
        </span>
      ) : null}
      {!hideLspBadge && shouldShowLspDiagnosticsOnToolCard(tool) ? (
        <span className="shrink-0">
          <FileToolLspDiagnosticsBadge diagnostics={tool.lspWriteDiagnostics} />
        </span>
      ) : null}
    </span>
  );
}

export function MinimalToolSummary({
  headline,
  detail,
  detailNode,
  resultDetail,
  resultDetailTone = "default",
  shellSummary,
  shimmerActive = false,
  detailTone = "default",
  statusSuffix,
  statusSuffixTone = "filename-detail",
}: {
  headline: string;
  detail?: string;
  detailNode?: ReactNode;
  resultDetail?: string;
  resultDetailTone?: ToolSummaryResultDetailTone;
  shellSummary?: ShellToolSummaryParts;
  shimmerActive?: boolean;
  detailTone?: ToolSummaryDetailTone;
  statusSuffix?: string;
  statusSuffixTone?: ToolSummaryStatusSuffixTone;
}) {
  const shimmerClass = shimmerActive
    ? "spirit-thinking-shimmer-text font-normal tracking-wide"
    : summaryClass;
  const truncateSummary = detailTone !== "default";

  return (
    <span
      className={cn(
        "min-w-0 text-[13px] leading-relaxed",
        truncateSummary ? cn("block truncate", toolCardFileNameDetailClass) : "break-words",
      )}
    >
      {shellSummary ? (
        <>
          <span className={shimmerClass}>{shellSummary.verb}</span>{" "}
          <span className="text-foreground-subtle">{shellSummary.reason}</span>
        </>
      ) : (
        <span className={shimmerClass}>{headline}</span>
      )}
      {(detailNode ?? detail) ? (
        <>
          {" "}
          <span className={summaryDetailToneClass[detailTone]}>{detailNode ?? detail}</span>
        </>
      ) : null}
      {resultDetail ? (
        <>
          {" "}
          <span className={summaryResultDetailToneClass[resultDetailTone]}>{resultDetail}</span>
        </>
      ) : null}
      {statusSuffix ? (
        <>
          {" "}
          <span className={statusSuffixToneClass[statusSuffixTone]}>{statusSuffix}</span>
        </>
      ) : null}
    </span>
  );
}

function ProviderToolExpandedBody({
  tool,
  shimmerActive,
}: {
  tool: ToolBlockSnapshot;
  shimmerActive: boolean;
}) {
  const { t } = useTranslation();
  const input = tool.argsExcerpt?.trim() ?? "";
  const output = tool.outputExcerpt?.trim() ?? "";

  return (
    <div className="space-y-3">
      {input ? (
        <div className="space-y-1">
          <p className="text-[10px] font-normal tracking-wide text-muted-foreground/70">
            {t("tool.input")}
          </p>
          <ToolCallDetailScrollPre>{input}</ToolCallDetailScrollPre>
        </div>
      ) : null}
      {output ? (
        <div className="space-y-1">
          <p className="text-[10px] font-normal tracking-wide text-muted-foreground/70">
            {t("tool.output")}
          </p>
          <ToolCallDetailScrollPre>{output}</ToolCallDetailScrollPre>
        </div>
      ) : shimmerActive ? (
        <p className="text-[13px] leading-relaxed text-muted-foreground/70 spirit-thinking-shimmer-text">
          Waiting for output…
        </p>
      ) : null}
    </div>
  );
}

function GenericToolExpandedBody({
  tool,
  onMoveToBackground,
  moveBackgroundShortcutEligible,
}: {
  tool: ToolBlockSnapshot;
  onMoveToBackground?: (toolCallId: string) => void;
  moveBackgroundShortcutEligible?: boolean;
}) {
  const { t } = useTranslation();
  const mcpInputJson = useMemo(
    () => resolveLazyMcpToolCallInputJson(tool.argsExcerpt),
    [tool.argsExcerpt],
  );
  const todoSnapshotTodos = useMemo(
    () =>
      tool.toolName === "todo_write" || tool.toolName === "todo_list"
        ? resolveTodoToolSnapshotTodos(tool)
        : undefined,
    [tool],
  );
  const askQuestionsGroups = useMemo(
    () => (tool.toolName === "ask_questions" ? resolveAskQuestionsAnswerGroups(tool) : undefined),
    [tool],
  );
  const detailLines = genericExpandableDetailLines(tool);
  const showArgsExcerpt =
    tool.phase === "preview" && Boolean(tool.argsExcerpt?.trim()) && !tool.outputExcerpt?.trim();

  // ask_questions: Q/A groups resolved to readable titles and option labels; answers join with
  // the locale's official list conjunction (Intl.ListFormat → "、"/", "/…).
  if (askQuestionsGroups) {
    return (
      <div className="space-y-2">
        <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2">
          <AskQuestionsAnswerGroups groups={askQuestionsGroups} />
        </div>
        {detailLines.length > 0 ? (
          <ul className="list-disc space-y-0.5 pl-3.5 text-[13px] leading-relaxed text-muted-foreground">
            {detailLines.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  // todo_write / todo_list: the list as of this call (never the live store), rendered with the
  // same rows as the composer todo card; unparseable (still-streaming) payloads keep the raw view.
  if (todoSnapshotTodos && todoSnapshotTodos.length > 0) {
    return (
      <div className="space-y-2">
        <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2">
          <TodoItemsList items={todoSnapshotTodos} />
        </div>
        {detailLines.length > 0 ? (
          <ul className="list-disc space-y-0.5 pl-3.5 text-[13px] leading-relaxed text-muted-foreground">
            {detailLines.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  // MCP tool_call: the model's arguments get their own Shiki-highlighted Input card above the
  // Output (mirroring the Shell Input/Output reading order); both keep the muted detail chrome.
  if (mcpInputJson !== undefined) {
    return (
      <div className="space-y-2">
        <div className="space-y-1">
          <p className="text-[10px] font-normal tracking-wide text-muted-foreground/70">
            {t("tool.input")}
          </p>
          <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2">
            <JsonToolArgumentsHighlight argumentsJson={mcpInputJson} />
          </div>
        </div>
        {tool.outputExcerpt ? (
          <div className="space-y-1">
            <p className="text-[10px] font-normal tracking-wide text-muted-foreground/70">
              {t("tool.output")}
            </p>
            <pre
              data-spirit-selectable="text"
              className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
            >
              {tool.outputExcerpt}
            </pre>
          </div>
        ) : null}
        {detailLines.length > 0 ? (
          <ul className="list-disc space-y-0.5 pl-3.5 text-[13px] leading-relaxed text-muted-foreground">
            {detailLines.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  const moveBackgroundButton = onMoveToBackground ? (
    <MoveToBackgroundButton
      toolCallId={tool.toolCallId ?? ""}
      onMoveToBackground={onMoveToBackground}
      showShortcut={moveBackgroundShortcutEligible === true}
    />
  ) : null;

  return (
    <div className="space-y-2">
      {moveBackgroundButton}
      {tool.outputExcerpt ? (
        <pre
          data-spirit-selectable="text"
          className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.outputExcerpt}
        </pre>
      ) : null}
      {detailLines.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-3.5 text-[13px] leading-relaxed text-muted-foreground">
          {detailLines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}
      {showArgsExcerpt ? (
        <pre
          data-spirit-selectable="text"
          className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.argsExcerpt}
        </pre>
      ) : null}
    </div>
  );
}

function FileToolDiffScrollView({
  diff,
  followTail,
}: {
  diff: FileToolDiffSource;
  followTail: boolean;
}) {
  const lines = useMemo(
    () => buildToolCallDiffLines(diff.original, diff.modified),
    [diff.original, diff.modified],
  );

  if (lines.length === 0) {
    return (
      <pre
        data-spirit-selectable="text"
        className="overflow-x-auto whitespace-pre rounded-md border border-border/20 bg-background p-2 font-mono text-xs leading-relaxed text-muted-foreground"
      >
        {diff.modified || diff.original}
      </pre>
    );
  }

  // Same chrome as the other tool-detail panels (Shell detail): muted translucent fill, no
  // fixed height, no reserved scrollbar gutter.
  return (
    <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15">
      <DiffCodeScrollView
        lines={lines}
        languageId={diff.languageId}
        followTail={followTail}
        relativePath={diff.relativePath}
      />
    </div>
  );
}

function FileToolDiffExpandedBody({ tool, open }: { tool: ToolBlockSnapshot; open: boolean }) {
  const { t } = useTranslation();
  const diffHost = useToolCallDiffHost();
  const readWorkspaceTextFile = diffHost?.readWorkspaceTextFile;
  const diffMounted = useCollapsibleChildMount(open);
  const [cachedDiff, setCachedDiff] = useState<FileToolDiffSource | null>(null);
  const [planBaselineText, setPlanBaselineText] = useState<string | undefined>();

  const planRelativePath = useMemo(() => {
    if (!open || tool.toolName !== "create_plan") {
      return undefined;
    }
    return resolvePlanRelativePath(tool, open ? tool.streamingArgumentsJson : undefined);
  }, [open, tool]);
  const [baselinePath, setBaselinePath] = useState(planRelativePath);
  if (baselinePath !== planRelativePath) {
    setBaselinePath(planRelativePath);
    setPlanBaselineText(undefined);
  }

  useEffect(() => {
    if (!open || !planRelativePath || !readWorkspaceTextFile) {
      return;
    }
    let cancelled = false;
    void readWorkspaceTextFile(planRelativePath, { optional: true })
      .then((result) => {
        if (!cancelled) {
          setPlanBaselineText(result.text);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPlanBaselineText(undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [readWorkspaceTextFile, open, planRelativePath]);

  const diffResult = useMemo(
    () =>
      resolveFileToolDiffSource(tool, {
        open,
        workspaceRoot: diffHost?.workspaceRoot,
        planBaselineText,
      }),
    [open, tool, diffHost?.workspaceRoot, planBaselineText],
  );

  if (diffResult && typeof diffResult === "object") {
    if (cachedDiff !== diffResult) {
      setCachedDiff(diffResult);
    }
  }

  const displayDiff =
    diffResult && typeof diffResult === "object" ? diffResult : diffMounted ? cachedDiff : null;

  if (!diffMounted) {
    return null;
  }

  if (diffResult === "truncated") {
    return (
      <div className="space-y-2">
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {t("tool.diffArgsTruncated")}
        </p>
        <GenericToolExpandedBody tool={tool} />
      </div>
    );
  }

  if (diffResult === "too-large") {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {t("tool.diffFileTooLarge")}
      </p>
    );
  }

  if (displayDiff) {
    return (
      <FileToolDiffScrollView diff={displayDiff} followTail={open && tool.phase === "preview"} />
    );
  }

  return <GenericToolExpandedBody tool={tool} />;
}

function ShellToolExpandedBody({
  tool,
  command,
  onAbortShell,
  onMoveToBackground,
  moveBackgroundShortcutEligible,
  open,
}: {
  tool: ToolBlockSnapshot;
  command: string | undefined;
  onAbortShell?: (toolCallId: string) => void;
  onMoveToBackground?: (toolCallId: string) => void;
  moveBackgroundShortcutEligible?: boolean;
  open: boolean;
}) {
  const { t } = useTranslation();
  const readHostTextFile = useToolCallDiffHost()?.readHostTextFile;
  const task = tool.backgroundTask;
  const outputPath = task?.outputPath;
  const taskRunning = task !== undefined && task.endedAtUnixMs === undefined;
  const followTail = task ? taskRunning : tool.phase === "running";
  const [savedOutput, setSavedOutput] = useState<{ path: string; text: string }>();
  const [outputError, setOutputError] = useState<string>();
  useEffect(() => {
    if (!open || !outputPath || !readHostTextFile) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const result = await readHostTextFile(outputPath);
        if (cancelled) return;
        setSavedOutput({ path: outputPath, text: result.text });
        setOutputError(undefined);
      } catch (error) {
        if (cancelled) return;
        setOutputError(error instanceof Error ? error.message : String(error));
        return;
      }
      if (!cancelled && taskRunning) timer = setTimeout(read, 1_000);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, outputPath, readHostTextFile, taskRunning]);
  const shellOutput = useMemo(() => {
    if (task) {
      if (savedOutput?.path === task.outputPath) {
        return {
          text: savedOutput.text.slice(-512 * 1024),
          truncated: savedOutput.text.length > 512 * 1024,
        };
      }
      return tool.backgroundTaskOutput ?? null;
    }
    const parsed = parseShellToolResult(tool.outputExcerpt);
    if (parsed) {
      return { text: parsed.output, truncated: parsed.truncated === true };
    }
    const raw = tool.outputExcerpt?.trim();
    return raw ? { text: raw, truncated: false } : null;
  }, [tool.outputExcerpt, task, tool.backgroundTaskOutput, savedOutput]);
  const detailLines = shellToolExpandableDetailLines(tool, command);
  const showArgsExcerpt = !command && Boolean(tool.argsExcerpt?.trim());

  const commandLine = command?.trim();
  const toolCallId = tool.toolCallId?.trim() ?? "";
  const showTerminateButton =
    tool.phase === "running" && toolCallId.length > 0 && Boolean(onAbortShell);
  const showShellPanel = Boolean(commandLine || shellOutput);
  const displayedOutputError =
    outputError ??
    (savedOutput?.path === outputPath ? undefined : tool.taskNotification?.outputError);

  return (
    <div className="space-y-2">
      {displayedOutputError ? (
        <p role="status" className="text-[13px] text-destructive">
          {t("tool.backgroundOutputUnavailable", {
            error: displayedOutputError,
          })}
        </p>
      ) : null}
      {showShellPanel ? (
        <div className="space-y-1">
          <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2 text-xs leading-relaxed text-muted-foreground">
            {commandLine ? (
              <div className="flex items-start gap-2">
                <ShellToolCommandHighlight command={commandLine} />
                {onMoveToBackground ? (
                  <MoveToBackgroundButton
                    toolCallId={toolCallId}
                    onMoveToBackground={onMoveToBackground}
                    showShortcut={moveBackgroundShortcutEligible === true}
                  />
                ) : null}
                {showTerminateButton ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    shape="pill"
                    className={cn("shrink-0 shadow-none [&_svg]:size-3", instantHoverMotionClass)}
                    title={t("tool.shellTerminate")}
                    aria-label={t("tool.shellTerminate")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onAbortShell?.(toolCallId);
                    }}
                  >
                    <Square className="size-3" strokeWidth={2.4} aria-hidden />
                  </Button>
                ) : null}
              </div>
            ) : null}
            {shellOutput ? (
              <div className={commandLine ? "mt-2" : undefined}>
                {shellOutput.text.length > 0 ? (
                  <ShellToolXtermOutput text={shellOutput.text} followTail={followTail} />
                ) : (
                  <p className="text-muted-foreground/70">{t("tool.shellOutputEmpty")}</p>
                )}
              </div>
            ) : null}
          </div>
          {shellOutput?.truncated ? (
            <p className="text-[13px] leading-relaxed text-muted-foreground/70">
              {t("tool.shellOutputTruncated")}
            </p>
          ) : null}
        </div>
      ) : null}
      {detailLines.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-3.5 text-[13px] leading-relaxed text-muted-foreground">
          {detailLines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}
      {showArgsExcerpt ? (
        <pre
          data-spirit-selectable="text"
          className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.argsExcerpt}
        </pre>
      ) : null}
    </div>
  );
}

export function ExecuteToolExpandedBody({
  tool,
  code,
  onMoveToBackground,
  moveBackgroundShortcutEligible,
  open,
}: {
  tool: ToolBlockSnapshot;
  code: string | undefined;
  onMoveToBackground?: (toolCallId: string) => void;
  moveBackgroundShortcutEligible?: boolean;
  open: boolean;
}) {
  const { t } = useTranslation();
  const readHostTextFile = useToolCallDiffHost()?.readHostTextFile;
  const task = tool.backgroundTask;
  const outputPath = task?.outputPath;
  const taskRunning = task !== undefined && task.endedAtUnixMs === undefined;
  const [savedOutput, setSavedOutput] = useState<{ path: string; text: string }>();
  const [outputError, setOutputError] = useState<string>();

  useEffect(() => {
    if (!open || !outputPath || !readHostTextFile) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const result = await readHostTextFile(outputPath);
        if (cancelled) return;
        setSavedOutput({ path: outputPath, text: result.text });
        setOutputError(undefined);
      } catch (error) {
        if (cancelled) return;
        setOutputError(error instanceof Error ? error.message : String(error));
        return;
      }
      if (!cancelled && taskRunning) timer = setTimeout(read, 1_000);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, outputPath, readHostTextFile, taskRunning]);

  const executeOutput = useMemo(() => {
    if (task) {
      if (savedOutput?.path === task.outputPath) {
        return {
          text: savedOutput.text.slice(-512 * 1024),
          truncated: savedOutput.text.length > 512 * 1024,
        };
      }
      return tool.backgroundTaskOutput ?? null;
    }
    const raw = tool.outputExcerpt?.trim();
    return raw ? { text: raw, truncated: false } : null;
  }, [tool.outputExcerpt, task, tool.backgroundTaskOutput, savedOutput]);

  const codeSource = code?.trim();
  const toolCallId = tool.toolCallId?.trim() ?? "";
  const showPanel = Boolean(codeSource || executeOutput);
  const displayedOutputError =
    outputError ??
    (savedOutput?.path === outputPath ? undefined : tool.taskNotification?.outputError);

  return (
    <div className="space-y-2">
      {displayedOutputError ? (
        <p role="status" className="text-[13px] text-destructive">
          {t("tool.backgroundOutputUnavailable", {
            error: displayedOutputError,
          })}
        </p>
      ) : null}
      {showPanel ? (
        <div className="space-y-1">
          <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2 text-xs leading-relaxed text-muted-foreground">
            {codeSource ? (
              <div className="flex items-start gap-2">
                <ExecuteToolCodeHighlight code={codeSource} />
                {onMoveToBackground ? (
                  <MoveToBackgroundButton
                    toolCallId={toolCallId}
                    onMoveToBackground={onMoveToBackground}
                    showShortcut={moveBackgroundShortcutEligible === true}
                  />
                ) : null}
              </div>
            ) : null}
            {executeOutput ? (
              <div className={codeSource ? "mt-2 border-t border-border/20 pt-2" : undefined}>
                {executeOutput.text.length > 0 ? (
                  <ScrollArea className="max-h-96">
                    <pre
                      data-spirit-selectable="text"
                      className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground"
                    >
                      {executeOutput.text}
                    </pre>
                  </ScrollArea>
                ) : (
                  <p className="text-muted-foreground/70">{t("tool.executeOutputEmpty")}</p>
                )}
              </div>
            ) : null}
          </div>
          {executeOutput?.truncated ? (
            <p className="text-[13px] leading-relaxed text-muted-foreground/70">
              {t("tool.executeOutputTruncated")}
            </p>
          ) : null}
        </div>
      ) : null}
      {!codeSource && tool.argsExcerpt?.trim() ? (
        <pre
          data-spirit-selectable="text"
          className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.argsExcerpt}
        </pre>
      ) : null}
    </div>
  );
}

export function MinimalToolCallCard({
  tool,
  workspaceRoot = "",
  onOpenSubagentViewer,
  onOpenReadFile,
  onOpenPlan,
  onAbortShell,
  onMoveToBackground,
  moveBackgroundShortcutEligible,
}: {
  tool: ToolBlockSnapshot;
  workspaceRoot?: string;
  onOpenSubagentViewer?: (toolCallId: string) => void;
  onOpenReadFile?: (target: EditorFileTarget) => void;
  onOpenPlan?: () => void;
  onAbortShell?: (toolCallId: string) => void;
  onMoveToBackground?: (toolCallId: string) => void;
  moveBackgroundShortcutEligible?: boolean;
}) {
  const summary = getToolCallSummaryParts(tool);
  const shimmerActive = toolCallPhaseShowsShimmer(tool.phase);
  const isShell = tool.toolName === "shell";
  const isExecute = tool.toolName === "execute";
  const isSubagent = tool.toolName === "subagent";
  const subagentToolCallId = tool.backgroundTask?.toolCallId ?? tool.toolCallId?.trim() ?? "";
  const canOpenSubagentViewer = Boolean(isSubagent && onOpenSubagentViewer && subagentToolCallId);
  const readFileTarget = useMemo(
    () =>
      tool.toolName === "read_file" ? resolveReadFileTargetFromTool(tool, workspaceRoot) : null,
    [tool, workspaceRoot],
  );
  const canOpenReadFile = Boolean(readFileTarget && onOpenReadFile);
  const isFileDiffNavTool =
    tool.toolName === "create_file" ||
    tool.toolName === "edit_file" ||
    tool.toolName === "create_plan";
  const fileDiffEditorTarget = useMemo(
    () =>
      tool.toolName === "create_file" || tool.toolName === "edit_file"
        ? resolveFileDiffToolEditorTarget(tool, workspaceRoot)
        : null,
    [tool, workspaceRoot],
  );
  const canOpenFileDiffNav = Boolean(
    !shimmerActive &&
    isFileDiffNavTool &&
    ((tool.toolName === "create_plan" && onOpenPlan) || (fileDiffEditorTarget && onOpenReadFile)),
  );
  const editLineDelta = useMemo(() => resolveToolLineDeltaForDisplay(tool), [tool]);
  const isFileDiff = isFileDiffTool(tool.toolName);
  const isProviderToolCard =
    isResponsesBuiltInToolCard(tool.toolName) || Boolean(tool.providerToolLabel?.trim());
  const shellCommand = useMemo(
    () => (isShell ? resolveShellToolExpandedCommand(tool) : undefined),
    [isShell, tool],
  );
  const executeCode = useMemo(
    () => (isExecute ? parseExecuteToolCode(tool) : undefined),
    [isExecute, tool],
  );
  const expandable = toolHasExpandableContent(tool);
  const moveToBackground =
    (isShell || isSubagent || isExecute) &&
    !tool.backgroundTask &&
    !tool.taskNotification &&
    tool.phase === "running" &&
    tool.toolCallId?.trim()
      ? onMoveToBackground
      : undefined;
  const [open, setOpen] = useState(false);
  const showLspHover = shouldShowLspDiagnosticsOnToolCard(tool);
  const lspHoverItemId = tool.toolCallId ?? tool.toolName;
  const lspDiagnostics = showLspHover ? tool.lspWriteDiagnostics : undefined;

  const summaryRow = (
    <ToolCallSummaryRow
      tool={tool}
      headline={summary.headline}
      detail={summary.detail}
      resultDetail={summary.resultDetail}
      resultDetailTone={summary.resultDetailTone}
      shellSummary={summary.shellSummary}
      shimmerActive={shimmerActive}
      detailTone={
        isShell || isExecute ? "shell-command" : tool.taskNotification ? "single-line" : "default"
      }
      hideLineDelta={canOpenFileDiffNav}
      hideLspBadge={canOpenFileDiffNav}
    />
  );

  const fileDiffNavLspBadge =
    canOpenFileDiffNav && shouldShowLspDiagnosticsOnToolCard(tool) ? (
      <span className="shrink-0">
        <FileToolLspDiagnosticsBadge diagnostics={tool.lspWriteDiagnostics} />
      </span>
    ) : null;

  const toggleFileDiffExpand = (event?: { stopPropagation: () => void }) => {
    event?.stopPropagation();
    setOpen((value) => !value);
  };

  const expandChevronButton = (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? "Collapse tool details" : "Expand tool details"}
      onClick={(event) => toggleFileDiffExpand(event)}
      className={cn(
        "shrink-0 outline-none",
        "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
    >
      <ChevronRight
        className={cn(
          "size-3 text-muted-foreground/55 transition-all duration-150",
          "opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100",
          open && "rotate-90",
        )}
        aria-hidden
        strokeWidth={1.75}
      />
    </button>
  );

  if (!expandable) {
    const plainSummaryClass = cn(
      shimmerActive ? undefined : summaryClass,
      (isShell || isExecute) && "min-w-0 overflow-hidden",
    );
    const plainCard =
      canOpenSubagentViewer || canOpenReadFile ? (
        <button
          type="button"
          onClick={() => {
            if (canOpenSubagentViewer) {
              onOpenSubagentViewer?.(subagentToolCallId);
              return;
            }
            if (readFileTarget) {
              onOpenReadFile?.(readFileTarget);
            }
          }}
          className={cn(
            "w-full min-w-0 overflow-hidden text-left outline-none",
            "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
            clickableToolCardTriggerClass,
          )}
        >
          <p className={plainSummaryClass}>{summaryRow}</p>
        </button>
      ) : (
        <p className={plainSummaryClass}>{summaryRow}</p>
      );
    if (!lspDiagnostics) {
      return plainCard;
    }
    return (
      <FileToolLspDiagnosticsHover itemId={lspHoverItemId} diagnostics={lspDiagnostics}>
        <FileToolLspDiagnosticsHoverTrigger itemId={lspHoverItemId} diagnostics={lspDiagnostics}>
          {plainCard}
        </FileToolLspDiagnosticsHoverTrigger>
      </FileToolLspDiagnosticsHover>
    );
  }

  const expandedBody = (
    <div className="pt-1.5">
      {isShell ? (
        <ShellToolExpandedBody
          tool={tool}
          command={shellCommand}
          onAbortShell={onAbortShell}
          onMoveToBackground={moveToBackground}
          moveBackgroundShortcutEligible={moveBackgroundShortcutEligible}
          open={open}
        />
      ) : isExecute ? (
        <ExecuteToolExpandedBody
          tool={tool}
          code={executeCode}
          onMoveToBackground={moveToBackground}
          moveBackgroundShortcutEligible={moveBackgroundShortcutEligible}
          open={open}
        />
      ) : isFileDiff ? (
        <FileToolDiffExpandedBody tool={tool} open={open} />
      ) : isProviderToolCard ? (
        <ProviderToolExpandedBody tool={tool} shimmerActive={shimmerActive} />
      ) : (
        <GenericToolExpandedBody
          tool={tool}
          onMoveToBackground={moveToBackground}
          moveBackgroundShortcutEligible={moveBackgroundShortcutEligible}
        />
      )}
    </div>
  );

  const collapsibleTriggerButton = canOpenSubagentViewer ? (
    <div className="group inline-flex max-w-full min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={() => onOpenSubagentViewer?.(subagentToolCallId)}
        className={cn(
          "min-w-0 overflow-hidden text-left outline-none",
          "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
          clickableToolCardTriggerClass,
        )}
      >
        {summaryRow}
      </button>
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? "Collapse tool details" : "Expand tool details"}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className={cn(
          "shrink-0 outline-none",
          "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
        )}
      >
        <ChevronRight
          className={cn(
            "size-3 text-muted-foreground/55 transition-all duration-150",
            "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
            open && "rotate-90",
          )}
          aria-hidden
          strokeWidth={1.75}
        />
      </button>
    </div>
  ) : canOpenFileDiffNav ? (
    <div className="group flex w-full min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={() => {
          if (tool.toolName === "create_plan") {
            onOpenPlan?.();
            return;
          }
          if (fileDiffEditorTarget) {
            onOpenReadFile?.(fileDiffEditorTarget);
          }
        }}
        className={cn(
          "min-w-0 overflow-hidden text-left outline-none",
          "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
          clickableToolCardTriggerClass,
        )}
      >
        {summaryRow}
      </button>
      {fileDiffNavLspBadge}
      {editLineDelta ? (
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse tool details" : "Expand tool details"}
          onClick={(event) => toggleFileDiffExpand(event)}
          className={cn(
            "shrink-0 outline-none",
            "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
          )}
        >
          <EditFileLineDeltaBadge delta={editLineDelta} />
        </button>
      ) : null}
      {expandChevronButton}
    </div>
  ) : (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      className={cn(
        "group flex w-full min-w-0 items-center gap-1 text-left outline-none",
        "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
    >
      <span className="min-w-0 overflow-hidden">{summaryRow}</span>
      <ChevronRight
        className={cn(
          "size-3 shrink-0 text-muted-foreground/55 transition-all duration-150",
          "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
          open && "rotate-90",
        )}
        aria-hidden
        strokeWidth={1.75}
      />
    </button>
  );

  const collapsibleInner = (
    <AnimatedCollapse open={open} onOpenChange={setOpen} className="min-w-0">
      {lspDiagnostics ? (
        <FileToolLspDiagnosticsHoverTrigger itemId={lspHoverItemId} diagnostics={lspDiagnostics}>
          {collapsibleTriggerButton}
        </FileToolLspDiagnosticsHoverTrigger>
      ) : (
        collapsibleTriggerButton
      )}
      <AnimatedCollapseContent className="min-w-0">{expandedBody}</AnimatedCollapseContent>
    </AnimatedCollapse>
  );

  if (!lspDiagnostics) {
    return collapsibleInner;
  }

  return (
    <FileToolLspDiagnosticsHover itemId={lspHoverItemId} diagnostics={lspDiagnostics}>
      {collapsibleInner}
    </FileToolLspDiagnosticsHover>
  );
}
