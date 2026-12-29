import { memo, useEffect, useState, type ComponentPropsWithoutRef } from "react";
import { useTranslation } from "react-i18next";

import type { ReadLocalVideoPreview } from "./media-types.js";
import { isManagedGeneratedVideoRef } from "./managed-generated-asset.js";
import {
  classifyMarkdownImageSrc,
  resolveMarkdownLocalImageFilePath,
} from "./markdown-local-image-src.js";
import {
  forgetMarkdownMediaPreviewUrl,
  loadCachedMarkdownMediaPreviewUrl,
  readCachedMarkdownMediaPreviewUrl,
} from "./markdown-media-preview-cache.js";
import { MarkdownMediaPlaceholder } from "./markdown-media-placeholder.js";
import { cn } from "../cn.js";

export type ReadManagedVideoPreviewUrl = (reference: string) => Promise<string | null>;
type VideoLoadState = "idle" | "loading" | "unavailable";

export const MarkdownVideo = memo(function MarkdownVideo({
  className,
  src,
  readManagedVideoPreviewUrl,
  readLocalVideoPreviewUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
  ...props
}: ComponentPropsWithoutRef<"video"> & {
  readManagedVideoPreviewUrl?: ReadManagedVideoPreviewUrl;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  localImageBaseDir?: string;
  localImageAllowedRootDir?: string;
}) {
  const { t } = useTranslation();
  const normalizedSrc = typeof src === "string" && src.trim().length > 0 ? src.trim() : null;
  const srcKind = normalizedSrc ? classifyMarkdownImageSrc(normalizedSrc) : "invalid";
  const managedRef =
    normalizedSrc && isManagedGeneratedVideoRef(normalizedSrc) ? normalizedSrc : null;
  const localFilePath =
    srcKind === "local" && normalizedSrc
      ? resolveMarkdownLocalImageFilePath(
          normalizedSrc,
          localImageBaseDir,
          localImageAllowedRootDir,
        )
      : null;

  const activeReader = managedRef ? readManagedVideoPreviewUrl : readLocalVideoPreviewUrl;
  const activeCacheKey = managedRef ?? localFilePath;
  const cachedSrc = readCachedMarkdownMediaPreviewUrl(activeReader, activeCacheKey);

  const initialLoadState: VideoLoadState =
    !normalizedSrc || srcKind === "invalid" || cachedSrc !== null
      ? "idle"
      : managedRef
        ? !readManagedVideoPreviewUrl
          ? "unavailable"
          : "loading"
        : !localFilePath || !readLocalVideoPreviewUrl
          ? "unavailable"
          : "loading";
  const sourceKey = `${normalizedSrc ?? ""}\u0000${srcKind}\u0000${managedRef ?? ""}\u0000${localFilePath ?? ""}\u0000${Boolean(readManagedVideoPreviewUrl)}\u0000${Boolean(readLocalVideoPreviewUrl)}`;
  const [asyncState, setAsyncState] = useState<{
    key: string;
    resolvedSrc: string | null;
    loadState: VideoLoadState;
  } | null>(null);

  const matchingAsync = asyncState?.key === sourceKey ? asyncState : null;
  const resolvedSrc = matchingAsync ? matchingAsync.resolvedSrc : cachedSrc;
  const loadState = matchingAsync ? matchingAsync.loadState : initialLoadState;

  useEffect(() => {
    if (readCachedMarkdownMediaPreviewUrl(activeReader, activeCacheKey) !== null) {
      return;
    }
    let cancelled = false;
    if (managedRef && readManagedVideoPreviewUrl) {
      void loadCachedMarkdownMediaPreviewUrl(readManagedVideoPreviewUrl, managedRef)
        .then((previewUrl: string | null) => {
          if (!cancelled) {
            setAsyncState({
              key: sourceKey,
              resolvedSrc: previewUrl ?? null,
              loadState: previewUrl ? "idle" : "unavailable",
            });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setAsyncState({ key: sourceKey, resolvedSrc: null, loadState: "unavailable" });
          }
        });

      return () => {
        cancelled = true;
      };
    }

    if (localFilePath && readLocalVideoPreviewUrl) {
      void loadCachedMarkdownMediaPreviewUrl(readLocalVideoPreviewUrl, localFilePath)
        .then((previewUrl: string | null) => {
          if (!cancelled) {
            setAsyncState({
              key: sourceKey,
              resolvedSrc: previewUrl ?? null,
              loadState: previewUrl ? "idle" : "unavailable",
            });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setAsyncState({ key: sourceKey, resolvedSrc: null, loadState: "unavailable" });
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    activeCacheKey,
    activeReader,
    localFilePath,
    managedRef,
    readLocalVideoPreviewUrl,
    readManagedVideoPreviewUrl,
    sourceKey,
  ]);

  if (srcKind === "invalid" || loadState === "unavailable") {
    return (
      <MarkdownMediaPlaceholder
        text={
          managedRef && !readManagedVideoPreviewUrl
            ? t("error.hostNotSupported")
            : t("app.previewUnavailable")
        }
      />
    );
  }

  if (loadState === "loading") {
    return <MarkdownMediaPlaceholder text={t("error.loading")} loading />;
  }

  if (!resolvedSrc) {
    return null;
  }

  return (
    <video
      className={cn(
        "my-3 block max-h-[28rem] w-full max-w-full rounded-md border border-border/40 bg-background/40 object-contain shadow-sm",
        className,
      )}
      src={resolvedSrc}
      controls
      preload="metadata"
      {...props}
      poster={undefined}
      onError={() => {
        forgetMarkdownMediaPreviewUrl(activeReader, activeCacheKey);
        setAsyncState({ key: sourceKey, resolvedSrc: null, loadState: "unavailable" });
      }}
    />
  );
});
