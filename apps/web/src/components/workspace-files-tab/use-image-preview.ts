import { useEffect, useState } from "react";

import type { ReadLocalImagePreview } from "@/components/tool-call/tool-call-types";
import type { WorkspaceImagePreviewState } from "@/components/workspace-image-preview-pane";

export function useImagePreview(
  imagePreviewPath: string | null,
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview,
) {
  const [imagePreviewResult, setImagePreviewResult] = useState<{
    path: string | null;
    dataUrl: string | null;
    state: WorkspaceImagePreviewState;
  }>({ path: null, dataUrl: null, state: "loading" });

  const imagePreviewDataUrl =
    imagePreviewResult.path === imagePreviewPath ? imagePreviewResult.dataUrl : null;
  const imagePreviewState: WorkspaceImagePreviewState = !imagePreviewPath
    ? "loading"
    : !readLocalImagePreviewDataUrl
      ? "unavailable"
      : imagePreviewResult.path === imagePreviewPath
        ? imagePreviewResult.state
        : "loading";

  useEffect(() => {
    if (!imagePreviewPath || !readLocalImagePreviewDataUrl) {
      return;
    }
    let cancelled = false;
    void readLocalImagePreviewDataUrl(imagePreviewPath)
      .then((dataUrl) => {
        if (cancelled) {
          return;
        }
        setImagePreviewResult({
          path: imagePreviewPath,
          dataUrl,
          state: dataUrl ? "ready" : "unavailable",
        });
      })
      .catch(() => {
        if (!cancelled) {
          setImagePreviewResult({ path: imagePreviewPath, dataUrl: null, state: "unavailable" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [imagePreviewPath, readLocalImagePreviewDataUrl]);

  return { imagePreviewDataUrl, imagePreviewState };
}
