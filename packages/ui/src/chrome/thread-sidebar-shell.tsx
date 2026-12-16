import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type TransitionEvent,
} from "react";

import { cn } from "../cn.js";
import { useDirection } from "../direction.js";
import { resizeCursor, useDragResizeCursor } from "../resize-cursor.js";
import {
  DESKTOP_ALL_TRANSLUCENCY_SPLIT_LINE_CLASS,
  DESKTOP_PANE_SPLIT_LINE_CLASS,
  DESKTOP_SIDEBAR_ONLY_SPLIT_LINE_CLASS,
  DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS,
  THREAD_SIDEBAR_MAX_WIDTH_PX,
  THREAD_SIDEBAR_MIN_WIDTH_PX,
  computeThreadSidebarMaxWidthPx,
  threadSidebarShellWidth,
} from "./chrome-tokens.js";

const noopSubscribe = () => () => {};
const getServerViewportMaxWidthPx = () => THREAD_SIDEBAR_MAX_WIDTH_PX;
const subscribeViewportResize = (onStoreChange: () => void) => {
  window.addEventListener("resize", onStoreChange);
  return () => window.removeEventListener("resize", onStoreChange);
};

export type ThreadSidebarShellProps = {
  open: boolean;
  widthPx: number;
  onWidthChange: (widthPx: number) => void;
  onWidthCommit?: (widthPx: number) => void;
  onResizingChange?: (resizing: boolean) => void;
  resizeAriaLabel: string;
  minWidthPx?: number;
  maxWidthPx?: number;
  useTranslucency?: boolean;
  /** All-mode content tint; when false with native material on, the split uses the stronger Sidebar-only line. */
  useContentTranslucency?: boolean;
  onTransitionEnd?: (event: TransitionEvent<HTMLDivElement>) => void;
  children: ReactNode;
  className?: string;
};

export function ThreadSidebarShell({
  open,
  widthPx,
  onWidthChange,
  onWidthCommit,
  onResizingChange,
  resizeAriaLabel,
  minWidthPx = THREAD_SIDEBAR_MIN_WIDTH_PX,
  maxWidthPx: maxWidthPxProp,
  useTranslucency = false,
  useContentTranslucency = false,
  onTransitionEnd,
  children,
  className,
}: ThreadSidebarShellProps) {
  const dir = useDirection();
  const isRtl = dir === "rtl";
  const growDirection = isRtl ? "left" : "right";
  const [isResizing, setIsResizing] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const dragCursor = useDragResizeCursor();
  const latestWidthPxRef = useRef(widthPx);
  useLayoutEffect(() => {
    latestWidthPxRef.current = widthPx;
  }, [widthPx]);
  const hasMaxWidthProp = maxWidthPxProp !== undefined;
  const viewportMaxWidthPx = useSyncExternalStore(
    hasMaxWidthProp ? noopSubscribe : subscribeViewportResize,
    hasMaxWidthProp ? getServerViewportMaxWidthPx : computeThreadSidebarMaxWidthPx,
    getServerViewportMaxWidthPx,
  );
  const maxWidthPx = maxWidthPxProp ?? viewportMaxWidthPx;

  if (!open && isResizing) {
    setIsResizing(false);
  }

  useEffect(() => {
    if (!open) {
      dragRef.current = null;
      dragCursor.end();
    }
  }, [dragCursor, open]);

  useLayoutEffect(() => {
    onResizingChange?.(isResizing);
  }, [isResizing, onResizingChange]);

  useLayoutEffect(() => {
    return () => {
      onResizingChange?.(false);
    };
  }, [onResizingChange]);

  const clampWidth = useCallback(
    (value: number) => Math.min(maxWidthPx, Math.max(minWidthPx, value)),
    [minWidthPx, maxWidthPx],
  );

  const onResizePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!open) {
        return;
      }
      event.preventDefault();
      setIsResizing(true);
      dragRef.current = { startX: event.clientX, startWidth: widthPx };
      dragCursor.start(resizeCursor(widthPx, minWidthPx, maxWidthPx, growDirection));
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [dragCursor, growDirection, maxWidthPx, minWidthPx, open, widthPx],
  );

  const onResizePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!open || !drag) {
        return;
      }
      const delta = isRtl ? drag.startX - event.clientX : event.clientX - drag.startX;
      const next = clampWidth(drag.startWidth + delta);
      dragCursor.update(resizeCursor(next, minWidthPx, maxWidthPx, growDirection));
      latestWidthPxRef.current = next;
      onWidthChange(next);
    },
    [clampWidth, dragCursor, growDirection, isRtl, maxWidthPx, minWidthPx, onWidthChange, open],
  );

  const endResize = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      dragCursor.end();
      setIsResizing(false);
      if (dragRef.current) {
        onWidthCommit?.(latestWidthPxRef.current);
      }
      dragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // already released
      }
    },
    [dragCursor, onWidthCommit],
  );

  const onResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!open || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const step = event.shiftKey ? 48 : 16;
      let next: number | null = null;
      switch (event.key) {
        case "ArrowLeft":
          next = clampWidth(isRtl ? widthPx + step : widthPx - step);
          break;
        case "ArrowRight":
          next = clampWidth(isRtl ? widthPx - step : widthPx + step);
          break;
        case "Home":
          next = minWidthPx;
          break;
        case "End":
          next = maxWidthPx;
          break;
        default:
          return;
      }
      event.preventDefault();
      if (next !== widthPx) {
        latestWidthPxRef.current = next;
        onWidthChange(next);
        onWidthCommit?.(next);
      }
    },
    [clampWidth, isRtl, maxWidthPx, minWidthPx, onWidthChange, onWidthCommit, open, widthPx],
  );

  const clampedWidthPx = Math.round(clampWidth(widthPx));
  const shellWidth = threadSidebarShellWidth(open, widthPx);
  const innerWidth = `${widthPx}px`;

  return (
    <div
      data-spirit-surface="thread-sidebar-shell"
      className={cn(
        "relative flex h-full min-h-0 shrink-0 flex-row self-stretch overflow-hidden",
        useTranslucency ? DESKTOP_TRANSLUCENCY_SIDEBAR_TINT_CLASS : "bg-chrome-background",
        isResizing
          ? "transition-none"
          : "transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0",
        className,
      )}
      style={{ width: shellWidth }}
      onTransitionEnd={onTransitionEnd}
    >
      <div
        role="separator"
        tabIndex={open ? 0 : -1}
        aria-orientation="vertical"
        aria-label={resizeAriaLabel}
        aria-valuemin={minWidthPx}
        aria-valuemax={maxWidthPx}
        aria-valuenow={clampedWidthPx}
        aria-hidden={!open}
        className={cn(
          "group absolute inset-y-0 end-0 z-10 w-1 touch-none select-none outline-none",
          !open && "pointer-events-none",
          "before:absolute before:inset-y-0 before:-end-1 before:w-3 before:content-['']",
        )}
        style={{ cursor: resizeCursor(widthPx, minWidthPx, maxWidthPx, growDirection) }}
        onPointerDown={onResizePointerDown}
        onPointerMove={onResizePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onKeyDown={onResizeKeyDown}
      >
        <div
          data-spirit-edge="thread-sidebar-divider"
          className={cn(
            "pointer-events-none absolute inset-y-0 end-0 w-px",
            useContentTranslucency
              ? DESKTOP_ALL_TRANSLUCENCY_SPLIT_LINE_CLASS
              : useTranslucency
                ? DESKTOP_SIDEBAR_ONLY_SPLIT_LINE_CLASS
                : DESKTOP_PANE_SPLIT_LINE_CLASS,
          )}
          aria-hidden
        />
      </div>
      <div
        className={cn(
          "flex h-full min-h-0 shrink-0 flex-row self-stretch",
          !open && "pointer-events-none select-none",
        )}
        style={{ width: innerWidth }}
        aria-hidden={!open}
        inert={!open}
      >
        <div
          data-spirit-surface="thread-sidebar"
          className="h-full min-w-0 shrink-0 overflow-hidden"
          style={{ width: widthPx }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
