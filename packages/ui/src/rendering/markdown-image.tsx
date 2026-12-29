import {
  createContext,
  memo,
  useContext,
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
import { MarkdownMediaPlaceholder } from "./markdown-media-placeholder.js";
import { cn } from "../cn.js";

export type ReadManagedImagePreviewDataUrl = (reference: string) => Promise<string | null>;
type ImageLoadState = "idle" | "loading" | "unavailable";

export const MarkdownPictureContext = createContext(false);

// A picture needs a live img even when its fallback is blocked. A transparent pixel
// gives us a load event when a media change leaves no matching source.
const emptyPictureSrc =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7#unavailable";

function MarkdownPictureFallback({
  unavailableText,
  ...props
}: ComponentPropsWithoutRef<"img"> & { unavailableText: string }) {
  const [hasPreview, setHasPreview] = useState(false);
  return (
    <>
      <img
        {...props}
        src={emptyPictureSrc}
        loading="eager"
        style={hasPreview ? props.style : { display: "none" }}
        onLoad={({ currentTarget }) => setHasPreview(currentTarget.currentSrc !== emptyPictureSrc)}
        onError={() => setHasPreview(false)}
      />
      {!hasPreview && <MarkdownMediaPlaceholder alt={props.alt} text={unavailableText} />}
    </>
  );
}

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
  media,
  sizes,
  type,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
}: ComponentPropsWithoutRef<"source"> & MarkdownImagePreviewProps) {
  // A picture source can override img.src. Only expose URLs returned by a preview reader.
  const candidates = useMemo(
    () =>
      parseMarkdownImageSrcSet(srcSet ?? "").flatMap(({ src, descriptor }) => {
        const managed = isManagedGeneratedImageRef(src);
        const reader = managed ? readManagedImagePreviewDataUrl : readLocalImagePreviewDataUrl;
        const key = managed
          ? src
          : resolveMarkdownLocalImageFilePath(src, localImageBaseDir, localImageAllowedRootDir);
        return reader && key ? [{ reader, key, suffix: descriptor ? ` ${descriptor}` : "" }] : [];
      }),
    [
      srcSet,
      readManagedImagePreviewDataUrl,
      readLocalImagePreviewDataUrl,
      localImageBaseDir,
      localImageAllowedRootDir,
    ],
  );
  const cachedSrcSet = useMemo(() => {
    const parts: string[] = [];
    for (const { reader, key, suffix } of candidates) {
      const url = readCachedMarkdownMediaPreviewUrl(reader, key);
      if (!url) return undefined;
      parts.push(url + suffix);
    }
    return parts.join(", ");
  }, [candidates]);
  const [resolved, setResolved] = useState<{ candidates: typeof candidates; value: string } | null>(
    null,
  );

  useEffect(() => {
    if (cachedSrcSet !== undefined) return;
    let cancelled = false;
    void Promise.all(
      candidates.map(async ({ reader, key, suffix }) => {
        try {
          const url = await loadCachedMarkdownMediaPreviewUrl(reader, key);
          return url ? url + suffix : null;
        } catch {
          return null;
        }
      }),
    ).then((parts) => {
      if (!cancelled) {
        setResolved({ candidates, value: parts.filter(Boolean).join(", ") });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [candidates, cachedSrcSet]);

  const value = cachedSrcSet ?? (resolved?.candidates === candidates ? resolved.value : undefined);
  return <source media={media} sizes={sizes} type={type} srcSet={value || undefined} />;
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
  const inPicture = useContext(MarkdownPictureContext);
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

  const initialLoadState: ImageLoadState =
    !normalizedSrc || srcKind === "invalid" || cachedSrc !== null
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
  const resolvedSrc = matchingAsync ? matchingAsync.resolvedSrc : cachedSrc;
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

  if (loadState === "loading") {
    return <MarkdownMediaPlaceholder alt={alt} text={t("error.loading")} loading />;
  }

  const unavailableText =
    managedRef && !readManagedImagePreviewDataUrl
      ? t("error.hostNotSupported")
      : t("error.unavailable");
  if (!resolvedSrc && !inPicture) {
    return <MarkdownMediaPlaceholder alt={alt} text={unavailableText} />;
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

  const imageProps = {
    className: cn(
      "my-3 block max-h-[28rem] w-auto max-w-full rounded-md border border-border/40 bg-background/40 object-contain",
      DESKTOP_ELEVATION_SHADOW_SM,
      className,
    ),
    alt,
    ...props,
    srcSet: undefined,
    style: { ...dimensionStyle, ...style },
  };
  if (!resolvedSrc) {
    return <MarkdownPictureFallback {...imageProps} unavailableText={unavailableText} />;
  }
  return (
    <img
      src={resolvedSrc}
      loading="lazy"
      {...imageProps}
      onError={() => {
        forgetMarkdownMediaPreviewUrl(activeReader, activeCacheKey);
        setAsyncState({ key: sourceKey, resolvedSrc: null, loadState: "unavailable" });
      }}
    />
  );
});
