import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Square } from "@spiritagent/icons/square";
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { DelayToolDuration } from "./delay-tool-duration";

import { Command, SquareArrowOutUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useToolCallDiffHost } from "@/components/tool-call-diff-host-context";
import { DiffCodeScrollView } from "@/components/diff-code-scroll-view";
import { EditFileLineDeltaBadge } from "@spiritagent/ui/rendering/edit-file-line-delta-badge";
import { FileToolLspDiagnosticsBadge } from "@/components/file-tool-lsp-diagnostics-badge";
import {
  FileToolLspDiagnosticsHover,
  FileToolLspDiagnosticsHoverTrigger,
} from "@/components/file-tool-lsp-diagnostics-hover";
import {
  JsonToolArgumentsHighlight,
  ShellToolCommandHighlight,
} from "@/components/shell-tool-command-highlight";
import { EXECUTE_TOOL_NAME } from "@/lib/execute-tool-group";
import {
  TOOL_CARD_EXPAND_CHEVRON_CLASS,
  TOOL_CARD_HEADER_BUTTON_CLASS,
} from "@/components/tool-call/tool-call-chrome";
const ShellToolXtermOutput = lazy(() =>
  import("@/components/shell-tool-xterm-output").then((mod) => ({
    default: mod.ShellToolXtermOutput,
  })),
);
import { useCollapsibleChildMount } from "@spiritagent/ui/hooks/use-collapsible-child-mount";
import { TodoItemsList } from "@/components/composer-todo-card";
import { Button } from "@spiritagent/ui/button";
import { Kbd, KbdGroup } from "@spiritagent/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { desktopShellPlatform } from "@/lib/desktop-shell";
import { AnimatedCollapse, AnimatedCollapseContent } from "@spiritagent/ui/animated-collapse";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { buildToolCallDiffLines } from "@spiritagent/ui/rendering/diff-display-lines";
import { resolveToolLineDeltaForDisplay, type EditFileLineDelta } from "@/lib/edit-file-line-delta";
import {
  type FileToolDiffSource,
  isFileDiffTool,
  resolveFileToolDiffSource,
} from "@/lib/file-tool-diff-source";
import {
  genericExpandableDetailLines,
  getToolCallSummaryParts,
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
import { cn } from "@spiritagent/ui/cn";
import type { EditorFileTarget } from "@/lib/workspace-editor-navigation";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

export const MoveToBackgroundButton = memo(function MoveToBackgroundButton({
  toolCallId,
  onMoveToBackground,
  showShortcut,
  className,
}: {
  toolCallId: string;
  onMoveToBackground: (toolCallId: string) => void;
  showShortcut: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const darwin = desktopShellPlatform() === "darwin";
  return (
    <Tooltip delayDuration={300} disableHoverableContent>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          // Keep the 24px icon-xs hit target from inflating 13px single-line process headers
          // (~19.5px) when this button mounts/unmounts as an execute call starts and finishes.
          className={cn(TOOL_CARD_HEADER_BUTTON_CLASS, "-my-1", className)}
          aria-label={t("tool.moveToBackground")}
          onClick={(event) => {
            event.stopPropagation();
            onMoveToBackground(toolCallId);
          }}
        >
          <SquareArrowOutUpRight className="size-3.5" strokeWidth={1.75} aria-hidden />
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
});

const summaryClass = "text-[13px] leading-relaxed text-muted-foreground";

const toolCallDetailScrollAreaClass =
  "w-full rounded-md border border-border/20 bg-muted/15 pe-2 [&>[data-slot=scroll-area-viewport]]:max-h-96 [&>[data-slot=scroll-area-viewport]]:overscroll-contain";

const toolCallDetailPreClass =
  "whitespace-pre-wrap break-words p-2 font-mono text-xs leading-relaxed text-muted-foreground";

function ToolCallDetailScrollPre({ children }: { children: string }) {
  return (
    <ScrollArea
      dir="ltr"
      type="hover"
      scrollHideDelay={450}
      className={toolCallDetailScrollAreaClass}
      onWheel={(event) => {
        event.stopPropagation();
      }}
    >
      <pre dir="ltr" data-spirit-selectable="text" className={toolCallDetailPreClass}>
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

const summaryDetailToneClass: Record<ToolSummaryDetailTone, string> = {
  default: "text-foreground-subtle",
  "single-line": "text-foreground-subtle",
  "shell-command": toolCardFileNameDetailClass,
};

export type ToolSummaryResultDetailTone = "default" | "failed";

const summaryResultDetailToneClass: Record<ToolSummaryResultDetailTone, string> = {
  default: toolCardFileNameDetailClass,
  failed: toolCardFailedStatusClass,
};

export const ToolCallSummaryRow = memo(function ToolCallSummaryRow({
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
  editLineDelta: editLineDeltaProp,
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
  /** Precomputed line delta from parent; omits redundant JSON parsing when supplied. */
  editLineDelta?: EditFileLineDelta | null;
}) {
  const { t } = useTranslation();
  const resolvedEditLineDelta = useMemo(
    () =>
      hideLineDelta || editLineDeltaProp !== undefined
        ? (editLineDeltaProp ?? undefined)
        : resolveToolLineDeltaForDisplay(tool),
    [editLineDeltaProp, hideLineDelta, tool],
  );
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
      {resolvedEditLineDelta && !hideLineDelta ? (
        <span className="shrink-0">
          <EditFileLineDeltaBadge delta={resolvedEditLineDelta} />
        </span>
      ) : null}
      {!hideLspBadge && shouldShowLspDiagnosticsOnToolCard(tool) ? (
        <span className="shrink-0">
          <FileToolLspDiagnosticsBadge diagnostics={tool.lspWriteDiagnostics} />
        </span>
      ) : null}
    </span>
  );
});

export const MinimalToolSummary = memo(function MinimalToolSummary({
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
  const truncateToneClass = statusSuffix
    ? statusSuffixToneClass[statusSuffixTone]
    : resultDetail
      ? summaryResultDetailToneClass[resultDetailTone]
      : (detailNode ?? detail)
        ? summaryDetailToneClass[detailTone]
        : shellSummary
          ? "text-foreground-subtle"
          : "text-muted-foreground";

  return (
    <span
      className={cn(
        "min-w-0 text-[13px] leading-relaxed",
        truncateSummary ? cn("block truncate", truncateToneClass) : "break-words",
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
});

const ProviderToolExpandedBody = memo(function ProviderToolExpandedBody({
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
        <p className="text-[13px] leading-relaxed spirit-thinking-shimmer-text">
          {t("tool.waitingForOutput")}
        </p>
      ) : null}
    </div>
  );
});

const GenericToolExpandedBody = memo(function GenericToolExpandedBody({
  tool,
}: {
  tool: ToolBlockSnapshot;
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
  const detailLines = useMemo(() => genericExpandableDetailLines(tool), [tool]);

  if (askQuestionsGroups) {
    return (
      <div className="space-y-2">
        <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2">
          <AskQuestionsAnswerGroups groups={askQuestionsGroups} />
        </div>
        {detailLines.length > 0 ? (
          <ul className="list-disc space-y-0.5 ps-3.5 text-[13px] leading-relaxed text-muted-foreground">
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
          <ul className="list-disc space-y-0.5 ps-3.5 text-[13px] leading-relaxed text-muted-foreground">
            {detailLines.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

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
              dir="ltr"
              data-spirit-selectable="text"
              className="overflow-x-auto overscroll-x-contain whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
            >
              {tool.outputExcerpt}
            </pre>
          </div>
        ) : null}
        {detailLines.length > 0 ? (
          <ul className="list-disc space-y-0.5 ps-3.5 text-[13px] leading-relaxed text-muted-foreground">
            {detailLines.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {tool.outputExcerpt ? (
        <pre
          dir="ltr"
          data-spirit-selectable="text"
          className="overflow-x-auto overscroll-x-contain whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.outputExcerpt}
        </pre>
      ) : null}
      {detailLines.length > 0 ? (
        <ul className="list-disc space-y-0.5 ps-3.5 text-[13px] leading-relaxed text-muted-foreground">
          {detailLines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
});

const FileToolDiffScrollView = memo(function FileToolDiffScrollView({
  diff,
}: {
  diff: FileToolDiffSource;
}) {
  const lines = useMemo(
    () => buildToolCallDiffLines(diff.original, diff.modified),
    [diff.original, diff.modified],
  );

  if (lines.length === 0) {
    return (
      <pre
        dir="ltr"
        data-spirit-selectable="text"
        className="overflow-x-auto overscroll-x-contain whitespace-pre rounded-md border border-border/20 bg-background p-2 font-mono text-xs leading-relaxed text-muted-foreground"
      >
        {diff.modified || diff.original}
      </pre>
    );
  }

  return (
    <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15">
      <DiffCodeScrollView
        lines={lines}
        languageId={diff.languageId}
        relativePath={diff.relativePath}
      />
    </div>
  );
});

const FileToolDiffExpandedBody = memo(function FileToolDiffExpandedBody({
  tool,
  open,
}: {
  tool: ToolBlockSnapshot;
  open: boolean;
}) {
  const { t } = useTranslation();
  const diffMounted = useCollapsibleChildMount(open);
  const [cachedDiff, setCachedDiff] = useState<FileToolDiffSource | null>(null);

  const diffResult = useMemo(
    () =>
      resolveFileToolDiffSource(tool, {
        open,
      }),
    [open, tool],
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
      <>
        <FileToolDiffScrollView diff={displayDiff} />
        {tool.phase === "failed" && tool.outputExcerpt && <GenericToolExpandedBody tool={tool} />}
      </>
    );
  }

  return <GenericToolExpandedBody tool={tool} />;
});

const ShellToolExpandedBody = memo(function ShellToolExpandedBody({
  tool,
  command,
  onAbortShell,
}: {
  tool: ToolBlockSnapshot;
  command: string | undefined;
  onAbortShell?: (toolCallId: string) => void;
}) {
  const { t } = useTranslation();
  const followTail = tool.phase === "running";
  const shellOutput = useMemo(() => {
    const parsed = parseShellToolResult(tool.outputExcerpt);
    if (parsed) {
      return { text: parsed.output, truncated: parsed.truncated === true };
    }
    const raw = tool.outputExcerpt?.trim();
    return raw ? { text: raw, truncated: false } : null;
  }, [tool.outputExcerpt]);
  const detailLines = useMemo(() => shellToolExpandableDetailLines(tool, command), [command, tool]);
  const showArgsExcerpt = !command && Boolean(tool.argsExcerpt?.trim());

  const commandLine = command?.trim();
  const toolCallId = tool.toolCallId?.trim() ?? "";
  const showTerminateButton =
    tool.phase === "running" && toolCallId.length > 0 && Boolean(onAbortShell);
  const showShellPanel = Boolean(commandLine || shellOutput);

  return (
    <div className="space-y-2">
      {showShellPanel ? (
        <div className="space-y-1">
          <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2 text-xs leading-relaxed text-muted-foreground">
            {commandLine ? (
              <div className="flex items-start gap-2">
                <ShellToolCommandHighlight command={commandLine} />
                {showTerminateButton ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    shape="pill"
                    className={cn("shrink-0 shadow-none", instantHoverMotionClass)}
                    title={t("tool.shellTerminate")}
                    aria-label={t("tool.shellTerminate")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onAbortShell?.(toolCallId);
                    }}
                  >
                    <Square className="size-3.5" strokeWidth={1.75} aria-hidden />
                  </Button>
                ) : null}
              </div>
            ) : null}
            {shellOutput ? (
              <div className={commandLine ? "mt-2" : undefined}>
                {shellOutput.text.length > 0 ? (
                  <Suspense
                    fallback={
                      <pre
                        dir="ltr"
                        data-spirit-selectable="text"
                        className="min-h-24 max-h-96 overflow-hidden whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground"
                      >
                        {shellOutput.text}
                      </pre>
                    }
                  >
                    <ShellToolXtermOutput text={shellOutput.text} followTail={followTail} />
                  </Suspense>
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
        <ul className="list-disc space-y-0.5 ps-3.5 text-[13px] leading-relaxed text-muted-foreground">
          {detailLines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}
      {showArgsExcerpt ? (
        <pre
          dir="ltr"
          data-spirit-selectable="text"
          className="overflow-x-auto overscroll-x-contain whitespace-pre-wrap break-words rounded-md border border-border/20 bg-muted/15 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.argsExcerpt}
        </pre>
      ) : null}
    </div>
  );
});

export const ExecuteToolExpandedBody = memo(function ExecuteToolExpandedBody({
  tool,
  open,
}: {
  tool: ToolBlockSnapshot;
  open: boolean;
}) {
  const { t } = useTranslation();
  const readHostTextFile = useToolCallDiffHost()?.readHostTextFile;
  const task = tool.backgroundTask;
  const outputPath = task?.outputPath;
  const taskRunning = task !== undefined && task.endedAtUnixMs === undefined;
  const [savedOutput, setSavedOutput] = useState<{ path: string; text: string }>();
  const [outputError, setOutputError] = useState<{ path: string; message: string }>();

  useEffect(() => {
    if (!open || !outputPath || !readHostTextFile) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    let lastText: string | undefined;
    const read = async () => {
      let delayMs = 1_000;
      try {
        const result = await readHostTextFile(outputPath);
        if (cancelled) return;
        // Skip scheduling a React update for identical reads, including while
        // the scroll viewport has pending layout updates of its own.
        if (lastText !== result.text || consecutiveErrors > 0) {
          lastText = result.text;
          setSavedOutput({ path: outputPath, text: result.text });
          setOutputError(undefined);
        }
        consecutiveErrors = 0;
      } catch (error) {
        if (cancelled) return;
        consecutiveErrors += 1;
        const message = error instanceof Error ? error.message : String(error);
        setOutputError((prev) =>
          prev?.path === outputPath && prev.message === message
            ? prev
            : { path: outputPath, message },
        );
        delayMs = Math.min(10_000, 1_000 * 2 ** Math.min(consecutiveErrors, 4));
      }
      if (!cancelled && taskRunning) timer = setTimeout(read, delayMs);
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
        const maxChars = 512 * 1024;
        const truncated = savedOutput.text.length > maxChars;
        return {
          text: truncated ? savedOutput.text.slice(-maxChars) : savedOutput.text,
          truncated,
        };
      }
      return tool.backgroundTaskOutput ?? null;
    }
    const raw = tool.outputExcerpt?.trim();
    return raw ? { text: raw, truncated: false } : null;
  }, [tool.outputExcerpt, task, tool.backgroundTaskOutput, savedOutput]);

  const displayedOutputError =
    (outputError && outputError.path === outputPath ? outputError.message : undefined) ??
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
      {executeOutput ? (
        <div className="space-y-1">
          <div className="overflow-hidden rounded-md border border-border/20 bg-muted/15 p-2 text-xs leading-relaxed text-muted-foreground">
            {executeOutput.text.length > 0 ? (
              <ScrollArea
                dir="ltr"
                type="hover"
                scrollHideDelay={450}
                className="pe-2 [&>[data-slot=scroll-area-viewport]]:max-h-96 [&>[data-slot=scroll-area-viewport]]:overscroll-contain"
                onWheel={(event) => {
                  event.stopPropagation();
                }}
              >
                <pre
                  dir="ltr"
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
          {executeOutput.truncated ? (
            <p className="text-[13px] leading-relaxed text-muted-foreground/70">
              {t("tool.executeOutputTruncated")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

export const MinimalToolCallCard = memo(function MinimalToolCallCard({
  tool,
  workspaceRoot = "",
  onOpenSubagentViewer,
  onOpenReadFile,
  onAbortShell,
}: {
  tool: ToolBlockSnapshot;
  workspaceRoot?: string;
  onOpenSubagentViewer?: (toolCallId: string) => void;
  onOpenReadFile?: (target: EditorFileTarget) => void;
  onAbortShell?: (toolCallId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const summary = useMemo(
    () => getToolCallSummaryParts(tool),
    // getToolCallSummaryParts reads global i18n state; re-run on language switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- explicit language invalidation for global i18n helper
    [i18n.language, i18n.resolvedLanguage, tool],
  );
  const shimmerActive = toolCallPhaseShowsShimmer(tool.phase);
  const isShell = tool.toolName === "shell";
  const isExecute = tool.toolName === EXECUTE_TOOL_NAME;
  const isSubagent = tool.toolName === "subagent";
  const subagentToolCallId = tool.toolCallId?.trim() ?? "";
  const canOpenSubagentViewer = Boolean(isSubagent && onOpenSubagentViewer && subagentToolCallId);
  const readFileTarget = useMemo(
    () =>
      tool.toolName === "read_file" ? resolveReadFileTargetFromTool(tool, workspaceRoot) : null,
    [tool, workspaceRoot],
  );
  const canOpenReadFile = Boolean(readFileTarget && onOpenReadFile);
  const fileDiffEditorTarget = useMemo(
    () =>
      tool.toolName === "create_file" || tool.toolName === "edit_file"
        ? resolveFileDiffToolEditorTarget(tool, workspaceRoot)
        : null,
    [tool, workspaceRoot],
  );
  const canOpenFileDiffNav = Boolean(!shimmerActive && fileDiffEditorTarget && onOpenReadFile);
  const editLineDelta = useMemo(() => resolveToolLineDeltaForDisplay(tool), [tool]);
  const isFileDiff = isFileDiffTool(tool.toolName);
  const isProviderToolCard =
    tool.toolName === "external" ||
    (Boolean(tool.toolCardHeadlines) && tool.toolName !== "tool_call");
  const shellCommand = useMemo(
    () => (isShell ? resolveShellToolExpandedCommand(tool) : undefined),
    [isShell, tool],
  );
  const expandable = useMemo(() => toolHasExpandableContent(tool), [tool]);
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
        isShell
          ? summary.shellSummary
            ? "shell-command"
            : "single-line"
          : tool.taskNotification
            ? "single-line"
            : "default"
      }
      hideLineDelta={canOpenFileDiffNav}
      hideLspBadge={canOpenFileDiffNav}
      editLineDelta={editLineDelta ?? null}
    />
  );

  const fileDiffNavLspBadge =
    canOpenFileDiffNav && shouldShowLspDiagnosticsOnToolCard(tool) ? (
      <span className="shrink-0">
        <FileToolLspDiagnosticsBadge diagnostics={tool.lspWriteDiagnostics} />
      </span>
    ) : null;

  const toggleFileDiffExpand = useCallback((event?: { stopPropagation: () => void }) => {
    event?.stopPropagation();
    setOpen((value) => !value);
  }, []);

  const expandedBody = useMemo(
    () =>
      expandable ? (
        <div className="pt-1.5">
          {isShell ? (
            <ShellToolExpandedBody tool={tool} command={shellCommand} onAbortShell={onAbortShell} />
          ) : isExecute ? (
            <ExecuteToolExpandedBody tool={tool} open={open} />
          ) : isFileDiff ? (
            <FileToolDiffExpandedBody tool={tool} open={open} />
          ) : isProviderToolCard ? (
            <ProviderToolExpandedBody tool={tool} shimmerActive={shimmerActive} />
          ) : (
            <GenericToolExpandedBody tool={tool} />
          )}
        </div>
      ) : null,
    [
      expandable,
      isExecute,
      isFileDiff,
      isProviderToolCard,
      isShell,
      onAbortShell,
      open,
      shellCommand,
      shimmerActive,
      tool,
    ],
  );

  const expandChevronButton = (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? t("tool.collapseDetails") : t("tool.expandDetails")}
      onClick={(event) => toggleFileDiffExpand(event)}
      className={cn(
        "shrink-0 outline-none",
        "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
    >
      <ChevronRight
        className={cn(TOOL_CARD_EXPAND_CHEVRON_CLASS, open ? "rotate-90" : "rtl:rotate-180")}
        aria-hidden
        strokeWidth={1.75}
      />
    </button>
  );

  if (!expandable) {
    const plainSummaryClass = cn(
      shimmerActive ? undefined : summaryClass,
      isShell && "min-w-0 overflow-hidden",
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
            "w-full min-w-0 overflow-hidden text-start outline-none",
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

  const collapsibleTriggerButton = canOpenSubagentViewer ? (
    <div className="group inline-flex max-w-full min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={() => onOpenSubagentViewer?.(subagentToolCallId)}
        className={cn(
          "min-w-0 overflow-hidden text-start outline-none",
          "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
          clickableToolCardTriggerClass,
        )}
      >
        {summaryRow}
      </button>
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? t("tool.collapseDetails") : t("tool.expandDetails")}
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
          className={cn(TOOL_CARD_EXPAND_CHEVRON_CLASS, open ? "rotate-90" : "rtl:rotate-180")}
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
          if (fileDiffEditorTarget) {
            onOpenReadFile?.(fileDiffEditorTarget);
          }
        }}
        className={cn(
          "min-w-0 overflow-hidden text-start outline-none",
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
          aria-label={open ? t("tool.collapseDetails") : t("tool.expandDetails")}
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
        "group flex w-full min-w-0 items-center gap-1 text-start outline-none",
        "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
    >
      <span className="min-w-0 overflow-hidden">{summaryRow}</span>
      <ChevronRight
        className={cn(TOOL_CARD_EXPAND_CHEVRON_CLASS, open ? "rotate-90" : "rtl:rotate-180")}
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
});
