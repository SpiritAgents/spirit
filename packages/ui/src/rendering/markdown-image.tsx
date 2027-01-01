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
  parseMarkdownImageSrcSet,
  resolveMarkdownLocalImageFilePath,
} from "./markdown-local-image-src.js";
import { acquireLocalMediaPreview, useLocalMediaPreview } from "./use-local-media-preview.js";
import { MarkdownMediaPlaceholder } from "./markdown-media-placeholder.js";
import { cn } from "../cn.js";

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
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  localImageBaseDir?: string;
};

export const MarkdownImageSource = memo(function MarkdownImageSource({
  srcSet,
  media,
  sizes,
  type,
  readLocalImagePreviewDataUrl,
  localImageBaseDir,
}: ComponentPropsWithoutRef<"source"> & MarkdownImagePreviewProps) {
  // A picture source can override img.src. Only expose URLs returned by a preview reader.
  const candidates = useMemo(
    () =>
      parseMarkdownImageSrcSet(srcSet ?? "").flatMap(({ src, descriptor }) => {
        const path = resolveMarkdownLocalImageFilePath(src, localImageBaseDir);
        return path && readLocalImagePreviewDataUrl
          ? [{ reader: readLocalImagePreviewDataUrl, path, descriptor }]
          : [];
      }),
    [srcSet, readLocalImagePreviewDataUrl, localImageBaseDir],
  );
  const [resolved, setResolved] = useState<{ candidates: typeof candidates; value: string } | null>(
    null,
  );
  useEffect(() => {
    if (!candidates.length) return;
    let cancelled = false;
    const reads = candidates.map(({ reader, path, descriptor }) => ({
      ...acquireLocalMediaPreview(reader, path),
      descriptor,
    }));
    void Promise.all(
      reads.map(async ({ promise, descriptor }) => {
        const url = await promise;
        return url && descriptor ? url + " " + descriptor : url;
      }),
    ).then((parts) => {
      if (!cancelled) setResolved({ candidates, value: parts.filter(Boolean).join(", ") });
    });
    return () => {
      cancelled = true;
      for (const read of reads) read.release();
    };
  }, [candidates]);
  const value = resolved?.candidates === candidates ? resolved.value : undefined;
  return <source media={media} sizes={sizes} type={type} srcSet={value || undefined} />;
});

export const MarkdownImage = memo(function MarkdownImage({
  className,
  src,
  alt,
  width,
  height,
  style,
  title,
  readLocalImagePreviewDataUrl,
  localImageBaseDir,
}: ComponentPropsWithoutRef<"img"> & MarkdownImagePreviewProps) {
  const { t } = useTranslation();
  const inPicture = useContext(MarkdownPictureContext);
  const localFilePath =
    typeof src === "string" ? resolveMarkdownLocalImageFilePath(src, localImageBaseDir) : null;
  const { src: resolvedSrc, onError } = useLocalMediaPreview(
    localFilePath,
    readLocalImagePreviewDataUrl,
    "image",
  );
  if (resolvedSrc === undefined) {
    return <MarkdownMediaPlaceholder alt={alt} text={t("error.loading")} loading />;
  }

  const unavailableText = t("error.unavailable");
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
    title,
    style: { ...dimensionStyle, ...style },
  };
  if (!resolvedSrc) {
    return <MarkdownPictureFallback {...imageProps} unavailableText={unavailableText} />;
  }
  return <img src={resolvedSrc} loading="lazy" {...imageProps} onError={onError} />;
});
