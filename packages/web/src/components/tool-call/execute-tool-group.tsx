import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { X } from "@spiritagent/icons/x";
import { Code2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  ExecuteToolExpandedBody,
  MoveToBackgroundButton,
  ToolCallSummaryRow,
} from "@/components/minimal-tool-call-card";
import { useExecuteChildTools } from "@/components/tool-call/execute-child-tools-context";
import { AnimatedCollapse, AnimatedCollapseContent } from "@/components/ui/animated-collapse";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { parseExecuteToolCode } from "@/lib/execute-tool-display";
import {
  executeGroupAwaitsUser,
  executeGroupChildCounts,
  executeGroupFailed,
  executeGroupIsRunning,
  visibleExecuteGroupChildTools,
} from "@/lib/execute-tool-group";
import { formatProcessSummary } from "@/lib/process-summary-format";
import { getToolCallSummaryParts } from "@/lib/tool-call-display";
import { cn } from "@/lib/utils";
import type { ToolBlockSnapshot } from "@/types";

/** Fade used by tool card expand arrows: hidden until the header row is hovered or keyboard-focused. */
const HOVER_REVEAL_CLASS =
  "opacity-0 transition-all duration-150 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100";

const HEADER_BUTTON_CLASS =
  "text-muted-foreground hover:text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-canvas-hover";

/**
 * Code Mode `execute` card rendered as a group of its inner tool calls. The script itself is one
 * toggle away (Code button); an execute without inner calls shows its input/output directly.
 */
export function ExecuteToolGroup({
  tool,
  onMoveToBackground,
  moveBackgroundShortcutEligible,
  renderChildTool,
}: {
  tool: ToolBlockSnapshot;
  onMoveToBackground?: (toolCallId: string) => void;
  moveBackgroundShortcutEligible?: boolean;
  renderChildTool: (child: ToolBlockSnapshot) => ReactNode;
}) {
  const { t } = useTranslation();
  const childTools = useExecuteChildTools(tool.toolCallId);
  const visibleChildren = useMemo(() => visibleExecuteGroupChildTools(childTools), [childTools]);
  const hasChildren = visibleChildren.length > 0;
  const running = executeGroupIsRunning(tool);
  const awaitsUser = executeGroupAwaitsUser(visibleChildren);

  const [open, setOpen] = useState(awaitsUser);
  const [codeView, setCodeView] = useState(false);
  // An inner approval or question opens the group; it closes again once answered unless the
  // user took over the expand state in between.
  const [autoOpened, setAutoOpened] = useState(awaitsUser);
  const [previousAwaitsUser, setPreviousAwaitsUser] = useState(awaitsUser);
  if (previousAwaitsUser !== awaitsUser) {
    setPreviousAwaitsUser(awaitsUser);
    if (awaitsUser) {
      if (!open || codeView) {
        setAutoOpened(true);
        setOpen(true);
        setCodeView(false);
      }
    } else if (autoOpened) {
      setAutoOpened(false);
      setOpen(false);
    }
  }

  const setOpenByUser = (next: boolean) => {
    setAutoOpened(false);
    setOpen(next);
  };

  const summary = getToolCallSummaryParts(tool);
  const childSummary = useMemo(() => {
    if (!hasChildren) return undefined;
    const { counts, order } = executeGroupChildCounts(visibleChildren);
    return formatProcessSummary(t, counts, undefined, order);
  }, [hasChildren, visibleChildren, t]);
  const code = useMemo(() => parseExecuteToolCode(tool), [tool]);

  const toolCallId = tool.toolCallId?.trim() ?? "";
  const moveToBackground =
    onMoveToBackground && toolCallId && !tool.backgroundTask && tool.phase === "running"
      ? onMoveToBackground
      : undefined;
  const showCode = !hasChildren || codeView;

  const codeLabel = codeView ? t("tool.executeShowToolCalls") : t("tool.executeShowCode");

  return (
    <AnimatedCollapse open={open} onOpenChange={setOpenByUser} className="min-w-0">
      <div className="group flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpenByUser(!open)}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1 text-left outline-none",
            "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
          )}
        >
          <span className="min-w-0 overflow-hidden">
            <ToolCallSummaryRow
              tool={executeGroupFailed(tool) ? { ...tool, phase: "failed" } : tool}
              headline={summary.headline}
              detail={childSummary ?? summary.detail}
              shimmerActive={running}
              detailTone={childSummary ? "single-line" : "shell-command"}
            />
          </span>
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-foreground/55",
              HOVER_REVEAL_CLASS,
              open && "rotate-90",
            )}
            aria-hidden
            strokeWidth={1.75}
          />
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          {moveToBackground ? (
            <MoveToBackgroundButton
              toolCallId={toolCallId}
              onMoveToBackground={moveToBackground}
              showShortcut={moveBackgroundShortcutEligible === true}
            />
          ) : null}
          {hasChildren ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className={cn(HEADER_BUTTON_CLASS, HOVER_REVEAL_CLASS)}
                  aria-pressed={codeView}
                  aria-label={codeLabel}
                  onClick={() => {
                    if (codeView) {
                      setCodeView(false);
                      return;
                    }
                    setCodeView(true);
                    setOpenByUser(true);
                  }}
                >
                  {codeView ? (
                    <X className="size-3.5" strokeWidth={1.75} aria-hidden />
                  ) : (
                    <Code2 className="size-3.5" strokeWidth={1.75} aria-hidden />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{codeLabel}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
      <AnimatedCollapseContent className="min-w-0">
        {showCode ? (
          <div className="pt-1.5">
            <ExecuteToolExpandedBody tool={tool} code={code} open={open} />
          </div>
        ) : (
          <div className="space-y-3 pt-3">
            {visibleChildren.map((child, index) => (
              <div key={child.toolCallId ?? `${toolCallId}:${index}`}>{renderChildTool(child)}</div>
            ))}
          </div>
        )}
      </AnimatedCollapseContent>
    </AnimatedCollapse>
  );
}
