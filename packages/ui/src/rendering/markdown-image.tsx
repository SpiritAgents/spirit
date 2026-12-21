import {
  memo,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ComponentPropsWithoutRef,
} from "react";
import { useTranslation } from "react-i18next";

import type { ReadLocalImagePreview } from "./media-types.js";
import { DESKTOP_ELEVATION_SHADOW_SM } from "../chrome.js";
import {
  classifyMarkdownImageSrc,
  parseMarkdownImageSrcSet,
  resolveMarkdownLocalImageFilePath,
} from "./markdown-local-image-src.js";
import {
  forgetMarkdownMediaPreviewUrl,
  loadCachedMarkdownMediaPreviewUrl,
  readCachedMarkdownMediaPreviewUrl,
} from "./markdown-media-preview-cache.js";
import { isManagedGeneratedImageRef } from "./managed-generated-asset.js";
import { cn } from "../cn.js";

export type ReadManagedImagePreviewDataUrl = (reference: string) => Promise<string | null>;
type ImageLoadState = "idle" | "loading" | "unavailable";

// A CSS width rule (e.g. the sizing classes below) beats the HTML width/height presentation
// attributes, so markdown-declared dimensions must be re-applied as inline style.
function toCssLength(value: string | number | undefined): string | number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "number") {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return /^\d+(?:\.\d+)?$/u.test(trimmed) ? Number(trimmed) : trimmed;
}

type MarkdownImagePreviewProps = {
  readManagedImagePreviewDataUrl?: ReadManagedImagePreviewDataUrl;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  localImageBaseDir?: string;
  localImageAllowedRootDir?: string;
};

export const MarkdownImageSource = memo(function MarkdownImageSource({
  srcSet,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
  ...props
}: ComponentPropsWithoutRef<"source"> & MarkdownImagePreviewProps) {
  const classifiedCandidates = useMemo(
    () =>
      parseMarkdownImageSrcSet(srcSet ?? "").map(({ src, descriptor }) => ({
        src,
        descriptor,
        kind: classifyMarkdownImageSrc(src),
      })),
    [srcSet],
  );
  const needsAsyncResolve = classifiedCandidates.some(
    ({ kind }) => kind === "managed" || kind === "local",
  );
  const syncSrcSet = useMemo(() => {
    if (!needsAsyncResolve) {
      const remoteCandidates = classifiedCandidates
        .filter(({ kind }) => kind === "remote")
        .map(({ src, descriptor }) => `${src}${descriptor ? ` ${descriptor}` : ""}`);
      return remoteCandidates.length > 0 ? remoteCandidates.join(", ") : undefined;
    }
    // Check if every async candidate is already present in the preview cache.
    const cachedParts: string[] = [];
    for (const { src, descriptor, kind } of classifiedCandidates) {
      if (kind === "remote") {
        cachedParts.push(`${src}${descriptor ? ` ${descriptor}` : ""}`);
      } else if (kind === "managed" && isManagedGeneratedImageRef(src)) {
        const hit = readCachedMarkdownMediaPreviewUrl(readManagedImagePreviewDataUrl, src);
        if (hit === null) {
          return undefined;
        }
        cachedParts.push(`${hit}${descriptor ? ` ${descriptor}` : ""}`);
      } else if (kind === "local") {
        const filePath = resolveMarkdownLocalImageFilePath(
          src,
          localImageBaseDir,
          localImageAllowedRootDir,
        );
        if (!filePath) {
          continue;
        }
        const hit = readCachedMarkdownMediaPreviewUrl(readLocalImagePreviewDataUrl, filePath);
        if (hit === null) {
          return undefined;
        }
        cachedParts.push(`${hit}${descriptor ? ` ${descriptor}` : ""}`);
      }
    }
    return cachedParts.length > 0 ? cachedParts.join(", ") : undefined;
  }, [
    classifiedCandidates,
    localImageAllowedRootDir,
    localImageBaseDir,
    needsAsyncResolve,
    readLocalImagePreviewDataUrl,
    readManagedImagePreviewDataUrl,
  ]);

  const requestKey = `${srcSet ?? ""}\u0000${localImageBaseDir ?? ""}\u0000${localImageAllowedRootDir ?? ""}`;
  const [resolved, setResolved] = useState<{ key: string; value: string } | null>(null);

  useEffect(() => {
    if (!needsAsyncResolve || syncSrcSet !== undefined) {
      return;
    }
    let cancelled = false;
    void Promise.all(
      classifiedCandidates.map(async ({ src, descriptor, kind }) => {
        let resolvedSrc: string | null = null;
        try {
          if (kind === "remote") {
            resolvedSrc = src;
          } else if (
            kind === "managed" &&
            isManagedGeneratedImageRef(src) &&
            readManagedImagePreviewDataUrl
          ) {
            resolvedSrc = await loadCachedMarkdownMediaPreviewUrl(
              readManagedImagePreviewDataUrl,
              src,
            );
          } else if (kind === "local" && readLocalImagePreviewDataUrl) {
            const filePath = resolveMarkdownLocalImageFilePath(
              src,
              localImageBaseDir,
              localImageAllowedRootDir,
            );
            if (filePath) {
              resolvedSrc = await loadCachedMarkdownMediaPreviewUrl(
                readLocalImagePreviewDataUrl,
                filePath,
              );
            }
          }
        } catch {
          return null;
        }
        return resolvedSrc ? `${resolvedSrc}${descriptor ? ` ${descriptor}` : ""}` : null;
      }),
    ).then((candidates) => {
      if (!cancelled) {
        setResolved({
          key: requestKey,
          value: candidates.filter((candidate) => candidate !== null).join(", "),
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    classifiedCandidates,
    localImageAllowedRootDir,
    localImageBaseDir,
    needsAsyncResolve,
    readLocalImagePreviewDataUrl,
    readManagedImagePreviewDataUrl,
    requestKey,
    syncSrcSet,
  ]);

  // Picture sources override img.src; unresolved local candidates must not reach the browser.
  const effectiveSrcSet =
    syncSrcSet !== undefined
      ? syncSrcSet
      : needsAsyncResolve
        ? resolved?.key === requestKey
          ? resolved.value || undefined
          : undefined
        : undefined;

  return <source {...props} srcSet={effectiveSrcSet} />;
});

export const MarkdownImage = memo(function MarkdownImage({
  className,
  src,
  alt,
  width,
  height,
  style,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
  ...props
}: ComponentPropsWithoutRef<"img"> & MarkdownImagePreviewProps) {
  const { t } = useTranslation();
  const normalizedSrc = typeof src === "string" && src.trim().length > 0 ? src.trim() : null;
  const srcKind = normalizedSrc ? classifyMarkdownImageSrc(normalizedSrc) : "invalid";
  const managedRef =
    normalizedSrc && isManagedGeneratedImageRef(normalizedSrc) ? normalizedSrc : null;
  const localFilePath =
    srcKind === "local" && normalizedSrc
      ? resolveMarkdownLocalImageFilePath(
          normalizedSrc,
          localImageBaseDir,
          localImageAllowedRootDir,
        )
      : null;

  const activeReader = managedRef ? readManagedImagePreviewDataUrl : readLocalImagePreviewDataUrl;
  const activeCacheKey = managedRef ?? localFilePath;
  const cachedSrc = readCachedMarkdownMediaPreviewUrl(activeReader, activeCacheKey);

  const initialResolvedSrc = srcKind === "remote" ? normalizedSrc : cachedSrc;
  const initialLoadState: ImageLoadState =
    !normalizedSrc || srcKind === "invalid" || srcKind === "remote" || cachedSrc !== null
      ? "idle"
      : managedRef
        ? !readManagedImagePreviewDataUrl
          ? "unavailable"
          : "loading"
        : !localFilePath || !readLocalImagePreviewDataUrl
          ? "unavailable"
          : "loading";
  const sourceKey = `${normalizedSrc ?? ""}\u0000${srcKind}\u0000${managedRef ?? ""}\u0000${localFilePath ?? ""}\u0000${Boolean(readManagedImagePreviewDataUrl)}\u0000${Boolean(readLocalImagePreviewDataUrl)}`;
  const [asyncState, setAsyncState] = useState<{
    key: string;
    resolvedSrc: string | null;
    loadState: ImageLoadState;
  } | null>(null);

  const matchingAsync = asyncState?.key === sourceKey ? asyncState : null;
  const resolvedSrc = matchingAsync ? matchingAsync.resolvedSrc : initialResolvedSrc;
  const loadState = matchingAsync ? matchingAsync.loadState : initialLoadState;

  useEffect(() => {
    if (readCachedMarkdownMediaPreviewUrl(activeReader, activeCacheKey) !== null) {
      return;
    }
    let cancelled = false;
    if (managedRef && readManagedImagePreviewDataUrl) {
      void loadCachedMarkdownMediaPreviewUrl(readManagedImagePreviewDataUrl, managedRef)
        .then((dataUrl: string | null) => {
          if (!cancelled) {
            setAsyncState({
              key: sourceKey,
              resolvedSrc: dataUrl ?? null,
              loadState: dataUrl ? "idle" : "unavailable",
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

    if (localFilePath && readLocalImagePreviewDataUrl) {
      void loadCachedMarkdownMediaPreviewUrl(readLocalImagePreviewDataUrl, localFilePath)
        .then((dataUrl: string | null) => {
          if (!cancelled) {
            setAsyncState({
              key: sourceKey,
              resolvedSrc: dataUrl ?? null,
              loadState: dataUrl ? "idle" : "unavailable",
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
    readLocalImagePreviewDataUrl,
    readManagedImagePreviewDataUrl,
    sourceKey,
  ]);

  const normalizedAlt = typeof alt === "string" ? alt.trim() : "";
  const placeholderClassName =
    "my-3 flex min-h-28 w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border/50 bg-muted/20 px-3 text-center text-xs text-muted-foreground";

  if (srcKind === "invalid" || loadState === "unavailable") {
    const statusText =
      managedRef && !readManagedImagePreviewDataUrl
        ? t("error.hostNotSupported")
        : t("error.unavailable");
    return (
      <span
        role="img"
        aria-label={normalizedAlt ? `${normalizedAlt} — ${statusText}` : statusText}
        className={placeholderClassName}
      >
        <span aria-hidden>{statusText}</span>
        {normalizedAlt ? (
          <span aria-hidden className="max-w-full truncate text-foreground-subtle">
            {normalizedAlt}
          </span>
        ) : null}
      </span>
    );
  }

  if (loadState === "loading") {
    const loadingText = t("error.loading");
    const statusLabel = normalizedAlt ? `${normalizedAlt} — ${loadingText}` : loadingText;
    return (
      <span role="status" className={placeholderClassName}>
        {normalizedAlt ? (
          <>
            <span className="sr-only">{statusLabel}</span>
            <span aria-hidden>{loadingText}</span>
          </>
        ) : (
          loadingText
        )}
      </span>
    );
  }

  if (!resolvedSrc) {
    return null;
  }

  const dimensionStyle: CSSProperties = {};
  const cssWidth = toCssLength(width);
  const cssHeight = toCssLength(height);
  if (cssWidth !== undefined) {
    dimensionStyle.width = cssWidth;
  }
  if (cssHeight !== undefined) {
    dimensionStyle.height = cssHeight;
  }

  return (
    <img
      className={cn(
        "my-3 block max-h-[28rem] w-auto max-w-full rounded-md border border-border/40 bg-background/40 object-contain",
        DESKTOP_ELEVATION_SHADOW_SM,
        className,
      )}
      src={resolvedSrc}
      alt={alt}
      loading="lazy"
      {...props}
      style={{ ...dimensionStyle, ...style }}
      onError={() => {
        forgetMarkdownMediaPreviewUrl(activeReader, activeCacheKey);
        setAsyncState({ key: sourceKey, resolvedSrc: null, loadState: "unavailable" });
      }}
    />
  );
});
