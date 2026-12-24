import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type {
  ReadLocalVideoPreview,
  ReadManagedVideoPreview,
} from "@/components/tool-call/tool-call-types";
import {
  isPreviewableVideoPath,
  readCachedLocalFilePreviewDataUrl,
  rememberLocalFilePreviewDataUrl,
} from "@spiritagent/ui/composer";
import { isManagedGeneratedVideoRef } from "@spiritagent/ui/rendering/managed-generated-asset";
import { cn } from "@spiritagent/ui/cn";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

export function VideoGenerationToolCard({
  tool,
  readLocalVideoPreviewUrl,
  readManagedVideoPreviewUrl,
}: {
  tool: ToolBlockSnapshot;
  readLocalVideoPreviewUrl: ReadLocalVideoPreview;
  readManagedVideoPreviewUrl: ReadManagedVideoPreview;
}) {
  const { t } = useTranslation();
  const videoPath = tool.videoPaths?.find((path) => path.trim().length > 0) ?? "";
  const previewSourcePath =
    tool.videoPaths?.find(
      (path) => isManagedGeneratedVideoRef(path) || isPreviewableVideoPath(path),
    ) ?? "";
  const cachedPreview = previewSourcePath
    ? readCachedLocalFilePreviewDataUrl(previewSourcePath)
    : null;
  const [ownPreview, setOwnPreview] = useState<{
    path: string;
    status: "ready" | "unavailable";
    url: string | null;
  } | null>(null);
  // Cache-first: a sibling consumer filling the shared preview cache mid-flight must surface
  // here at the next render instead of leaving this card stuck in its own cancelled fetch.
  const ownPreviewForPath = ownPreview?.path === previewSourcePath ? ownPreview : null;
  const previewUrl = cachedPreview ?? ownPreviewForPath?.url ?? null;
  const previewState = !previewSourcePath
    ? ("unavailable" as const)
    : cachedPreview
      ? ("ready" as const)
      : (ownPreviewForPath?.status ?? "loading");

  useEffect(() => {
    let cancelled = false;
    if (!previewSourcePath || readCachedLocalFilePreviewDataUrl(previewSourcePath)) {
      return;
    }

    const resolvePreview = isManagedGeneratedVideoRef(previewSourcePath)
      ? readManagedVideoPreviewUrl(previewSourcePath)
      : readLocalVideoPreviewUrl(previewSourcePath);

    void resolvePreview
      .then((url) => {
        if (cancelled) {
          return;
        }
        if (url) {
          rememberLocalFilePreviewDataUrl(previewSourcePath, url);
        }
        setOwnPreview({
          path: previewSourcePath,
          status: url ? "ready" : "unavailable",
          url,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setOwnPreview({
            path: previewSourcePath,
            status: "unavailable",
            url: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [previewSourcePath, readLocalVideoPreviewUrl, readManagedVideoPreviewUrl]);

  const generating = toolCallPhaseShowsShimmer(tool.phase);
  const loading = generating || previewState === "loading";
  const isFailedWithoutPreview = tool.phase === "failed" && !previewUrl && !loading;

  if (isFailedWithoutPreview) {
    return (
      <div className="w-full max-w-[min(28rem,100%)] py-1">
        <div
          role="alert"
          className="rounded-md border border-border/45 bg-muted/20 px-3 py-2.5 text-muted-foreground"
        >
          <p className="text-[13px] font-normal leading-relaxed text-muted-foreground">
            {t("tool.videoGenFailed")}
          </p>
          {videoPath ? (
            <p
              className="mt-1.5 truncate font-mono text-[11px] text-muted-foreground"
              title={videoPath}
            >
              {videoPath}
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
      <div className="relative aspect-video overflow-hidden rounded-md border border-border/45 bg-muted/20 transition-colors duration-200 motion-reduce:transition-none">
        {previewUrl ? (
          <video
            src={previewUrl}
            className="size-full object-contain"
            controls
            preload="metadata"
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
                ? t("tool.generateVideo", { context: "running" })
                : loading
                  ? t("common.loading")
                  : t("app.previewUnavailable")}
            </span>
          </div>
        )}
      </div>
      {!previewUrl && videoPath ? (
        <p className="mt-2 truncate font-mono text-[11px] text-muted-foreground" title={videoPath}>
          {videoPath}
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
    </div>
  );
}
