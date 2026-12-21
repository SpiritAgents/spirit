import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  junctionResizeCursor,
  resizeCursor,
  useDragResizeCursor,
} from "@spiritagent/ui/resize-cursor";

import { ConversationPaneDropIndicator } from "@/components/conversation/conversation-pane-drop-indicator";
import { useConversationSplit } from "@/contexts/conversation-split-context";
import {
  clampSplitRatio,
  collectSplitJunctions,
  type SplitJunctionSpec,
  type SplitLayoutNode,
  type SplitLayoutSplitNode,
} from "@/lib/conversation-split-layout";
import {
  useConversationSplitShellDivider,
  syncAllConversationSplitShellDividers,
} from "@/lib/use-conversation-split-shell-divider";
import { cn } from "@spiritagent/ui/cn";
import { computeWindowSplitterNextValue } from "@/lib/window-splitter-keyboard";
import { useIsRtl } from "@/lib/direction";

type ConversationSplitRootProps = {
  useTranslucency: boolean;
  renderPane: (input: {
    paneId: string;
    sessionId: string;
    isFocused: boolean;
    isAnchorPane: boolean;
    isThreadSidebarAnchorPane: boolean;
    useIsolatedPane: boolean;
    splitPaneCount: number;
    onFocusPane: () => void;
    onSideChat: () => void;
    onSplit: () => void;
    onSplitVertical: () => void;
    onClosePane: () => void;
    showClosePane: boolean;
    paneReorderEnabled: boolean;
    onPaneDragStart: (paneId: string) => void;
    onPaneDragLeave: () => void;
    onPaneDrop: (
      targetPaneId: string,
      zone: import("@/lib/conversation-split-layout").PaneDropZone,
    ) => void;
    onSidebarSessionDrop: (
      targetPaneId: string,
      zone: import("@/lib/conversation-split-layout").PaneRepositionZone,
    ) => void;
    paneDropOverlayActive: boolean;
    paneDragSourcePaneId: string | null;
    sidebarSessionDragActive: boolean;
  }) => ReactNode;
};

const MIN_RATIO = clampSplitRatio(0);
const MAX_RATIO = clampSplitRatio(1);

type SplitDomRegistry = Map<string, (ratio: number) => void>;
const SplitDomRegistryContext = createContext<SplitDomRegistry | null>(null);

let pendingShellDividerSyncRafId: number | null = null;
function scheduleSyncAllConversationSplitShellDividers(): void {
  if (pendingShellDividerSyncRafId !== null) {
    return;
  }
  pendingShellDividerSyncRafId = window.requestAnimationFrame(() => {
    pendingShellDividerSyncRafId = null;
    syncAllConversationSplitShellDividers();
  });
}

function splitIdsForJunction(junction: SplitJunctionSpec): string[] {
  return [...new Set([...junction.xSplitIds, ...junction.ySplitIds])];
}

function SplitDivider({
  splitId,
  direction,
  ratio,
  boundsRef,
  highlighted,
  onRatioPreview,
  onRatioCommit,
}: {
  splitId: string;
  direction: "horizontal" | "vertical";
  ratio: number;
  boundsRef: RefObject<HTMLDivElement | null>;
  highlighted: boolean;
  onRatioPreview: (ratio: number) => void;
  onRatioCommit: () => void;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const separatorRef = useRef<HTMLDivElement | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const dragRef = useRef<{
    start: number;
    startRatio: number;
    latestRatio: number;
    moved: boolean;
    pointerId: number;
  } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const isRtl = useIsRtl();
  const dragCursor = useDragResizeCursor();
  const grow = direction === "horizontal" ? (isRtl ? "left" : "right") : "down";
  const orientation = direction === "horizontal" ? "vertical" : "horizontal";
  const lineActive = highlighted || isResizing || isHovered || isFocused;

  useConversationSplitShellDivider(separatorRef, {
    splitId,
    lineOrientation: direction === "horizontal" ? "vertical" : "horizontal",
    boundsRef,
    active: lineActive,
    layoutKey: ratio,
  });

  const cancelPendingDragRaf = useCallback(() => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingDragRaf();
      if (dragRef.current !== null) {
        dragRef.current = null;
        dragCursor.end();
      }
    };
  }, [cancelPendingDragRaf, dragCursor]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      cancelPendingDragRaf();
      const container = containerRef.current?.parentElement;
      if (!container) {
        return;
      }
      dragRef.current = {
        start: direction === "horizontal" ? event.clientX : event.clientY,
        startRatio: ratio,
        latestRatio: ratio,
        moved: false,
        pointerId: event.pointerId,
      };
      setIsResizing(true);
      dragCursor.start(resizeCursor(clampSplitRatio(ratio), MIN_RATIO, MAX_RATIO, grow));
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [cancelPendingDragRaf, direction, dragCursor, grow, ratio],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      const container = containerRef.current?.parentElement;
      if (!drag || !container || event.pointerId !== drag.pointerId) {
        return;
      }
      const rect = container.getBoundingClientRect();
      const nextRatio =
        direction === "horizontal"
          ? (isRtl ? rect.right - event.clientX : event.clientX - rect.left) /
            Math.max(rect.width, 1)
          : (event.clientY - rect.top) / Math.max(rect.height, 1);
      const clamped = clampSplitRatio(nextRatio);
      drag.moved = true;
      drag.latestRatio = clamped;
      dragCursor.update(resizeCursor(clamped, MIN_RATIO, MAX_RATIO, grow));
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          const activeDrag = dragRef.current;
          if (!activeDrag) {
            return;
          }
          onRatioPreview(activeDrag.latestRatio);
          separatorRef.current?.setAttribute(
            "aria-valuenow",
            String(Math.round(activeDrag.latestRatio * 100)),
          );
          syncAllConversationSplitShellDividers();
        });
      }
    },
    [direction, dragCursor, grow, isRtl, onRatioPreview],
  );

  const endResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      cancelPendingDragRaf();
      dragRef.current = null;
      dragCursor.end();
      setIsResizing(false);
      if (event.type === "pointercancel" || event.type === "lostpointercapture") {
        if (drag.moved) {
          onRatioPreview(drag.startRatio);
          separatorRef.current?.setAttribute(
            "aria-valuenow",
            String(Math.round(drag.startRatio * 100)),
          );
        }
      } else if (drag.moved) {
        onRatioPreview(drag.latestRatio);
        onRatioCommit();
      }
      if (event.type !== "lostpointercapture") {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // already released
        }
      }
      if (drag.moved) {
        scheduleSyncAllConversationSplitShellDividers();
      }
    },
    [cancelPendingDragRaf, dragCursor, onRatioCommit, onRatioPreview],
  );

  const applyDiscreteRatio = useCallback(
    (nextRatio: number) => {
      const clamped = clampSplitRatio(nextRatio);
      onRatioPreview(clamped);
      onRatioCommit();
      scheduleSyncAllConversationSplitShellDividers();
    },
    [onRatioCommit, onRatioPreview],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const next = computeWindowSplitterNextValue(event.key, event.shiftKey, {
        orientation,
        value: ratio,
        min: MIN_RATIO,
        max: MAX_RATIO,
        step: 0.05,
        largeStep: 0.1,
        defaultValue: 0.5,
        invert: direction === "horizontal" && isRtl,
      });
      if (next === null) {
        return;
      }
      event.preventDefault();
      applyDiscreteRatio(next);
    },
    [applyDiscreteRatio, direction, isRtl, orientation, ratio],
  );

  const onDoubleClick = useCallback(() => {
    applyDiscreteRatio(0.5);
  }, [applyDiscreteRatio]);

  return (
    <div
      ref={containerRef}
      data-split-id={splitId}
      className={cn(
        "relative flex min-h-0 min-w-0",
        direction === "horizontal" ? "h-full w-0 shrink-0" : "h-0 w-full shrink-0",
      )}
    >
      <div
        ref={separatorRef}
        role="separator"
        tabIndex={0}
        aria-orientation={orientation}
        aria-label={t("app.resizeSplitPanes")}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={Math.round(MIN_RATIO * 100)}
        aria-valuemax={Math.round(MAX_RATIO * 100)}
        className={cn(
          "relative z-20 touch-none select-none outline-none",
          direction === "horizontal"
            ? "h-full w-1 shrink-0 before:absolute before:inset-y-0 before:-start-1 before:w-3 before:content-['']"
            : "h-1 w-full shrink-0 before:absolute before:inset-x-0 before:-top-1 before:h-3 before:content-['']",
          isResizing ? "transition-none" : undefined,
        )}
        style={{ cursor: resizeCursor(ratio, MIN_RATIO, MAX_RATIO, grow) }}
        onPointerEnter={() => setIsHovered(true)}
        onPointerLeave={() => setIsHovered(false)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onLostPointerCapture={endResize}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        onKeyDown={onKeyDown}
        onDoubleClick={onDoubleClick}
      />
    </div>
  );
}

function SplitJunctionHandle({
  junction,
  onPreview,
  onCommit,
  onKeyboardResize,
  onHighlight,
}: {
  junction: SplitJunctionSpec;
  onPreview: (junction: SplitJunctionSpec, xRatio: number, yRatio: number) => void;
  onCommit: (junction: SplitJunctionSpec, xRatio: number, yRatio: number) => void;
  onKeyboardResize: (junction: SplitJunctionSpec, xRatio: number, yRatio: number) => void;
  onHighlight: (splitIds: Iterable<string> | null) => void;
}) {
  const { t } = useTranslation();
  const isRtl = useIsRtl();
  const handleRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    junction: SplitJunctionSpec;
    startXRatio: number;
    startYRatio: number;
    xRatio: number;
    yRatio: number;
  } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const dragCursor = useDragResizeCursor();

  const applyHandleDomPosition = useCallback((xRatio: number, yRatio: number) => {
    const el = handleRef.current;
    if (!el) {
      return;
    }
    el.style.insetInlineStart = `calc(${xRatio * 100}% - 4px)`;
    el.style.top = `calc(${yRatio * 100}% - 4px)`;
    el.setAttribute("aria-valuenow", String(Math.round(xRatio * 100)));
    el.setAttribute("aria-valuetext", `${Math.round(xRatio * 100)}%, ${Math.round(yRatio * 100)}%`);
  }, []);

  const cancelPendingDragRaf = useCallback(() => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingDragRaf();
      if (dragRef.current !== null) {
        dragRef.current = null;
        dragCursor.end();
        onHighlight(null);
      }
    };
  }, [cancelPendingDragRaf, dragCursor, onHighlight]);

  const computeRatiosAt = useCallback(
    (element: HTMLDivElement, clientX: number, clientY: number) => {
      const rect = element.parentElement?.getBoundingClientRect();
      if (!rect) {
        return null;
      }
      return {
        xRatio: clampSplitRatio(
          (isRtl ? rect.right - clientX : clientX - rect.left) / Math.max(rect.width, 1),
        ),
        yRatio: clampSplitRatio((clientY - rect.top) / Math.max(rect.height, 1)),
      };
    },
    [isRtl],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      cancelPendingDragRaf();
      const ratios = computeRatiosAt(event.currentTarget, event.clientX, event.clientY);
      const xRatio = ratios?.xRatio ?? junction.xRatio;
      const yRatio = ratios?.yRatio ?? junction.yRatio;
      dragRef.current = {
        pointerId: event.pointerId,
        junction,
        startXRatio: junction.xRatio,
        startYRatio: junction.yRatio,
        xRatio,
        yRatio,
      };
      dragCursor.start(
        ratios
          ? junctionResizeCursor(xRatio, yRatio, MIN_RATIO, MAX_RATIO, isRtl ? "left" : "right")
          : "move",
      );
      onHighlight(splitIdsForJunction(junction));
      event.currentTarget.setPointerCapture(event.pointerId);
      onPreview(junction, xRatio, yRatio);
      applyHandleDomPosition(xRatio, yRatio);
      scheduleSyncAllConversationSplitShellDividers();
    },
    [
      applyHandleDomPosition,
      cancelPendingDragRaf,
      computeRatiosAt,
      dragCursor,
      isRtl,
      junction,
      onHighlight,
      onPreview,
    ],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      const ratios = computeRatiosAt(event.currentTarget, event.clientX, event.clientY);
      if (!ratios) {
        return;
      }
      drag.xRatio = ratios.xRatio;
      drag.yRatio = ratios.yRatio;
      dragCursor.update(
        junctionResizeCursor(
          ratios.xRatio,
          ratios.yRatio,
          MIN_RATIO,
          MAX_RATIO,
          isRtl ? "left" : "right",
        ),
      );
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          const active = dragRef.current;
          if (!active) {
            return;
          }
          onPreview(active.junction, active.xRatio, active.yRatio);
          applyHandleDomPosition(active.xRatio, active.yRatio);
          syncAllConversationSplitShellDividers();
        });
      }
    },
    [applyHandleDomPosition, computeRatiosAt, dragCursor, isRtl, onPreview],
  );

  const endDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      cancelPendingDragRaf();
      dragRef.current = null;
      dragCursor.end();
      onHighlight(null);
      if (event.type === "pointercancel" || event.type === "lostpointercapture") {
        onPreview(drag.junction, drag.startXRatio, drag.startYRatio);
        applyHandleDomPosition(drag.startXRatio, drag.startYRatio);
      } else {
        onPreview(drag.junction, drag.xRatio, drag.yRatio);
        applyHandleDomPosition(drag.xRatio, drag.yRatio);
        onCommit(drag.junction, drag.xRatio, drag.yRatio);
      }
      if (event.type !== "lostpointercapture") {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // already released
        }
      }
      scheduleSyncAllConversationSplitShellDividers();
    },
    [applyHandleDomPosition, cancelPendingDragRaf, dragCursor, onCommit, onHighlight, onPreview],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const step = event.shiftKey ? 0.1 : 0.05;
      const horizontalSign = isRtl ? -1 : 1;
      let nextX = junction.xRatio;
      let nextY = junction.yRatio;
      switch (event.key) {
        case "ArrowLeft":
          nextX = clampSplitRatio(junction.xRatio - step * horizontalSign);
          break;
        case "ArrowRight":
          nextX = clampSplitRatio(junction.xRatio + step * horizontalSign);
          break;
        case "ArrowUp":
          nextY = clampSplitRatio(junction.yRatio - step);
          break;
        case "ArrowDown":
          nextY = clampSplitRatio(junction.yRatio + step);
          break;
        case "Home":
          nextX = MIN_RATIO;
          nextY = MIN_RATIO;
          break;
        case "End":
          nextX = MAX_RATIO;
          nextY = MAX_RATIO;
          break;
        case "Enter":
          if (event.shiftKey) {
            return;
          }
          nextX = 0.5;
          nextY = 0.5;
          break;
        default:
          return;
      }
      event.preventDefault();
      onKeyboardResize(junction, nextX, nextY);
    },
    [isRtl, junction, onKeyboardResize],
  );

  const onDoubleClick = useCallback(() => {
    onKeyboardResize(junction, 0.5, 0.5);
  }, [junction, onKeyboardResize]);

  return (
    <div
      ref={handleRef}
      role="separator"
      tabIndex={0}
      aria-label={t("app.resizeSplitIntersection")}
      aria-valuenow={Math.round(junction.xRatio * 100)}
      aria-valuemin={Math.round(MIN_RATIO * 100)}
      aria-valuemax={Math.round(MAX_RATIO * 100)}
      aria-valuetext={`${Math.round(junction.xRatio * 100)}%, ${Math.round(junction.yRatio * 100)}%`}
      className={cn(
        "absolute z-30 touch-none select-none outline-none",
        "before:absolute before:-inset-2 before:content-['']",
      )}
      style={{
        cursor: junctionResizeCursor(
          junction.xRatio,
          junction.yRatio,
          MIN_RATIO,
          MAX_RATIO,
          isRtl ? "left" : "right",
        ),
        insetInlineStart: `calc(${junction.xRatio * 100}% - 4px)`,
        top: `calc(${junction.yRatio * 100}% - 4px)`,
        width: 8,
        height: 8,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onPointerEnter={() => onHighlight(splitIdsForJunction(junction))}
      onPointerLeave={(event) => {
        if (!dragRef.current && !event.currentTarget.matches(":focus")) {
          onHighlight(null);
        }
      }}
      onFocus={() => onHighlight(splitIdsForJunction(junction))}
      onBlur={() => {
        if (!dragRef.current) {
          onHighlight(null);
        }
      }}
      onKeyDown={onKeyDown}
      onDoubleClick={onDoubleClick}
    />
  );
}

function SplitLayoutRenderer({
  node,
  useTranslucency,
  renderPane,
}: {
  node: SplitLayoutNode;
  useTranslucency: boolean;
  renderPane: ConversationSplitRootProps["renderPane"];
}) {
  const split = useConversationSplit();

  if (node.kind === "leaf") {
    const isFocused = split.focusedPaneId === node.paneId;
    const isAnchorPane = split.anchorPaneId === node.paneId;
    const isThreadSidebarAnchorPane = split.threadSidebarAnchorPaneId === node.paneId;
    const paneReorderEnabled = split.paneCount > 1;
    return (
      <div
        data-spirit-anchor-pane={isAnchorPane ? "true" : undefined}
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        {renderPane({
          paneId: node.paneId,
          sessionId: node.sessionId,
          isFocused,
          isAnchorPane,
          isThreadSidebarAnchorPane,
          useIsolatedPane: true,
          splitPaneCount: split.paneCount,
          onFocusPane: () => split.focusPane(node.paneId, node.sessionId),
          onSideChat: () => {
            void split.beginSideChat(node.paneId);
          },
          onSplit: () => {
            void split.splitPane(node.paneId, "horizontal");
          },
          onSplitVertical: () => {
            void split.splitPane(node.paneId, "vertical");
          },
          onClosePane: () => {
            void split.closePaneById(node.paneId, node.sessionId);
          },
          showClosePane: split.paneCount > 1,
          paneReorderEnabled,
          onPaneDragStart: split.startPaneDrag,
          onPaneDragLeave: split.clearPaneDrag,
          onPaneDrop: split.completePaneDrop,
          onSidebarSessionDrop: (targetPaneId, zone) => {
            void split.completeSidebarSessionDrop(targetPaneId, zone);
          },
          paneDropOverlayActive: split.paneDragActive || split.sidebarSessionDragActive,
          paneDragSourcePaneId: split.paneDragSourcePaneId,
          sidebarSessionDragActive: split.sidebarSessionDragActive,
        })}
      </div>
    );
  }

  return (
    <SplitLayoutSplitRenderer
      node={node}
      useTranslucency={useTranslucency}
      renderPane={renderPane}
    />
  );
}

function SplitLayoutSplitRenderer({
  node,
  useTranslucency,
  renderPane,
}: {
  node: SplitLayoutSplitNode;
  useTranslucency: boolean;
  renderPane: ConversationSplitRootProps["renderPane"];
}) {
  const split = useConversationSplit();
  const splitDomRegistry = useContext(SplitDomRegistryContext);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const firstPaneRef = useRef<HTMLDivElement | null>(null);
  const secondPaneRef = useRef<HTMLDivElement | null>(null);
  const pendingRatioRef = useRef(node.ratio);

  const applyFlexRatio = useCallback((ratio: number) => {
    const clamped = clampSplitRatio(ratio);
    pendingRatioRef.current = clamped;
    const nextFirstFlex = clamped;
    const nextSecondFlex = 1 - clamped;
    if (firstPaneRef.current) {
      firstPaneRef.current.style.flex = `${nextFirstFlex} 1 0%`;
    }
    if (secondPaneRef.current) {
      secondPaneRef.current.style.flex = `${nextSecondFlex} 1 0%`;
    }
  }, []);

  useLayoutEffect(() => {
    if (!splitDomRegistry) {
      return undefined;
    }
    splitDomRegistry.set(node.splitId, applyFlexRatio);
    return () => {
      if (splitDomRegistry.get(node.splitId) === applyFlexRatio) {
        splitDomRegistry.delete(node.splitId);
      }
    };
  }, [applyFlexRatio, node.splitId, splitDomRegistry]);

  const commitFlexRatio = useCallback(() => {
    const ratio = pendingRatioRef.current;
    split.updateRatio(node.splitId, ratio, { persist: false });
    split.persistLayoutBinding();
  }, [node.splitId, split]);

  useLayoutEffect(() => {
    pendingRatioRef.current = node.ratio;
    applyFlexRatio(node.ratio);
  }, [applyFlexRatio, node.ratio]);

  const handleJunctionPreview = useCallback(
    (junction: SplitJunctionSpec, xRatio: number, yRatio: number) => {
      if (!splitDomRegistry) {
        return;
      }
      const clampedX = clampSplitRatio(xRatio);
      const clampedY = clampSplitRatio(yRatio);
      for (const splitId of junction.xSplitIds) {
        splitDomRegistry.get(splitId)?.(clampedX);
      }
      for (const splitId of junction.ySplitIds) {
        splitDomRegistry.get(splitId)?.(clampedY);
      }
    },
    [splitDomRegistry],
  );

  const handleJunctionCommit = useCallback(
    (junction: SplitJunctionSpec, xRatio: number, yRatio: number) => {
      const clampedX = clampSplitRatio(xRatio);
      const clampedY = clampSplitRatio(yRatio);
      const updates: { splitId: string; ratio: number }[] = [];
      for (const splitId of junction.xSplitIds) {
        updates.push({ splitId, ratio: clampedX });
      }
      for (const splitId of junction.ySplitIds) {
        updates.push({ splitId, ratio: clampedY });
      }
      split.updateRatios(updates, { persist: false });
      split.persistLayoutBinding();
      scheduleSyncAllConversationSplitShellDividers();
    },
    [split],
  );

  const isHorizontal = node.direction === "horizontal";
  const firstFlex = node.ratio;
  const secondFlex = 1 - node.ratio;
  const junctions = useMemo(() => collectSplitJunctions(node), [node]);

  return (
    <div
      ref={splitContainerRef}
      data-spirit-surface="conversation-split"
      data-split-direction={node.direction}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 overflow-hidden",
        isHorizontal ? "flex-row" : "flex-col",
      )}
    >
      <div
        ref={firstPaneRef}
        className="flex min-h-0 min-w-0 overflow-hidden"
        style={{ flex: `${firstFlex} 1 0%` }}
      >
        <SplitLayoutRenderer
          node={node.first}
          useTranslucency={useTranslucency}
          renderPane={renderPane}
        />
      </div>
      <SplitDivider
        splitId={node.splitId}
        direction={node.direction}
        ratio={node.ratio}
        boundsRef={splitContainerRef}
        highlighted={split.highlightedSplitIds.has(node.splitId)}
        onRatioPreview={applyFlexRatio}
        onRatioCommit={commitFlexRatio}
      />
      <div
        ref={secondPaneRef}
        className="flex min-h-0 min-w-0 overflow-hidden"
        style={{ flex: `${secondFlex} 1 0%` }}
      >
        <SplitLayoutRenderer
          node={node.second}
          useTranslucency={useTranslucency}
          renderPane={renderPane}
        />
      </div>
      {junctions.map((junction) => (
        <SplitJunctionHandle
          key={junction.id}
          junction={junction}
          onPreview={handleJunctionPreview}
          onCommit={handleJunctionCommit}
          onKeyboardResize={handleJunctionCommit}
          onHighlight={split.setSplitResizeHighlight}
        />
      ))}
    </div>
  );
}

export function ConversationSplitRoot({ useTranslucency, renderPane }: ConversationSplitRootProps) {
  const { layout } = useConversationSplit();
  const [splitDomRegistry] = useState<SplitDomRegistry>(() => new Map());

  if (!layout) {
    return null;
  }

  return (
    <SplitDomRegistryContext.Provider value={splitDomRegistry}>
      <div
        data-conversation-split-shell
        data-spirit-surface="conversation-split-root"
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        <ConversationPaneDropIndicator />
        <SplitLayoutRenderer
          node={layout}
          useTranslucency={useTranslucency}
          renderPane={renderPane}
        />
      </div>
    </SplitDomRegistryContext.Provider>
  );
}
