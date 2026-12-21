import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { Spinner } from "@spiritagent/ui/spinner";
import { isModShortcutPressed } from "@/lib/desktop-shell";
import { resolveUiLayoutZoomShortcutAction } from "@/lib/ui-layout-scale";
import { cn } from "@spiritagent/ui/cn";

const DRAG_CLICK_THRESHOLD_PX = 4;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.1;
const CLICK_ZOOM_FACTOR = 1.2;
const ZERO_PAN = { x: 0, y: 0 } as const;

function formatImageTransform(x: number, y: number, zoom: number): string {
  return `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
}

export type WorkspaceImagePreviewState = "loading" | "ready" | "unavailable";

export const WorkspaceImagePreviewPane = memo(function WorkspaceImagePreviewPane({
  previewState,
  previewDataUrl,
  fileLabel,
  className,
}: {
  previewState: WorkspaceImagePreviewState;
  previewDataUrl: string | null;
  fileLabel: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [viewState, setViewState] = useState<{
    url: string | null;
    zoom: number;
    pan: { x: number; y: number };
  }>({
    url: previewDataUrl,
    zoom: 1,
    pan: { x: 0, y: 0 },
  });
  const [isDragging, setIsDragging] = useState(false);

  const zoom = viewState.url === previewDataUrl ? viewState.zoom : 1;
  const pan = viewState.url === previewDataUrl ? viewState.pan : ZERO_PAN;

  const zoomRef = useRef(zoom);
  const panRef = useRef<{ x: number; y: number }>(pan);
  const livePanRef = useRef<{ x: number; y: number }>({ x: pan.x, y: pan.y });
  const dragStartRef = useRef({ x: 0, y: 0 });
  const panStartRef = useRef({ x: 0, y: 0 });
  const movedDuringDragRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const panRafRef = useRef<number | null>(null);

  const canInteract = previewState === "ready" && Boolean(previewDataUrl);

  const cancelPendingPanRaf = useCallback(() => {
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
  }, []);

  const cancelActiveDrag = useCallback(() => {
    cancelPendingPanRaf();
    if (activePointerIdRef.current === null) {
      return;
    }
    activePointerIdRef.current = null;
    movedDuringDragRef.current = false;
    document.body.style.userSelect = "";
    livePanRef.current = { x: panRef.current.x, y: panRef.current.y };
    if (imgRef.current) {
      imgRef.current.style.willChange = "";
      imgRef.current.style.transform = formatImageTransform(
        panRef.current.x,
        panRef.current.y,
        zoomRef.current,
      );
    }
    setIsDragging(false);
  }, [cancelPendingPanRaf]);

  useLayoutEffect(() => {
    zoomRef.current = zoom;
    panRef.current = pan;
    if (activePointerIdRef.current === null) {
      livePanRef.current = { x: pan.x, y: pan.y };
      const img = imgRef.current;
      if (img) {
        img.style.transform = formatImageTransform(pan.x, pan.y, zoom);
      }
    }
  }, [pan, zoom]);

  useEffect(() => {
    cancelActiveDrag();
  }, [canInteract, cancelActiveDrag, previewDataUrl]);

  useEffect(() => {
    return () => {
      cancelPendingPanRaf();
      if (activePointerIdRef.current !== null) {
        activePointerIdRef.current = null;
        document.body.style.userSelect = "";
      }
    };
  }, [cancelPendingPanRaf]);

  const adjustZoom = useCallback(
    (delta: number) => {
      setViewState((current) => {
        const baseZoom = current.url === previewDataUrl ? current.zoom : 1;
        const basePan = current.url === previewDataUrl ? current.pan : { x: 0, y: 0 };
        return {
          url: previewDataUrl,
          zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, baseZoom + delta)),
          pan: basePan,
        };
      });
    },
    [previewDataUrl],
  );

  const zoomInByClick = useCallback(() => {
    setViewState((current) => {
      const baseZoom = current.url === previewDataUrl ? current.zoom : 1;
      const basePan = current.url === previewDataUrl ? current.pan : { x: 0, y: 0 };
      return {
        url: previewDataUrl,
        zoom: Math.min(MAX_ZOOM, baseZoom * CLICK_ZOOM_FACTOR),
        pan: basePan,
      };
    });
  }, [previewDataUrl]);

  const resetView = useCallback(() => {
    cancelPendingPanRaf();
    livePanRef.current = { x: 0, y: 0 };
    setViewState({ url: previewDataUrl, zoom: 1, pan: { x: 0, y: 0 } });
  }, [cancelPendingPanRaf, previewDataUrl]);

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      if (!canInteract) {
        return;
      }
      event.preventDefault();
      adjustZoom(event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP);
    },
    [adjustZoom, canInteract],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, [handleWheel]);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!canInteract || event.button !== 0 || event.isPrimary === false) {
        return;
      }
      cancelPendingPanRaf();
      movedDuringDragRef.current = false;
      activePointerIdRef.current = event.pointerId;
      dragStartRef.current = { x: event.clientX, y: event.clientY };
      panStartRef.current = { x: panRef.current.x, y: panRef.current.y };
      livePanRef.current = { x: panRef.current.x, y: panRef.current.y };
      document.body.style.userSelect = "none";
      if (imgRef.current) {
        imgRef.current.style.willChange = "transform";
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      setIsDragging(true);
    },
    [canInteract, cancelPendingPanRaf],
  );

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      activePointerIdRef.current !== event.pointerId ||
      !event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      return;
    }
    event.preventDefault();
    const dx = event.clientX - dragStartRef.current.x;
    const dy = event.clientY - dragStartRef.current.y;
    if (!movedDuringDragRef.current) {
      if (Math.abs(dx) <= DRAG_CLICK_THRESHOLD_PX && Math.abs(dy) <= DRAG_CLICK_THRESHOLD_PX) {
        return;
      }
      movedDuringDragRef.current = true;
    }
    livePanRef.current = {
      x: panStartRef.current.x + dx,
      y: panStartRef.current.y + dy,
    };
    if (panRafRef.current === null) {
      panRafRef.current = window.requestAnimationFrame(() => {
        panRafRef.current = null;
        const img = imgRef.current;
        if (!img || activePointerIdRef.current === null) {
          return;
        }
        img.style.transform = formatImageTransform(
          livePanRef.current.x,
          livePanRef.current.y,
          zoomRef.current,
        );
      });
    }
  }, []);

  const handleLostPointerCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current === event.pointerId) {
        cancelActiveDrag();
      }
    },
    [cancelActiveDrag],
  );

  const handlePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        activePointerIdRef.current !== event.pointerId ||
        !event.currentTarget.hasPointerCapture(event.pointerId)
      ) {
        return;
      }
      cancelPendingPanRaf();
      activePointerIdRef.current = null;
      const cancelled = event.type === "pointercancel";
      const didMove = movedDuringDragRef.current;
      const shouldZoomIn = !cancelled && canInteract && !didMove;

      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // already released
      }
      document.body.style.userSelect = "";
      if (imgRef.current) {
        imgRef.current.style.willChange = "";
      }
      setIsDragging(false);

      if (cancelled) {
        livePanRef.current = { x: panStartRef.current.x, y: panStartRef.current.y };
        if (imgRef.current) {
          imgRef.current.style.transform = formatImageTransform(
            panStartRef.current.x,
            panStartRef.current.y,
            zoomRef.current,
          );
        }
        return;
      }

      if (didMove) {
        const committedPan = { x: livePanRef.current.x, y: livePanRef.current.y };
        if (imgRef.current) {
          imgRef.current.style.transform = formatImageTransform(
            committedPan.x,
            committedPan.y,
            zoomRef.current,
          );
        }
        setViewState((current) => ({
          url: previewDataUrl,
          zoom: current.url === previewDataUrl ? current.zoom : 1,
          pan: committedPan,
        }));
      } else if (shouldZoomIn) {
        zoomInByClick();
      }
    },
    [canInteract, cancelPendingPanRaf, previewDataUrl, zoomInByClick],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!canInteract) {
        return;
      }
      const action = resolveUiLayoutZoomShortcutAction({
        defaultPrevented: event.defaultPrevented,
        modPressed: isModShortcutPressed(event.nativeEvent),
        altKey: event.altKey,
        key: event.key,
      });
      if (!action) {
        if (
          !event.defaultPrevented &&
          !event.repeat &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey &&
          (event.key === "Enter" || event.key === " ")
        ) {
          event.preventDefault();
          zoomInByClick();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (action === "in") {
        adjustZoom(ZOOM_STEP);
        return;
      }
      if (action === "out") {
        adjustZoom(-ZOOM_STEP);
        return;
      }
      resetView();
    },
    [adjustZoom, canInteract, resetView, zoomInByClick],
  );

  return (
    <div
      ref={containerRef}
      data-spirit-surface="workspace-image-preview"
      tabIndex={canInteract ? 0 : undefined}
      role={canInteract ? "button" : undefined}
      aria-label={canInteract ? fileLabel : undefined}
      onKeyDown={handleKeyDown}
      className={cn(
        "relative flex h-full min-h-0 w-full flex-col overflow-hidden outline-none",
        canInteract && (isDragging ? "cursor-grabbing" : "cursor-zoom-in"),
        className,
      )}
    >
      {previewState === "loading" ? (
        <div className="flex h-full items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      ) : previewState === "unavailable" || !previewDataUrl ? (
        <div className="flex h-full items-center justify-center p-4 text-center text-xs leading-relaxed text-muted-foreground">
          {t("workspace.imagePreviewUnavailable")}
        </div>
      ) : (
        <div
          ref={contentRef}
          className="flex h-full min-h-0 w-full items-center justify-center overflow-hidden"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onLostPointerCapture={handleLostPointerCapture}
        >
          <img
            ref={imgRef}
            src={previewDataUrl}
            alt={fileLabel}
            draggable={false}
            decoding="async"
            className="max-h-full max-w-full select-none object-contain"
            style={{
              transform: formatImageTransform(pan.x, pan.y, zoom),
              transformOrigin: "center center",
            }}
          />
        </div>
      )}
    </div>
  );
});
