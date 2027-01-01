import { useMemo } from "react";
import { useLocalMediaPreview } from "@spiritagent/ui/rendering/use-local-media-preview";

import type { ReadLocalImagePreview } from "@/components/tool-call/tool-call-types";
import type { WorkspaceImagePreviewState } from "@/components/workspace-image-preview-pane";

import type { LoadedDoc } from "./types";

export function useImagePreview(
  image: Extract<LoadedDoc, { status: "image" }> | null,
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview,
) {
  // Do not share a pending read from a previous revision of this document.
  const reader = useMemo(
    () =>
      image && readLocalImagePreviewDataUrl
        ? () => readLocalImagePreviewDataUrl(image.absolutePath)
        : undefined,
    [image, readLocalImagePreviewDataUrl],
  );
  const { src } = useLocalMediaPreview(image?.absolutePath ?? null, reader, "image");
  const imagePreviewState: WorkspaceImagePreviewState =
    !image || src === undefined ? "loading" : src ? "ready" : "unavailable";
  return { imagePreviewDataUrl: src ?? null, imagePreviewState };
}
