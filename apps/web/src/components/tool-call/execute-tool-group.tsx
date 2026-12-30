import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ExecuteToolExpandedBody, ToolCallSummaryRow } from "@/components/minimal-tool-call-card";
import { useExecuteChildTools } from "@/components/tool-call/execute-child-tools-context";
import { TOOL_CARD_EXPAND_CHEVRON_CLASS } from "@/components/tool-call/tool-call-chrome";
import { AnimatedCollapse, AnimatedCollapseContent } from "@spiritagent/ui/animated-collapse";
import {
  executeGroupAwaitsUser,
  executeGroupChildCounts,
  executeGroupFailed,
  executeGroupIsRunning,
  executeToolHasExpandableOutput,
  visibleExecuteGroupChildTools,
} from "@spiritagent/sessions/lib/execute-tool-group";
import { formatProcessSummary } from "@/lib/process-summary-format";
import { getToolCallSummaryParts } from "@/lib/tool-call-display";
import { cn } from "@spiritagent/ui/cn";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

/**
 * An active background task renders its inner tool calls when present, or execution output
 * when no visible inner calls exist.
 */
export function ExecuteToolGroup({
  tool,
  renderChildTool,
}: {
  tool: ToolBlockSnapshot;
  renderChildTool: (child: ToolBlockSnapshot) => ReactNode;
}) {
  const { t } = useTranslation();
  const childTools = useExecuteChildTools(tool.toolCallId);
  const visibleChildren = useMemo(() => visibleExecuteGroupChildTools(childTools), [childTools]);
  const hasChildren = visibleChildren.length > 0;
  const hasOutputPanel = executeToolHasExpandableOutput(tool);
  const expandable = hasChildren || hasOutputPanel;
  const running = executeGroupIsRunning(tool);
  const awaitsUser = executeGroupAwaitsUser(visibleChildren);

  const [open, setOpen] = useState(awaitsUser);
  // An inner approval or question opens the group; it closes again once answered unless the
  // user took over the expand state in between.
  const [autoOpened, setAutoOpened] = useState(awaitsUser);
  const [previousAwaitsUser, setPreviousAwaitsUser] = useState(awaitsUser);
  if (previousAwaitsUser !== awaitsUser) {
    setPreviousAwaitsUser(awaitsUser);
    if (awaitsUser) {
      if (!open) {
        setAutoOpened(true);
        setOpen(true);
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

  const toolCallId = tool.toolCallId?.trim() ?? "";

  const summaryContent = (
    <span className="min-w-0 overflow-hidden">
      <ToolCallSummaryRow
        tool={executeGroupFailed(tool) ? { ...tool, phase: "failed" } : tool}
        headline={childSummary ?? summary.headline}
        shimmerActive={running}
        detailTone="single-line"
      />
    </span>
  );

  return (
    <AnimatedCollapse open={expandable && open} onOpenChange={setOpenByUser} className="min-w-0">
      <div className="group flex min-w-0 items-center gap-2">
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpenByUser(!open)}
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1 text-start outline-none",
              "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring/50",
            )}
          >
            {summaryContent}
            <ChevronRight
              className={cn(TOOL_CARD_EXPAND_CHEVRON_CLASS, open ? "rotate-90" : "rtl:rotate-180")}
              aria-hidden
              strokeWidth={1.75}
            />
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1">{summaryContent}</div>
        )}
      </div>
      {expandable ? (
        <AnimatedCollapseContent className="min-w-0">
          {hasChildren ? (
            <div className="space-y-3 pt-3">
              {visibleChildren.map((child, index) => (
                <div key={child.toolCallId ?? `${toolCallId}:${index}`}>
                  {renderChildTool(child)}
                </div>
              ))}
            </div>
          ) : (
            <div className="pt-1.5">
              <ExecuteToolExpandedBody tool={tool} open={open} />
            </div>
          )}
        </AnimatedCollapseContent>
      ) : null}
    </AnimatedCollapse>
  );
}
