import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { elementScroll, useVirtualizer } from "@tanstack/react-virtual";
import { AnimatedCollapse, AnimatedCollapseContent } from "@spiritagent/ui/animated-collapse";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

import { rangeWithQuote, useMeasureConversationRow } from "./conversation-row-virtualization";
import { ProcessGroupTrigger } from "@/components/process-card-collapsible";
import type { ConversationProcessItem } from "@/lib/conversation-process-groups";
import type { WorkedGroup } from "@/lib/conversation-worked-groups";
import {
  conversationRenderItemGapBeforePxAt,
  estimateConversationRenderItemHeight,
} from "@/lib/conversation-virtual-row-size";
import { durationText } from "@/lib/delay-tool-display";

const WORKED_OVERSCAN = 8;

type WorkedRowsProps = {
  group: WorkedGroup;
  messages: readonly ConversationMessageSnapshot[];
  viewport: HTMLElement | null;
  renderRow: (item: ConversationProcessItem) => ReactNode;
  quoteIndex?: number;
};

// A single animated height clips the whole run. Only mount rows near the shared
// conversation viewport, even when a turn contains hundreds of tool batches.
function VirtualWorkedRows({ group, messages, viewport, renderRow, quoteIndex }: WorkedRowsProps) {
  const root = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || !viewport) return;
    const measure = () => {
      setScrollMargin(
        node.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top +
          viewport.scrollTop,
      );
    };
    measure();
    // The outer virtualizer can reposition this group without a React render.
    const observer = new ResizeObserver(measure);
    const list = node.closest('[data-spirit-surface="conversation-list"]');
    if (list) observer.observe(list);
    return () => observer.disconnect();
  }, [viewport]);

  const rows = group.children;
  const getItemKey = useCallback(
    (index: number) => {
      const item = rows[index]!;
      return item.kind === "message" ? item.messageIndex : item.groupId;
    },
    [rows],
  );
  const rangeExtractor = useMemo(() => rangeWithQuote(quoteIndex), [quoteIndex]);
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual owns the measured row positions.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport,
    initialOffset: () => viewport?.scrollTop ?? 0,
    enabled: scrollMargin !== null,
    scrollMargin: scrollMargin ?? 0,
    getItemKey,
    indexAttribute: "data-worked-index",
    estimateSize: (index) => estimateConversationRenderItemHeight(index, rows, messages),
    overscan: WORKED_OVERSCAN,
    // Mounting an expanded row must not scroll the parent viewport.
    scrollToFn: (offset, options, instance) => {
      if (options.adjustments) elementScroll(offset, options, instance);
    },
    rangeExtractor,
  });

  const measureRowElement = useMeasureConversationRow(virtualizer);
  return (
    <div ref={root} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((row) => (
        <div
          key={row.key}
          data-worked-index={row.index}
          ref={measureRowElement}
          className="absolute left-0 top-0 w-full"
          style={{
            transform: `translateY(${row.start - (scrollMargin ?? 0)}px)`,
            paddingTop: conversationRenderItemGapBeforePxAt(row.index, rows, messages),
          }}
        >
          {renderRow(rows[row.index]!)}
        </div>
      ))}
    </div>
  );
}

function WorkedRows(props: WorkedRowsProps) {
  const { group, messages, renderRow } = props;
  // Runs that fit inside the overscan always render in full. Let the browser
  // measure these directly, including any nested tool group animations.
  if (group.children.length > WORKED_OVERSCAN) return <VirtualWorkedRows {...props} />;
  return group.children.map((item, index) => (
    <div
      key={item.kind === "message" ? item.messageIndex : item.groupId}
      data-worked-index={index}
      style={{ paddingTop: conversationRenderItemGapBeforePxAt(index, group.children, messages) }}
    >
      {renderRow(item)}
    </div>
  ));
}

export function WorkedGroupCollapsible({
  expanded,
  onOpenChange,
  ...props
}: WorkedRowsProps & {
  expanded: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const { durationMs } = props.group;
  const duration = useMemo(() => durationText(durationMs / 1000, locale), [durationMs, locale]);
  return (
    <AnimatedCollapse open={expanded} onOpenChange={onOpenChange} className="min-w-0 py-0.5">
      <div className="group flex min-w-0 items-center gap-2">
        <ProcessGroupTrigger expanded={expanded}>
          <span className="min-w-0 truncate text-[13px] font-normal tracking-wide text-muted-foreground">
            {t("process.workedFor", { duration })}
          </span>
        </ProcessGroupTrigger>
      </div>
      <AnimatedCollapseContent className="min-w-0">
        <div className="pt-3">
          <WorkedRows {...props} />
        </div>
      </AnimatedCollapseContent>
    </AnimatedCollapse>
  );
}
