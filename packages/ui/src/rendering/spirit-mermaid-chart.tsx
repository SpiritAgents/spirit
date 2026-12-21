import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import type { MermaidConfig } from "mermaid";

import { useTranslation } from "react-i18next";

import { Spinner } from "../spinner.js";
import { useAsyncBlockScrollAnchor } from "./async-block-height.js";
import { loadSpiritMermaidPlugin } from "./markdown-mermaid-theme.js";
import { cn } from "../cn.js";
import { DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS } from "../chrome.js";

const DEFAULT_MERMAID_PLACEHOLDER_HEIGHT_PX = 200;
const MAX_MERMAID_SVG_CACHE_ENTRIES = 120;
const mermaidSvgCache = new Map<string, string>();

function getCachedMermaidSvg(key: string): string | undefined {
  const hit = mermaidSvgCache.get(key);
  if (hit === undefined) {
    return undefined;
  }
  mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, hit);
  return hit;
}

function setCachedMermaidSvg(key: string, svg: string): void {
  mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, svg);
  if (mermaidSvgCache.size > MAX_MERMAID_SVG_CACHE_ENTRIES) {
    const oldest = mermaidSvgCache.keys().next().value;
    if (oldest !== undefined) {
      mermaidSvgCache.delete(oldest);
    }
  }
}

const MERMAID_SVG_LAYOUT_CLASS_FULLSCREEN =
  "[&_svg]:block [&_svg]:h-auto [&_svg]:max-h-full [&_svg]:w-auto [&_svg]:max-w-full";

const MERMAID_SVG_LAYOUT_CLASS_INLINE =
  "[&_svg]:block [&_svg]:h-auto [&_svg]:w-auto [&_svg]:max-w-full";

function hashChart(source: string): number {
  let acc = 0;
  for (let i = 0; i < source.length; i += 1) {
    acc = ((acc << 5) - acc + source.charCodeAt(i)) | 0;
  }
  return acc;
}

function MermaidPanZoom({
  children,
  className,
  fullscreen = false,
  showControls = true,
  controlsAlwaysVisible = false,
}: {
  children: ReactNode;
  className?: string;
  fullscreen?: boolean;
  showControls?: boolean;
  controlsAlwaysVisible?: boolean;
}) {
  const { t } = useTranslation();
  const zoomInLabel = t("app.diagramZoomIn");
  const zoomOutLabel = t("app.diagramZoomOut");
  const zoomResetLabel = t("app.diagramZoomReset");
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const activePointerIdRef = useRef<number | null>(null);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const panStartRef = useRef({ x: 0, y: 0 });

  useLayoutEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useLayoutEffect(() => {
    panRef.current = pan;
  }, [pan]);

  const minZoom = 0.5;
  const maxZoom = 3;
  const zoomStep = 0.1;

  const adjustZoom = useCallback((delta: number) => {
    if (activePointerIdRef.current !== null) {
      const currentPan = panRef.current;
      setPan((prev) => (prev.x === currentPan.x && prev.y === currentPan.y ? prev : currentPan));
    }
    setZoom((current) => {
      const next = Math.max(minZoom, Math.min(maxZoom, current + delta));
      zoomRef.current = next;
      return next;
    });
  }, []);

  const resetView = useCallback(() => {
    const activeId = activePointerIdRef.current;
    if (activeId !== null) {
      activePointerIdRef.current = null;
      const target = contentRef.current;
      if (
        target instanceof HTMLElement &&
        typeof target.hasPointerCapture === "function" &&
        target.hasPointerCapture(activeId)
      ) {
        target.releasePointerCapture(activeId);
      }
      setIsDragging(false);
    }
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    if (contentRef.current) {
      contentRef.current.style.transform = "translate(0px, 0px) scale(1)";
    }
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      if (!fullscreen && !event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      adjustZoom(event.deltaY > 0 ? -zoomStep : zoomStep);
    },
    [adjustZoom, fullscreen],
  );

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.isPrimary === false) {
      return;
    }
    activePointerIdRef.current = event.pointerId;
    dragStartRef.current = { x: event.clientX, y: event.clientY };
    panStartRef.current = panRef.current;
    setIsDragging(true);
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events without an active browser pointer cannot be captured.
      }
    }
  }, []);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }
    event.preventDefault();
    const dx = event.clientX - dragStartRef.current.x;
    const dy = event.clientY - dragStartRef.current.y;
    const nextX = panStartRef.current.x + dx;
    const nextY = panStartRef.current.y + dy;
    panRef.current = { x: nextX, y: nextY };
    // Mutate transform directly during pointer drag so complex Mermaid SVGs do not re-render at 60-120Hz.
    if (contentRef.current) {
      contentRef.current.style.transform = `translate(${nextX}px, ${nextY}px) scale(${zoomRef.current})`;
    }
  }, []);

  const endDrag = useCallback((pointerId?: number) => {
    const activeId = activePointerIdRef.current;
    if (activeId === null) {
      return;
    }
    if (pointerId !== undefined && activeId !== pointerId) {
      return;
    }
    activePointerIdRef.current = null;
    const finalPan = panRef.current;
    setPan((prev) => (prev.x === finalPan.x && prev.y === finalPan.y ? prev : finalPan));
    setIsDragging(false);
    const target = contentRef.current;
    if (
      target instanceof HTMLElement &&
      typeof target.hasPointerCapture === "function" &&
      target.hasPointerCapture(activeId)
    ) {
      target.releasePointerCapture(activeId);
    }
  }, []);

  const handlePointerEnd = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      endDrag(event.pointerId);
    },
    [endDrag],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, [handleWheel]);

  useEffect(() => {
    if (!isDragging) {
      return;
    }
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = previousUserSelect;
    };
  }, [isDragging]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "spirit-mermaid-pan-zoom-host relative flex flex-col",
        fullscreen ? "h-full w-full" : "min-h-28 w-full",
        className,
      )}
      style={{ cursor: isDragging ? "grabbing" : "grab" }}
    >
      {showControls ? (
        <div
          className={cn(
            "spirit-mermaid-pan-zoom-controls absolute z-[1] flex flex-col gap-1 rounded-md border border-border bg-background/80 p-1 supports-[backdrop-filter]:bg-background/70 supports-[backdrop-filter]:backdrop-blur-sm",
            DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
            fullscreen ? "bottom-4 start-4" : "bottom-2 start-2",
            controlsAlwaysVisible && "opacity-100",
          )}
        >
          <button
            type="button"
            className="flex items-center justify-center rounded p-1.5 text-foreground transition-colors hover:bg-canvas-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50"
            disabled={zoom >= maxZoom}
            onClick={() => adjustZoom(zoomStep)}
            title={zoomInLabel}
            aria-label={zoomInLabel}
          >
            <ZoomIn className="size-4" aria-hidden strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="flex items-center justify-center rounded p-1.5 text-foreground transition-colors hover:bg-canvas-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50"
            disabled={zoom <= minZoom}
            onClick={() => adjustZoom(-zoomStep)}
            title={zoomOutLabel}
            aria-label={zoomOutLabel}
          >
            <ZoomOut className="size-4" aria-hidden strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="flex items-center justify-center rounded p-1.5 text-foreground transition-colors hover:bg-canvas-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={resetView}
            title={zoomResetLabel}
            aria-label={zoomResetLabel}
          >
            <RotateCcw className="size-4" aria-hidden strokeWidth={1.75} />
          </button>
        </div>
      ) : null}
      <div
        ref={contentRef}
        dir="ltr"
        role="application"
        className={cn(
          "spirit-mermaid-pan-zoom-content flex w-full flex-1 origin-center items-center justify-center",
          isDragging
            ? "transition-none"
            : "transition-transform duration-150 ease-out motion-reduce:transition-none",
          fullscreen && "h-full",
        )}
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: "center center",
          touchAction: "none",
          willChange: isDragging ? "transform" : undefined,
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
      >
        {children}
      </div>
    </div>
  );
}

export const SpiritMermaidChart = memo(function SpiritMermaidChart({
  chart,
  mermaidConfig,
  resolvedDark,
  fullscreen = false,
  showControls = true,
  controlsAlwaysVisible = false,
  className,
  eager = false,
}: {
  chart: string;
  mermaidConfig: MermaidConfig;
  resolvedDark: boolean;
  fullscreen?: boolean;
  showControls?: boolean;
  controlsAlwaysVisible?: boolean;
  className?: string;
  eager?: boolean;
}) {
  const { t } = useTranslation();
  const scrollAnchor = useAsyncBlockScrollAnchor();
  const scrollAnchorRef = useRef(scrollAnchor);
  useLayoutEffect(() => {
    scrollAnchorRef.current = scrollAnchor;
  }, [scrollAnchor]);
  const chartId = useId().replace(/:/g, "");
  const renderSeqRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartHash = useMemo(() => hashChart(chart), [chart]);
  const cacheKey = `${resolvedDark ? "d" : "l"}:${chartHash}:${chart.length}:${chart}`;
  const heightBlockKey = `mermaid:${resolvedDark ? "d" : "l"}:${chartHash}:${chart.length}`;
  const [retryKey, setRetryKey] = useState(0);
  const cachedSvg = retryKey === 0 ? getCachedMermaidSvg(cacheKey) : undefined;
  const hasCachedSvg = cachedSvg !== undefined;
  const [intersected, setIntersected] = useState(false);
  const shouldRender = eager || fullscreen || intersected || hasCachedSvg;
  const [rendered, setRendered] = useState<{
    cacheKey: string;
    retryKey: number;
    svg: string;
    error: string | null;
    hasError?: boolean;
  } | null>(null);

  const activeRendered =
    rendered && rendered.cacheKey === cacheKey && rendered.retryKey === retryKey ? rendered : null;
  const svg = cachedSvg ?? activeRendered?.svg ?? "";
  const hasError = cachedSvg !== undefined ? false : Boolean(activeRendered?.hasError);
  const errorMessage = hasError
    ? activeRendered?.error ||
      t("app.mermaidRenderFailed", { defaultValue: "Failed to render Mermaid chart" })
    : null;
  const loading = shouldRender && !svg && !hasError;

  const reservedHeightPx = fullscreen
    ? undefined
    : (scrollAnchor?.getCachedHeight(heightBlockKey) ?? DEFAULT_MERMAID_PLACEHOLDER_HEIGHT_PX);

  useEffect(() => {
    if (shouldRender) {
      return;
    }
    const element = containerRef.current;
    if (!element) {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setIntersected(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [shouldRender]);

  useEffect(() => {
    if (!shouldRender || hasCachedSvg) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const plugin = await loadSpiritMermaidPlugin(resolvedDark);
        if (cancelled) {
          return;
        }
        const mermaid = plugin.getMermaid(mermaidConfig);
        // Unique per invocation: mermaid.render reuses its temp DOM by id, so overlapping
        // renders of one chart (e.g. a config change mid-flight) must not share an id.
        renderSeqRef.current += 1;
        const id = `spirit-mermaid-${Math.abs(chartHash)}-${chartId}-${retryKey}-${renderSeqRef.current}`;
        const { svg: renderedSvg } = await mermaid.render(id, chart);
        if (!cancelled) {
          setCachedMermaidSvg(cacheKey, renderedSvg);
          scrollAnchorRef.current?.notifyAsyncBlockWillResize(containerRef.current);
          setRendered({ cacheKey, retryKey, svg: renderedSvg, error: null });
        }
      } catch (renderError) {
        if (!cancelled) {
          scrollAnchorRef.current?.notifyAsyncBlockWillResize(containerRef.current);
          setRendered({
            cacheKey,
            retryKey,
            svg: "",
            error: renderError instanceof Error && renderError.message ? renderError.message : "",
            hasError: true,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    cacheKey,
    chart,
    chartHash,
    chartId,
    hasCachedSvg,
    mermaidConfig,
    resolvedDark,
    retryKey,
    shouldRender,
  ]);

  useLayoutEffect(() => {
    if (fullscreen || !svg || !scrollAnchor) {
      return;
    }
    const element = containerRef.current;
    if (!element) {
      return;
    }
    const record = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) {
        scrollAnchor.setCachedHeight(heightBlockKey, height);
      }
    };
    record();
    const observer = new ResizeObserver(record);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fullscreen, heightBlockKey, scrollAnchor, svg]);

  if (!shouldRender && !svg) {
    return (
      <div
        className={cn("my-4 w-full", className)}
        style={reservedHeightPx !== undefined ? { minHeight: reservedHeightPx } : undefined}
        ref={containerRef}
      />
    );
  }

  if (loading && !svg) {
    return (
      <div
        ref={containerRef}
        className={cn(
          "flex items-center justify-center",
          fullscreen ? "size-full min-h-32" : "my-4 w-full p-4",
          className,
        )}
        style={reservedHeightPx !== undefined ? { minHeight: reservedHeightPx } : undefined}
      >
        <Spinner className="size-4 shrink-0 text-muted-foreground" />
      </div>
    );
  }

  if (hasError && errorMessage !== null && !svg) {
    return (
      <div className={cn("rounded-md bg-destructive/10 p-4", className)} ref={containerRef}>
        <p className="font-mono text-destructive text-sm">
          {t("app.mermaidRenderError", {
            error: errorMessage,
            defaultValue: "Mermaid Error: {{error}}",
          })}
        </p>
        <button
          type="button"
          className="mt-2 rounded-sm text-muted-foreground text-xs underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={() => setRetryKey((key) => key + 1)}
        >
          {t("common.retry", { defaultValue: "Retry" })}
        </button>
      </div>
    );
  }

  return (
    <div
      className={cn(fullscreen ? "size-full" : "w-full", className)}
      data-streamdown="mermaid"
      ref={containerRef}
    >
      <MermaidPanZoom
        fullscreen={fullscreen}
        showControls={showControls}
        controlsAlwaysVisible={controlsAlwaysVisible}
      >
        <div
          aria-label={t("app.mermaidChartLabel", { defaultValue: "Mermaid Diagram" })}
          className={cn(
            "flex w-full justify-center",
            fullscreen && "size-full items-center",
            fullscreen ? MERMAID_SVG_LAYOUT_CLASS_FULLSCREEN : MERMAID_SVG_LAYOUT_CLASS_INLINE,
          )}
          dangerouslySetInnerHTML={{ __html: svg }}
          role="img"
        />
      </MermaidPanZoom>
    </div>
  );
});
