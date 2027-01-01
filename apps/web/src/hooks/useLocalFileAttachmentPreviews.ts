import { useEffect, useEffectEvent, useRef, type Dispatch, type SetStateAction } from "react";

import {
  type ComposerLocalFileAttachmentView,
  isPreviewableImagePath,
  normalizeSlashPath,
} from "@spiritagent/ui/composer";

import type { ReadLocalImagePreview } from "@spiritagent/ui/rendering/media-types";
import { isLocalFilePath } from "@spiritagent/ui/rendering/markdown-local-image-src";

export function useLocalFileAttachmentPreviews(
  attachments: readonly ComposerLocalFileAttachmentView[],
  setAttachments: Dispatch<SetStateAction<ComposerLocalFileAttachmentView[]>>,
  readLocalImagePreviewDataUrl: ReadLocalImagePreview | undefined,
): void {
  const requests = useRef(new Map<string, Promise<string | null>>());
  const applyAttachmentsUpdate = useEffectEvent(
    (
      updater: (current: ComposerLocalFileAttachmentView[]) => ComposerLocalFileAttachmentView[],
    ) => {
      setAttachments(updater);
    },
  );

  useEffect(() => {
    if (!readLocalImagePreviewDataUrl) return;
    const active = requests.current;
    return () => active.clear();
  }, [readLocalImagePreviewDataUrl]);

  const missing = new Set<string>();
  for (const attachment of attachments) {
    if (
      !attachment.previewDataUrl &&
      attachment.isImage &&
      isLocalFilePath(attachment.path) &&
      isPreviewableImagePath(attachment.path)
    ) {
      missing.add(normalizeSlashPath(attachment.path));
    }
  }
  const missingPreviewKey = [...missing].join("\0");

  useEffect(() => {
    if (!readLocalImagePreviewDataUrl) return;
    const active = requests.current;
    const paths = new Set(missingPreviewKey ? missingPreviewKey.split("\0") : []);
    // A removed attachment must not overwrite a newly attached file at the same path.
    for (const path of active.keys()) {
      if (!paths.has(path)) active.delete(path);
    }
    for (const path of paths) {
      // Keep failed requests until removal or a reader change to avoid a retry storm.
      if (active.has(path)) continue;
      const request = readAttachment(readLocalImagePreviewDataUrl, path);
      active.set(path, request);
      void request.then((previewDataUrl) => {
        if (!previewDataUrl || active.get(path) !== request) return;
        applyAttachmentsUpdate((current) => {
          let changed = false;
          const next = current.map((item) => {
            if (item.previewDataUrl || normalizeSlashPath(item.path) !== path) return item;
            changed = true;
            return { ...item, previewDataUrl };
          });
          return changed ? next : current;
        });
      });
    }
  }, [missingPreviewKey, readLocalImagePreviewDataUrl]);
}

async function readAttachment(reader: ReadLocalImagePreview, path: string): Promise<string | null> {
  try {
    return await reader(path);
  } catch {
    return null;
  }
}
