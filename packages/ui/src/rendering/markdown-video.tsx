import { memo, type ComponentPropsWithoutRef } from "react";
import { useTranslation } from "react-i18next";

import type { ReadLocalVideoPreview } from "./media-types.js";
import { resolveMarkdownLocalImageFilePath } from "./markdown-local-image-src.js";
import { useLocalMediaPreview } from "./use-local-media-preview.js";
import { MarkdownMediaPlaceholder } from "./markdown-media-placeholder.js";
import { cn } from "../cn.js";

export const MarkdownVideo = memo(function MarkdownVideo({
  className,
  src,
  readLocalVideoPreviewUrl,
  localImageBaseDir,
  width,
  height,
  title,
}: ComponentPropsWithoutRef<"video"> & {
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  localImageBaseDir?: string;
}) {
  const { t } = useTranslation();
  const localFilePath =
    typeof src === "string" ? resolveMarkdownLocalImageFilePath(src, localImageBaseDir) : null;
  const { src: resolvedSrc, onError } = useLocalMediaPreview(
    localFilePath,
    readLocalVideoPreviewUrl,
    "video",
  );
  if (resolvedSrc === undefined)
    return <MarkdownMediaPlaceholder text={t("error.loading")} loading />;
  if (!resolvedSrc) return <MarkdownMediaPlaceholder text={t("app.previewUnavailable")} />;

  return (
    <video
      className={cn(
        "my-3 block max-h-[28rem] w-full max-w-full rounded-md border border-border/40 bg-background/40 object-contain shadow-sm",
        className,
      )}
      src={resolvedSrc}
      controls
      preload="metadata"
      width={width}
      height={height}
      title={title}
      onError={onError}
    />
  );
});
