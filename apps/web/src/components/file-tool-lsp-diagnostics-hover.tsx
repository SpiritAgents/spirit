import {
  isValidElement,
  useMemo,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import type { LspWriteDiagnosticsUi } from "@spiritagent/agent-core";

import { stopOverlayScrollPropagation } from "@/lib/desktop-chrome";
import { useIsRtl } from "@/lib/direction";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { cn } from "@spiritagent/ui/cn";

function LspDiagnosticsDetailPanel({ diagnostics }: { diagnostics: LspWriteDiagnosticsUi }) {
  return (
    <div className="space-y-2">
      <p dir="ltr" className="text-[10px] font-normal text-muted-foreground/70">
        {diagnostics.relativePath}
      </p>
      <ul
        className="max-h-64 space-y-1.5 overflow-y-auto overscroll-y-contain text-xs leading-relaxed"
        onWheel={stopOverlayScrollPropagation}
        onTouchMove={stopOverlayScrollPropagation}
      >
        {diagnostics.items.map((item, index) => (
          <li
            key={`${item.severity}:${item.line}:${item.column}:${index}`}
            className="min-w-0 break-words"
          >
            <span
              className={cn(
                "font-mono text-[11px]",
                item.severity === "error"
                  ? "text-red-500 dark:text-red-400"
                  : "text-amber-600 dark:text-amber-500",
              )}
            >
              L{item.line}:{item.column}
            </span>
            <span className="text-muted-foreground">
              {item.source ? ` (${item.source})` : ""}
              {item.code !== undefined ? ` [${String(item.code)}]` : ""}
              {": "}
              {item.message}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function FileToolLspDiagnosticsHoverTrigger({
  itemId,
  children,
}: {
  itemId: string;
  diagnostics: LspWriteDiagnosticsUi;
  children: ReactElement<{
    className?: string;
    tabIndex?: number;
    onPointerEnter?: (event: ReactPointerEvent<HTMLElement>) => void;
    onFocus?: (event: ReactFocusEvent<HTMLElement>) => void;
    onBlur?: (event: ReactFocusEvent<HTMLElement>) => void;
  }>;
}) {
  const switchItem = useMemo(() => ({ id: itemId }), [itemId]);

  if (!isValidElement(children)) {
    return children;
  }

  const needsFocusableTextTrigger =
    (children.type === "p" || children.type === "span") && children.props.tabIndex === undefined;

  return (
    <TooltipTrigger
      asChild
      item={switchItem}
      {...(needsFocusableTextTrigger
        ? {
            tabIndex: 0,
            className: "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          }
        : {})}
    >
      {children}
    </TooltipTrigger>
  );
}

export function FileToolLspDiagnosticsHover({
  diagnostics,
  children,
}: {
  itemId: string;
  diagnostics: LspWriteDiagnosticsUi;
  children: ReactNode;
}) {
  const isRtl = useIsRtl();
  return (
    <Tooltip delayDuration={300}>
      <Tooltip.Zone className="min-w-0">{children}</Tooltip.Zone>
      <TooltipContent
        appearance="detail"
        side={isRtl ? "left" : "right"}
        align="start"
        sideOffset={8}
        collisionPadding={16}
        className="z-[100] w-80 max-w-[min(20rem,calc(100vw-2rem))] p-3"
      >
        <LspDiagnosticsDetailPanel diagnostics={diagnostics} />
      </TooltipContent>
    </Tooltip>
  );
}
