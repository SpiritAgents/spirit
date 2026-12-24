import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { LocalImagePreviewDialog } from "@/components/local-image-preview-dialog";
import type {
  ReadLocalImagePreview,
  SaveLocalImageAs,
} from "@/components/tool-call/tool-call-types";
import {
  isPreviewableImagePath,
  readCachedLocalFilePreviewDataUrl,
  rememberLocalFilePreviewDataUrl,
} from "@spiritagent/ui/composer";
import { cn } from "@spiritagent/ui/cn";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

export function ImageGenerationToolCard({
  tool,
  readLocalImagePreviewDataUrl,
  saveLocalImageAs,
}: {
  tool: ToolBlockSnapshot;
  readLocalImagePreviewDataUrl: ReadLocalImagePreview;
  saveLocalImageAs: SaveLocalImageAs;
}) {
  const { t } = useTranslation();
  const previewableImagePath = tool.imagePaths?.find(isPreviewableImagePath) ?? "";
  const imagePath = tool.imagePaths?.find((path) => path.trim().length > 0) ?? "";
  const cachedPreview = previewableImagePath
    ? readCachedLocalFilePreviewDataUrl(previewableImagePath)
    : null;
  const [ownPreview, setOwnPreview] = useState<{
    path: string;
    status: "ready" | "unavailable";
    dataUrl: string | null;
  } | null>(null);
  // Cache-first: a sibling consumer filling the shared preview cache mid-flight must surface
  // here at the next render instead of leaving this card stuck in its own cancelled fetch.
  const ownPreviewForPath = ownPreview?.path === previewableImagePath ? ownPreview : null;
  const previewDataUrl = cachedPreview ?? ownPreviewForPath?.dataUrl ?? null;
  const previewState = !previewableImagePath
    ? ("unavailable" as const)
    : cachedPreview
      ? ("ready" as const)
      : (ownPreviewForPath?.status ?? "loading");
  const [viewerOpen, setViewerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!previewableImagePath || readCachedLocalFilePreviewDataUrl(previewableImagePath)) {
      return;
    }

    void readLocalImagePreviewDataUrl(previewableImagePath)
      .then((dataUrl) => {
        if (cancelled) {
          return;
        }
        if (dataUrl) {
          rememberLocalFilePreviewDataUrl(previewableImagePath, dataUrl);
        }
        setOwnPreview({
          path: previewableImagePath,
          status: dataUrl ? "ready" : "unavailable",
          dataUrl,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setOwnPreview({
            path: previewableImagePath,
            status: "unavailable",
            dataUrl: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [previewableImagePath, readLocalImagePreviewDataUrl]);

  const generating = toolCallPhaseShowsShimmer(tool.phase);
  const loading = generating || previewState === "loading";
  const canInteract = Boolean(previewDataUrl && previewableImagePath);
  const isFailedWithoutPreview = tool.phase === "failed" && !previewDataUrl && !loading;

  const handleSaveImage = async () => {
    if (!imagePath || saving) {
      return;
    }

    setSaving(true);
    try {
      await saveLocalImageAs(imagePath);
    } finally {
      setSaving(false);
    }
  };

  if (isFailedWithoutPreview) {
    return (
      <div className="w-full max-w-[min(28rem,100%)] py-1">
        <div
          role="alert"
          className="rounded-md border border-border/45 bg-muted/20 px-3 py-2.5 text-muted-foreground"
        >
          <p className="text-[13px] font-normal leading-relaxed text-muted-foreground">
            {t("tool.imageGenFailed")}
          </p>
          {imagePath ? (
            <p
              className="mt-1.5 truncate font-mono text-[11px] text-muted-foreground"
              title={imagePath}
            >
              {imagePath}
            </p>
          ) : null}
          {tool.outputExcerpt ? (
            <pre
              data-spirit-selectable="text"
              className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground"
            >
              {tool.outputExcerpt}
            </pre>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[min(28rem,100%)] py-1">
      <div
        className={cn(
          "group/image-card relative aspect-square overflow-hidden rounded-md border border-border/45 bg-muted/20 transition-colors duration-200 motion-reduce:transition-none",
          canInteract &&
            "cursor-zoom-in outline-none hover:border-border/70 focus-visible:ring-2 focus-visible:ring-ring/50",
        )}
        role={canInteract ? "button" : undefined}
        aria-label={canInteract ? t("app.viewLargeImage") : undefined}
        tabIndex={canInteract ? 0 : undefined}
        onClick={canInteract ? () => setViewerOpen(true) : undefined}
        onKeyDown={
          canInteract
            ? (event) => {
                if (
                  event.defaultPrevented ||
                  event.repeat ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229 ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  event.shiftKey
                ) {
                  return;
                }
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setViewerOpen(true);
                }
              }
            : undefined
        }
      >
        {previewDataUrl ? (
          <img
            src={previewDataUrl}
            alt=""
            className="size-full object-cover transition-transform duration-300 group-hover/image-card:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover/image-card:scale-100"
            draggable={false}
          />
        ) : (
          <div className="flex size-full items-center justify-center px-4 text-center">
            <span
              className={cn(
                "text-sm font-normal",
                loading ? "spirit-thinking-shimmer-text" : "text-muted-foreground",
              )}
            >
              {generating
                ? t("tool.generateImage", { context: "running" })
                : loading
                  ? t("common.loading")
                  : t("app.previewUnavailable")}
            </span>
          </div>
        )}
      </div>
      {!previewDataUrl && imagePath ? (
        <p className="mt-2 truncate font-mono text-[11px] text-muted-foreground" title={imagePath}>
          {imagePath}
        </p>
      ) : null}
      {tool.phase === "failed" && tool.outputExcerpt ? (
        <pre
          role="alert"
          data-spirit-selectable="text"
          className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/45 bg-muted/20 p-2 font-mono text-xs leading-relaxed text-muted-foreground"
        >
          {tool.outputExcerpt}
        </pre>
      ) : null}

      <LocalImagePreviewDialog
        open={viewerOpen}
        onOpenChange={setViewerOpen}
        previewDataUrl={previewDataUrl}
        onSave={handleSaveImage}
        saving={saving}
      />
    </div>
  );
}
