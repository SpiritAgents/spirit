import { Check } from "@spiritagent/icons/check";
import { Copy } from "@spiritagent/icons/copy";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { X } from "@spiritagent/icons/x";

import { Download } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { Button } from "./button.js";
import { DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS } from "./chrome.js";
import { cn } from "./cn.js";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./dialog.js";

// backdrop-filter cannot composite correctly during an ancestor opacity animation; the blur must
// live on the button itself.
export const IMAGE_PREVIEW_FLOATING_ACTION_BUTTON_CLASS = cn(
  "size-8 rounded-full border border-border/50 bg-background/55 text-foreground shadow-sm backdrop-blur-xl transition-[opacity,background-color,border-color] duration-200 ease-out hover:border-border/60 hover:bg-background/72 dark:border-white/12 dark:bg-input/30 dark:hover:bg-input/40 supports-[backdrop-filter]:bg-background/40 dark:supports-[backdrop-filter]:bg-input/25",
  DESKTOP_REDUCED_TRANSPARENCY_OPAQUE_CLASS,
);

/** The async clipboard API only accepts image/png; other formats are re-encoded through a canvas. */
export async function copyImageToClipboard(src: string): Promise<void> {
  const source = await (await fetch(src)).blob();
  let png = source;
  if (source.type !== "image/png") {
    const bitmap = await createImageBitmap(source);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Canvas 2D context unavailable");
      }
      context.drawImage(bitmap, 0, 0);
      png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (encoded) => (encoded ? resolve(encoded) : reject(new Error("PNG encode failed"))),
          "image/png",
        );
      });
    } finally {
      bitmap.close();
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/**
 * Cap preview CSS size at natural/devicePixelRatio (1:1 device pixels).
 * Max-only sizing (viewport / 70rem) can upscale Retina screenshots and soften edges.
 */
function computeImagePreviewCssSize(
  naturalWidth: number,
  naturalHeight: number,
): { width: number; height: number } {
  const dpr =
    typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  let cssW = Math.max(1, Math.floor(naturalWidth / dpr));
  let cssH = Math.max(1, Math.floor(naturalHeight / dpr));

  if (typeof window === "undefined") {
    return { width: cssW, height: cssH };
  }

  const maxW = Math.max(1, Math.floor(Math.min(window.innerWidth - 32, 70 * 16)));
  const maxH = Math.max(1, Math.floor(window.innerHeight - 32));
  const fit = Math.min(1, maxW / cssW, maxH / cssH);
  if (fit < 1) {
    cssW = Math.max(1, Math.floor(cssW * fit));
    cssH = Math.max(1, Math.floor(cssH * fit));
  }
  return { width: cssW, height: cssH };
}

export function useImagePreviewAspectRatio(
  src: string | null,
  active = true,
): CSSProperties | undefined {
  const [previewResult, setPreviewResult] = useState<{
    src: string | null;
    size: { width: number; height: number } | null;
  }>({ src: null, size: null });
  const previewSize = previewResult.src === src ? previewResult.size : null;

  useEffect(() => {
    let cancelled = false;
    if (!active || !src) {
      return () => {
        cancelled = true;
      };
    }

    let resizeRafId: number | null = null;
    const commitSize = () => {
      if (cancelled || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
        return;
      }
      const nextSize = computeImagePreviewCssSize(image.naturalWidth, image.naturalHeight);
      setPreviewResult((prev) =>
        prev.src === src &&
        prev.size?.width === nextSize.width &&
        prev.size?.height === nextSize.height
          ? prev
          : { src, size: nextSize },
      );
    };

    const image = new Image();
    image.onload = commitSize;
    image.onerror = () => {
      if (!cancelled) {
        setPreviewResult((prev) =>
          prev.src === src && prev.size === null ? prev : { src, size: null },
        );
      }
    };
    image.src = src;

    const onViewportChange = () => {
      if (
        cancelled ||
        image.naturalWidth <= 0 ||
        image.naturalHeight <= 0 ||
        resizeRafId !== null
      ) {
        return;
      }
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = null;
        commitSize();
      });
    };
    window.addEventListener("resize", onViewportChange, { passive: true });

    return () => {
      cancelled = true;
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
      }
      image.onload = null;
      image.onerror = null;
      window.removeEventListener("resize", onViewportChange);
    };
  }, [active, src]);

  return previewSize
    ? {
        width: previewSize.width,
        height: previewSize.height,
      }
    : undefined;
}

export type ImagePreviewDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  src: string | null;
  titleLabel?: string;
  closeLabel: string;
  copyLabel?: string;
  copiedLabel?: string;
  downloadLabel?: string;
  onSave?(): void;
  saving?: boolean;
};

export function ImagePreviewDialog({
  open,
  onOpenChange,
  src,
  titleLabel = "Image Preview",
  closeLabel,
  copyLabel,
  copiedLabel,
  downloadLabel,
  onSave,
  saving = false,
}: ImagePreviewDialogProps) {
  const viewerFrameStyle = useImagePreviewAspectRatio(src, open);
  const copiedScopeKey = `${open ? 1 : 0}:${src ?? ""}`;
  const [copiedForKey, setCopiedForKey] = useState<string | null>(null);
  const copied = copiedForKey === copiedScopeKey;
  const copyResetTimerRef = useRef<number | null>(null);
  const copyRequestIdRef = useRef(0);

  const clearCopyResetTimer = useCallback(() => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open || !src) {
      copyRequestIdRef.current += 1;
      clearCopyResetTimer();
    }
    return () => {
      copyRequestIdRef.current += 1;
      clearCopyResetTimer();
    };
  }, [clearCopyResetTimer, open, src]);

  const handleCopyImage = () => {
    if (!src) {
      return;
    }
    const requestId = ++copyRequestIdRef.current;
    const scopeKey = copiedScopeKey;
    clearCopyResetTimer();
    void copyImageToClipboard(src)
      .then(() => {
        if (copyRequestIdRef.current !== requestId) {
          return;
        }
        setCopiedForKey(scopeKey);
        copyResetTimerRef.current = window.setTimeout(() => {
          copyResetTimerRef.current = null;
          setCopiedForKey(null);
        }, 1500);
      })
      .catch((error: unknown) => {
        console.error("[spirit-ui] copy image to clipboard failed:", error);
      });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="w-auto max-w-none gap-0 border-0 bg-transparent p-0 shadow-none ring-0 sm:max-w-none"
      >
        <DialogTitle className="sr-only">{titleLabel}</DialogTitle>
        {src ? (
          <div
            data-slot="image-preview-frame"
            // Enforce minimum frame dimensions so floating Close and Copy/Download controls never
            // collide or clip on narrow/short images while keeping the img itself at its natural
            // DPR-aligned size without upscaling.
            className="pointer-events-auto relative inline-flex min-h-14 min-w-44 max-w-[calc(100vw-2rem)] items-center justify-center overflow-hidden rounded-[1.1rem] border border-border/45 bg-popover"
          >
            <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-center justify-between gap-2">
              <DialogClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "pointer-events-auto shrink-0",
                    IMAGE_PREVIEW_FLOATING_ACTION_BUTTON_CLASS,
                  )}
                  title={closeLabel}
                  aria-label={closeLabel}
                >
                  <X className="size-4" aria-hidden strokeWidth={1.75} />
                  <span className="sr-only">{closeLabel}</span>
                </Button>
              </DialogClose>
              {copyLabel || onSave ? (
                <div className="flex shrink-0 gap-2">
                  {copyLabel ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className={cn(
                        "pointer-events-auto",
                        IMAGE_PREVIEW_FLOATING_ACTION_BUTTON_CLASS,
                      )}
                      onClick={handleCopyImage}
                      title={copied ? (copiedLabel ?? copyLabel) : copyLabel}
                      aria-label={copied ? (copiedLabel ?? copyLabel) : copyLabel}
                    >
                      {copied ? (
                        <Check className="size-4" aria-hidden strokeWidth={1.75} />
                      ) : (
                        <Copy className="size-4" aria-hidden strokeWidth={1.75} />
                      )}
                    </Button>
                  ) : null}
                  {onSave ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className={cn(
                        "pointer-events-auto",
                        IMAGE_PREVIEW_FLOATING_ACTION_BUTTON_CLASS,
                      )}
                      onClick={() => void onSave()}
                      disabled={saving}
                      title={downloadLabel}
                      aria-label={downloadLabel}
                    >
                      {saving ? (
                        <LoaderCircle
                          className="size-4 animate-spin"
                          aria-hidden
                          strokeWidth={1.75}
                        />
                      ) : (
                        <Download className="size-4" aria-hidden strokeWidth={1.75} />
                      )}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <img
              src={src}
              alt=""
              style={viewerFrameStyle}
              className="block max-h-[calc(100vh-2rem)] max-w-[min(calc(100vw-2rem),70rem)] object-contain"
              draggable={false}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export const LOCAL_IMAGE_FLOATING_ACTION_BUTTON_CLASS = "spirit-floating-action-button";
