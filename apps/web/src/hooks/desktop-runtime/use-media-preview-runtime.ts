import { useCallback, useEffect, useMemo } from "react";
import type { HostApi } from "@/host-api";
import i18n from "@/lib/i18n";
import type {
  LinkPreviewDocument,
  LinkPreviewRequest,
  LocalFileComposerRoute,
} from "@spiritagent/api/types";
import { describeError, requireApi } from "./helpers";

export const DEFAULT_MEDIA_PREVIEW_CACHE_MAX_ENTRIES = 64;
export const DEFAULT_MEDIA_PREVIEW_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_REVOCATION_GRACE_MS = 500;
const DEFERRED_REVOCATION_RETRY_MS = 5_000;
const BASE64_MEDIA_DATA_URL_RE = /^data:((?:image|video)\/[^;,]+);base64,([\s\S]+)$/i;

type MediaPreviewCacheEntry = {
  url: string;
  bytes: number;
  ownsObjectUrl: boolean;
};

export interface MediaPreviewCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
  revocationGraceMs?: number;
  retryRevocationMs?: number;
}

export interface MediaPreviewCache {
  getOrLoad: (
    key: string,
    loader: () => Promise<string | null>,
    options?: { convertToObjectUrl?: boolean },
  ) => Promise<string | null>;
  sweepPendingRevocations: () => void;
  clear: () => void;
  size: () => number;
  pendingRevocationCount: () => number;
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function isObjectUrlReferencedInDom(url: string): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const escaped = escapeAttributeValue(url);
  if (
    document.querySelector(
      `img[src="${escaped}"], video[src="${escaped}"], source[src="${escaped}"], a[href="${escaped}"]`,
    )
  ) {
    return true;
  }
  return false;
}

function convertMediaDataUrlToObjectUrl(rawUrl: string): {
  url: string;
  bytes: number;
  ownsObjectUrl: boolean;
} {
  const match = BASE64_MEDIA_DATA_URL_RE.exec(rawUrl);
  if (
    !match ||
    typeof atob !== "function" ||
    typeof Blob !== "function" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return { url: rawUrl, bytes: rawUrl.length * 2, ownsObjectUrl: false };
  }

  try {
    const mimeType = match[1]!;
    const base64 = match[2]!.replace(/\s+/g, "");
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const blob = new Blob([bytes], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    return { url: objectUrl, bytes: bytes.byteLength, ownsObjectUrl: true };
  } catch {
    return { url: rawUrl, bytes: rawUrl.length * 2, ownsObjectUrl: false };
  }
}

export function createMediaPreviewCache(options?: MediaPreviewCacheOptions): MediaPreviewCache {
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MEDIA_PREVIEW_CACHE_MAX_ENTRIES);
  const maxBytes = Math.max(1, options?.maxBytes ?? DEFAULT_MEDIA_PREVIEW_CACHE_MAX_BYTES);
  const revocationGraceMs = Math.max(0, options?.revocationGraceMs ?? DEFAULT_REVOCATION_GRACE_MS);
  const retryRevocationMs = Math.max(
    10,
    options?.retryRevocationMs ?? DEFERRED_REVOCATION_RETRY_MS,
  );

  const entries = new Map<string, MediaPreviewCacheEntry>();
  const inFlight = new Map<string, Promise<string | null>>();
  const pendingRevocations = new Set<string>();
  let totalBytes = 0;
  let generation = 0;
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;

  const isUrlActiveInCache = (url: string): boolean => {
    for (const entry of entries.values()) {
      if (entry.url === url) {
        return true;
      }
    }
    return false;
  };

  const revokeSafely = (url: string): boolean => {
    if (isUrlActiveInCache(url) || isObjectUrlReferencedInDom(url)) {
      return false;
    }
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked or invalid object URLs.
      }
    }
    return true;
  };

  const scheduleSweep = (delayMs: number) => {
    if (sweepTimer !== undefined || pendingRevocations.size === 0) {
      return;
    }
    sweepTimer = setTimeout(() => {
      sweepTimer = undefined;
      sweepPendingRevocations();
    }, delayMs);
  };

  const sweepPendingRevocations = () => {
    if (sweepTimer !== undefined) {
      clearTimeout(sweepTimer);
      sweepTimer = undefined;
    }
    for (const url of pendingRevocations) {
      if (revokeSafely(url)) {
        pendingRevocations.delete(url);
      }
    }
    if (pendingRevocations.size > 0) {
      scheduleSweep(retryRevocationMs);
    }
  };

  const enqueueRevocation = (entry: MediaPreviewCacheEntry) => {
    if (!entry.ownsObjectUrl) {
      return;
    }
    pendingRevocations.add(entry.url);
    scheduleSweep(revocationGraceMs);
  };

  const evictIfNeeded = (protectedKey?: string) => {
    while (entries.size > maxEntries || (totalBytes > maxBytes && entries.size > 1)) {
      let evictedKey: string | undefined;
      for (const candidateKey of entries.keys()) {
        if (candidateKey !== protectedKey) {
          evictedKey = candidateKey;
          break;
        }
      }
      if (evictedKey === undefined) {
        break;
      }
      const evicted = entries.get(evictedKey);
      entries.delete(evictedKey);
      if (evicted) {
        totalBytes = Math.max(0, totalBytes - evicted.bytes);
        enqueueRevocation(evicted);
      }
    }
  };

  const getOrLoad = (
    key: string,
    loader: () => Promise<string | null>,
    loadOptions?: { convertToObjectUrl?: boolean },
  ): Promise<string | null> => {
    const convertToObjectUrl = loadOptions?.convertToObjectUrl ?? true;
    const cached = entries.get(key);
    if (cached) {
      entries.delete(key);
      entries.set(key, cached);
      return Promise.resolve(cached.url);
    }

    const existing = inFlight.get(key);
    if (existing) {
      return existing;
    }

    const requestGeneration = generation;
    const promise = Promise.resolve()
      .then(loader)
      .then((rawUrl) => {
        if (inFlight.get(key) === promise) {
          inFlight.delete(key);
        }
        if (!rawUrl) {
          return null;
        }
        // If clear() ran while the request was in flight, avoid allocating a doomed object URL.
        if (requestGeneration !== generation) {
          return rawUrl;
        }
        const entry = convertToObjectUrl
          ? convertMediaDataUrlToObjectUrl(rawUrl)
          : { url: rawUrl, bytes: rawUrl.length * 2, ownsObjectUrl: false };
        const previous = entries.get(key);
        if (previous) {
          entries.delete(key);
          totalBytes = Math.max(0, totalBytes - previous.bytes);
          enqueueRevocation(previous);
        }
        entries.set(key, entry);
        totalBytes += entry.bytes;
        evictIfNeeded(key);
        return entry.url;
      })
      .catch(() => {
        if (inFlight.get(key) === promise) {
          inFlight.delete(key);
        }
        return null;
      });

    inFlight.set(key, promise);
    return promise;
  };

  const clear = () => {
    generation += 1;
    inFlight.clear();
    for (const entry of entries.values()) {
      if (entry.ownsObjectUrl) {
        pendingRevocations.add(entry.url);
      }
    }
    entries.clear();
    totalBytes = 0;
    scheduleSweep(revocationGraceMs);
  };

  return {
    getOrLoad,
    sweepPendingRevocations,
    clear,
    size: () => entries.size,
    pendingRevocationCount: () => pendingRevocations.size,
  };
}

export interface UseMediaPreviewRuntimeOptions {
  api: HostApi | null;
  setRuntimeError: (message: string) => void;
}

export function useMediaPreviewRuntime({ api, setRuntimeError }: UseMediaPreviewRuntimeOptions) {
  const previewCache = useMemo(() => (api ? createMediaPreviewCache() : null), [api]);

  useEffect(() => {
    return () => {
      previewCache?.clear();
    };
  }, [previewCache]);

  const pickWorkspaceDirectory = useCallback(async (): Promise<string | null> => {
    if (!api?.pickWorkspaceDirectory) {
      setRuntimeError(i18n.t("error.hostNotSupportPickWorkspace"));
      return null;
    }
    try {
      return await api.pickWorkspaceDirectory();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api, setRuntimeError]);

  const pickLocalFile = useCallback(async (): Promise<string[] | null> => {
    if (!api?.pickLocalFile) {
      setRuntimeError(i18n.t("error.hostNotSupportPickFile"));
      return null;
    }
    try {
      return await api.pickLocalFile();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api, setRuntimeError]);

  const classifyLocalFileComposerRoute = useCallback(
    async (absolutePath: string): Promise<LocalFileComposerRoute> => {
      if (!api) {
        return "reference";
      }
      try {
        return await api.classifyLocalFileComposerRoute(absolutePath);
      } catch (error) {
        setRuntimeError(describeError(error));
        return "reference";
      }
    },
    [api, setRuntimeError],
  );

  const getPathForDroppedFile = useCallback(
    (file: File): string | null => {
      if (!api?.getPathForDroppedFile) {
        return null;
      }
      try {
        const path = api.getPathForDroppedFile(file);
        return path.trim() ? path : null;
      } catch {
        return null;
      }
    },
    [api],
  );

  const ingestClipboardImage = useCallback(async (): Promise<string | null> => {
    if (!api?.ingestClipboardImage) {
      return null;
    }
    try {
      return await api.ingestClipboardImage();
    } catch (error) {
      setRuntimeError(describeError(error));
      return null;
    }
  }, [api, setRuntimeError]);

  // Local workspace files are mutable on disk and downstream attachment/card callers persist
  // returned URLs in module-level caches outside the DOM, so local reads stay raw and fresh.
  const readLocalImagePreviewDataUrl = useCallback(
    async (filePath: string): Promise<string | null> => {
      if (!api) {
        return null;
      }
      try {
        return await api.readLocalImagePreviewDataUrl(filePath);
      } catch {
        return null;
      }
    },
    [api],
  );

  // Managed image refs are immutable generated assets consumed directly by MarkdownImage;
  // cache them in a bounded LRU with Blob object URLs and DOM-checked deferred revocation.
  const readManagedImagePreviewDataUrl = useCallback(
    async (reference: string): Promise<string | null> => {
      if (!api || !previewCache) {
        return null;
      }
      return previewCache.getOrLoad(
        `managed-image:${reference}`,
        () => api.readManagedImagePreviewDataUrl(reference),
        { convertToObjectUrl: true },
      );
    },
    [api, previewCache],
  );

  const saveLocalImageAs = useCallback(
    async (filePath: string): Promise<boolean> => {
      if (!api) {
        setRuntimeError(i18n.t("error.hostNotSupportSaveImage"));
        return false;
      }
      try {
        return await api.saveLocalImageAs(filePath);
      } catch (error) {
        setRuntimeError(describeError(error));
        return false;
      }
    },
    [api, setRuntimeError],
  );

  const readLocalVideoPreviewUrl = useCallback(
    async (filePath: string): Promise<string | null> => {
      if (!api) {
        return null;
      }
      try {
        return await api.readLocalVideoPreviewUrl(filePath);
      } catch {
        return null;
      }
    },
    [api],
  );

  // Keep managed video URLs raw (no revocable blob conversion) because VideoGenerationToolCard
  // persists returned URLs in the shared attachment preview cache outside the DOM.
  const readManagedVideoPreviewUrl = useCallback(
    async (reference: string): Promise<string | null> => {
      if (!api || !previewCache) {
        return null;
      }
      return previewCache.getOrLoad(
        `managed-video:${reference}`,
        () => api.readManagedVideoPreviewUrl(reference),
        { convertToObjectUrl: false },
      );
    },
    [api, previewCache],
  );

  const openExternalUrl = useCallback(
    async (url: string) => {
      if (api) {
        await api.openExternalUrl({ url });
        return;
      }
      if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [api],
  );

  const fetchLinkPreview = useCallback(
    (request: LinkPreviewRequest): Promise<LinkPreviewDocument> => {
      if (!api) {
        return Promise.reject(new Error("Host API is unavailable."));
      }
      return requireApi(api, "Host API is unavailable.").fetchLinkPreview(request);
    },
    [api],
  );

  return {
    pickWorkspaceDirectory,
    pickLocalFile,
    getPathForDroppedFile,
    classifyLocalFileComposerRoute,
    ingestClipboardImage,
    readLocalImagePreviewDataUrl,
    readManagedImagePreviewDataUrl,
    readLocalVideoPreviewUrl,
    readManagedVideoPreviewUrl,
    saveLocalImageAs,
    openExternalUrl,
    fetchLinkPreview,
  };
}
