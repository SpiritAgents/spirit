import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import { cn } from "@spiritagent/ui/cn";
import {
  isPreviewableImagePath,
  isPreviewableVideoPath,
  readCachedLocalFilePreviewDataUrl,
  rememberLocalFilePreviewDataUrl,
} from "@spiritagent/ui/composer";
import { isManagedGeneratedVideoRef } from "@spiritagent/ui/rendering/managed-generated-asset";

import { LocalImagePreviewDialog } from "@/components/local-image-preview-dialog";
import { generatedMediaLayout } from "@/lib/generated-media-layout";
import { getToolCallSummaryParts } from "@/lib/tool-call-display";
import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
  ReadManagedVideoPreview,
  SaveLocalImageAs,
} from "./tool-call-types";

type Artifact = NonNullable<ToolBlockSnapshot["artifact"]>;
type PreviewActions = {
  readLocalImagePreviewDataUrl: ReadLocalImagePreview;
  readLocalVideoPreviewUrl: ReadLocalVideoPreview;
  readManagedVideoPreviewUrl: ReadManagedVideoPreview;
  saveLocalImageAs: SaveLocalImageAs;
};

type GeneratedImage = { path: string; src: string };
const GeneratedImagePreviewContext = createContext<((image: GeneratedImage) => void) | null>(null);

// The selected image outlives its virtual row, including when completed work folds.
export function GeneratedImagePreviewHost({
  children,
  scopeKey = "",
  saveLocalImageAs,
}: {
  children: ReactNode;
  scopeKey?: string;
  saveLocalImageAs: SaveLocalImageAs;
}) {
  const [image, setImage] = useState<(GeneratedImage & { scopeKey: string }) | null>(null);
  const openImage = useCallback(
    (next: GeneratedImage) => setImage({ ...next, scopeKey }),
    [scopeKey],
  );
  // Reset only the dialog, not the virtual list, when the conversation changes.
  if (image && image.scopeKey !== scopeKey) setImage(null);
  return (
    <GeneratedImagePreviewContext.Provider value={openImage}>
      {children}
      {image ? (
        <GeneratedImageDialog
          image={image}
          saveLocalImageAs={saveLocalImageAs}
          onClose={() => setImage(null)}
        />
      ) : null}
    </GeneratedImagePreviewContext.Provider>
  );
}

function GeneratedImageDialog({
  image,
  saveLocalImageAs,
  onClose,
}: {
  image: GeneratedImage;
  saveLocalImageAs: SaveLocalImageAs;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const saveImage = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await saveLocalImageAs(image.path);
    } finally {
      setSaving(false);
    }
  };

  return (
    <LocalImagePreviewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      previewDataUrl={image.src}
      onSave={saveImage}
      saving={saving}
    />
  );
}

function GeneratedAssetPreview({
  path,
  artifact,
  aspectRatio,
  generating,
  progress,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  readManagedVideoPreviewUrl,
}: Omit<PreviewActions, "saveLocalImageAs"> & {
  path: string;
  artifact: Artifact;
  aspectRatio: number;
  generating: boolean;
  progress: string;
}) {
  const { t } = useTranslation();
  const image = artifact === "image";
  const read = image
    ? isPreviewableImagePath(path) && readLocalImagePreviewDataUrl
    : isManagedGeneratedVideoRef(path)
      ? readManagedVideoPreviewUrl
      : isPreviewableVideoPath(path) && readLocalVideoPreviewUrl;
  // Each mounted preview is keyed by its asset. A sibling reader may fill the shared cache
  // while this read is pending, including when our read eventually returns no data.
  const [ownPreview, setOwnPreview] = useState<string | null>();
  const src = (read && readCachedLocalFilePreviewDataUrl(path)) || ownPreview;
  const openImage = useContext(GeneratedImagePreviewContext);
  useEffect(() => {
    if (!read || readCachedLocalFilePreviewDataUrl(path)) return;
    let cancelled = false;
    void read(path)
      .then((url) => {
        if (cancelled) return;
        // Blob URLs belong to the runtime cache and can be revoked on eviction.
        if (url && !url.startsWith("blob:")) rememberLocalFilePreviewDataUrl(path, url);
        setOwnPreview(url);
      })
      .catch(() => {
        if (!cancelled) setOwnPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [path, read]);

  const frame =
    "relative w-full overflow-hidden rounded-md border border-border/45 bg-muted/20 transition-colors duration-200 motion-reduce:transition-none";
  if (!src) {
    const pending = generating || (read && src === undefined);
    return (
      <div className="min-w-0">
        <div className={frame} style={{ aspectRatio }}>
          <div className="flex size-full items-center justify-center px-4 text-center">
            <span
              role="status"
              className={cn(
                "text-sm font-normal",
                pending ? "spirit-thinking-shimmer-text" : "text-muted-foreground",
              )}
            >
              {pending ? progress : t("app.previewUnavailable")}
            </span>
          </div>
        </div>
        {!pending && path ? (
          <p className="mt-2 truncate font-mono text-[11px] text-muted-foreground" title={path}>
            {path}
          </p>
        ) : null}
      </div>
    );
  }
  if (!image) {
    return (
      <div className={frame} style={{ aspectRatio }}>
        <video src={src} className="size-full object-contain" controls preload="metadata" />
      </div>
    );
  }
  return (
    <button
      type="button"
      style={{ aspectRatio }}
      className={cn(
        frame,
        "group/image-card cursor-zoom-in outline-none hover:border-border/70 focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
      aria-label={t("app.viewLargeImage")}
      onClick={() => openImage?.({ path, src })}
    >
      <img
        src={src}
        alt=""
        className="size-full object-contain transition-transform duration-300 group-hover/image-card:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover/image-card:scale-100"
        draggable={false}
      />
    </button>
  );
}

export function GeneratedMediaToolCard({
  tool,
  saveLocalImageAs,
  ...actions
}: PreviewActions & {
  tool: ToolBlockSnapshot;
}) {
  const { t } = useTranslation();
  const hasPreviewHost = useContext(GeneratedImagePreviewContext) !== null;
  const { artifact } = tool;
  if (!artifact) return null;
  const headline = getToolCallSummaryParts(tool).headline;
  const progress = getToolCallSummaryParts({ ...tool, phase: "running" }).headline;
  const { assets, aspectRatio } = generatedMediaLayout(tool);
  const failed = tool.phase === "failed";
  const card = (
    <div className="w-full max-w-[min(28rem,100%)] py-1" role="group" aria-label={headline}>
      {assets.length ? (
        <div className={cn("grid gap-2", assets.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
          {assets.map((path) => (
            <GeneratedAssetPreview
              key={`${artifact}:${path}`}
              artifact={artifact}
              aspectRatio={aspectRatio}
              path={path}
              generating={toolCallPhaseShowsShimmer(tool.phase)}
              progress={progress}
              {...actions}
            />
          ))}
        </div>
      ) : null}
      {failed ? (
        <div
          role="alert"
          className={cn(
            "rounded-md border border-border/45 bg-muted/20 px-3 py-2.5 text-muted-foreground",
            assets.length > 0 && "mt-2",
          )}
        >
          <p className="text-[13px] font-normal leading-relaxed">
            {t(artifact === "image" ? "tool.imageGenFailed" : "tool.videoGenFailed")}
          </p>
          {tool.outputExcerpt ? (
            <pre
              data-spirit-selectable="text"
              className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
            >
              {tool.outputExcerpt}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  // Standalone tool cards have no conversation list to own the dialog.
  return artifact === "image" && !hasPreviewHost ? (
    <GeneratedImagePreviewHost saveLocalImageAs={saveLocalImageAs}>
      {card}
    </GeneratedImagePreviewHost>
  ) : (
    card
  );
}
