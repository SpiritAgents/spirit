const MAX_MARKDOWN_MEDIA_PREVIEW_CACHE_ENTRIES = 50;

type MediaPreviewReader = (key: string) => Promise<string | null>;

type ReaderCache = {
  entries: Map<string, string>;
  inFlight: Map<string, Promise<string | null>>;
};

const readerCaches = new WeakMap<MediaPreviewReader, ReaderCache>();

function getReaderCache(reader: MediaPreviewReader): ReaderCache {
  let cache = readerCaches.get(reader);
  if (!cache) {
    cache = {
      entries: new Map(),
      inFlight: new Map(),
    };
    readerCaches.set(reader, cache);
  }
  return cache;
}

export function readCachedMarkdownMediaPreviewUrl(
  reader: MediaPreviewReader | undefined,
  key: string | null,
): string | null {
  if (!reader || !key) {
    return null;
  }
  const cache = readerCaches.get(reader);
  if (!cache) {
    return null;
  }
  const hit = cache.entries.get(key);
  if (hit === undefined) {
    return null;
  }
  cache.entries.delete(key);
  cache.entries.set(key, hit);
  return hit;
}

export function rememberMarkdownMediaPreviewUrl(
  reader: MediaPreviewReader,
  key: string,
  url: string,
): void {
  if (!key || !url) {
    return;
  }
  const cache = getReaderCache(reader);
  cache.entries.delete(key);
  cache.entries.set(key, url);
  if (cache.entries.size > MAX_MARKDOWN_MEDIA_PREVIEW_CACHE_ENTRIES) {
    const oldest = cache.entries.keys().next().value;
    if (oldest !== undefined) {
      cache.entries.delete(oldest);
    }
  }
}

export function forgetMarkdownMediaPreviewUrl(
  reader: MediaPreviewReader | undefined,
  key: string | null,
): void {
  if (!reader || !key) {
    return;
  }
  readerCaches.get(reader)?.entries.delete(key);
}

/**
 * Resolves a local/managed media preview URL through the per-reader bounded LRU cache
 * and deduplicates concurrent in-flight requests for the same key.
 */
export function loadCachedMarkdownMediaPreviewUrl(
  reader: MediaPreviewReader,
  key: string,
): Promise<string | null> {
  const cached = readCachedMarkdownMediaPreviewUrl(reader, key);
  if (cached !== null) {
    return Promise.resolve(cached);
  }
  const cache = getReaderCache(reader);
  const existing = cache.inFlight.get(key);
  if (existing) {
    return existing;
  }
  const pending = reader(key)
    .then((url) => {
      cache.inFlight.delete(key);
      if (url) {
        rememberMarkdownMediaPreviewUrl(reader, key, url);
        return url;
      }
      return null;
    })
    .catch((error: unknown) => {
      cache.inFlight.delete(key);
      throw error;
    });
  cache.inFlight.set(key, pending);
  return pending;
}
