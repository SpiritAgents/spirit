import { useEffect, useEffectEvent, useRef, type Dispatch, type SetStateAction } from "react";

import type { ComposerLocalFileAttachmentView } from "@spiritagent/ui/composer";
import {
  isPreviewableImagePath,
  normalizeSlashPath,
  readCachedLocalFilePreviewDataUrl,
  rememberLocalFilePreviewDataUrl,
} from "@spiritagent/ui/composer";

type ReadLocalImagePreview = (filePath: string) => Promise<string | null>;

export function useLocalFileAttachmentPreviews(
  attachments: readonly ComposerLocalFileAttachmentView[],
  setAttachments: Dispatch<SetStateAction<ComposerLocalFileAttachmentView[]>>,
  readLocalImagePreviewDataUrl: ReadLocalImagePreview | undefined,
): void {
  const mountedRef = useRef(false);
  const activeReaderRef = useRef<ReadLocalImagePreview | undefined>(readLocalImagePreviewDataUrl);
  const activeMissingPathsRef = useRef<Set<string>>(new Set());
  const inFlightPathsRef = useRef<Set<string>>(new Set());
  const failedPathsRef = useRef<Set<string>>(new Set());

  const applyAttachmentsUpdate = useEffectEvent(
    (
      updater: (current: ComposerLocalFileAttachmentView[]) => ComposerLocalFileAttachmentView[],
    ) => {
      setAttachments(updater);
    },
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cachedBackfillPaths: string[] = [];
  const missingPreviewPaths: string[] = [];
  const seenCached = new Set<string>();
  const seenMissing = new Set<string>();

  for (const attachment of attachments) {
    if (attachment.previewDataUrl) {
      continue;
    }
    const normalizedPath = normalizeSlashPath(attachment.path);
    const cachedPreview = readCachedLocalFilePreviewDataUrl(attachment.path);
    if (cachedPreview) {
      if (!seenCached.has(normalizedPath)) {
        seenCached.add(normalizedPath);
        cachedBackfillPaths.push(normalizedPath);
      }
      continue;
    }
    if (!attachment.isImage || !isPreviewableImagePath(attachment.path)) {
      continue;
    }
    if (!seenMissing.has(normalizedPath)) {
      seenMissing.add(normalizedPath);
      missingPreviewPaths.push(normalizedPath);
    }
  }

  const cachedBackfillKey = cachedBackfillPaths.join("\0");
  const missingPreviewKey = missingPreviewPaths.join("\0");

  useEffect(() => {
    if (activeReaderRef.current !== readLocalImagePreviewDataUrl) {
      activeReaderRef.current = readLocalImagePreviewDataUrl;
      inFlightPathsRef.current.clear();
      failedPathsRef.current.clear();
    }

    if (!readLocalImagePreviewDataUrl) {
      activeMissingPathsRef.current = new Set();
      return;
    }

    const missingSet = new Set(missingPreviewKey ? missingPreviewKey.split("\0") : []);
    activeMissingPathsRef.current = missingSet;
    for (const failedPath of failedPathsRef.current) {
      if (!missingSet.has(failedPath)) {
        failedPathsRef.current.delete(failedPath);
      }
    }

    if (cachedBackfillKey) {
      const cachedUpdates = new Map<string, string>();
      for (const normalizedPath of cachedBackfillKey.split("\0")) {
        const cachedPreview = readCachedLocalFilePreviewDataUrl(normalizedPath);
        if (cachedPreview) {
          cachedUpdates.set(normalizedPath, cachedPreview);
        }
      }
      if (cachedUpdates.size > 0) {
        applyAttachmentsUpdate((current) => {
          let changed = false;
          const next = current.map((item) => {
            if (item.previewDataUrl) {
              return item;
            }
            const cachedPreview = cachedUpdates.get(normalizeSlashPath(item.path));
            if (!cachedPreview) {
              return item;
            }
            changed = true;
            return { ...item, previewDataUrl: cachedPreview };
          });
          return changed ? next : current;
        });
      }
    }

    const reader = readLocalImagePreviewDataUrl;
    for (const normalizedPath of missingSet) {
      if (
        inFlightPathsRef.current.has(normalizedPath) ||
        failedPathsRef.current.has(normalizedPath)
      ) {
        continue;
      }

      inFlightPathsRef.current.add(normalizedPath);
      let request: Promise<string | null>;
      try {
        request = Promise.resolve(reader(normalizedPath));
      } catch (error) {
        request = Promise.reject(error);
      }

      void request.then(
        (previewDataUrl) => {
          if (activeReaderRef.current === reader) {
            inFlightPathsRef.current.delete(normalizedPath);
          }
          if (!previewDataUrl) {
            if (
              mountedRef.current &&
              activeReaderRef.current === reader &&
              activeMissingPathsRef.current.has(normalizedPath)
            ) {
              failedPathsRef.current.add(normalizedPath);
            }
            return;
          }

          rememberLocalFilePreviewDataUrl(normalizedPath, previewDataUrl);

          if (!mountedRef.current || activeReaderRef.current !== reader) {
            return;
          }

          applyAttachmentsUpdate((current) => {
            let changed = false;
            const next = current.map((item) => {
              if (
                normalizeSlashPath(item.path) === normalizedPath &&
                item.previewDataUrl !== previewDataUrl
              ) {
                changed = true;
                return { ...item, previewDataUrl };
              }
              return item;
            });
            return changed ? next : current;
          });
        },
        () => {
          if (activeReaderRef.current === reader) {
            inFlightPathsRef.current.delete(normalizedPath);
            if (mountedRef.current && activeMissingPathsRef.current.has(normalizedPath)) {
              failedPathsRef.current.add(normalizedPath);
            }
          }
        },
      );
    }
  }, [cachedBackfillKey, missingPreviewKey, readLocalImagePreviewDataUrl]);
}
