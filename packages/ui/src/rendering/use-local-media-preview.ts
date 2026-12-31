import { useEffect, useMemo, useState } from "react";
import type { ReadLocalImagePreview, ReadLocalVideoPreview } from "./media-types.js";
import { isLocalFilePath } from "./markdown-local-image-src.js";

type Reader = ReadLocalImagePreview | ReadLocalVideoPreview;
type PendingRead = { promise: Promise<string | null>; subscribers: number };
const pendingReads = new WeakMap<Reader, Map<string, PendingRead>>();

// A remount after the last subscriber leaves may refer to a replacement file.
export function acquireLocalMediaPreview(reader: Reader, path: string) {
  if (!isLocalFilePath(path)) return { promise: Promise.resolve(null), release() {} };
  const pending = pendingReads.get(reader) ?? new Map<string, PendingRead>();
  const entry: PendingRead = pending.get(path) ?? {
    subscribers: 0,
    promise: Promise.resolve()
      .then(() => (entry.subscribers ? reader(path) : null))
      .catch(() => null)
      .finally(removeIfCurrent),
  };
  function removeIfCurrent() {
    if (pending.get(path) === entry) pending.delete(path);
  }
  pendingReads.set(reader, pending);
  pending.set(path, entry);
  entry.subscribers += 1;
  return {
    promise: entry.promise,
    release() {
      entry.subscribers -= 1;
      if (!entry.subscribers) removeIfCurrent();
    },
  };
}

export function useLocalMediaPreview(
  path: string | null,
  reader: Reader | undefined,
  kind: "image" | "video",
) {
  const source = useMemo(() => (path && reader ? { path, reader } : null), [path, reader]);
  const [result, setResult] = useState<{
    source: NonNullable<typeof source>;
    retried: boolean;
    url: string | null | undefined;
  } | null>(null);
  const current = result?.source === source ? result : null;
  const retried = current?.retried ?? false;
  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    const read = acquireLocalMediaPreview(source.reader, source.path);
    void read.promise.then((url) => {
      if (!cancelled) setResult({ source, retried, url });
    });
    return () => {
      cancelled = true;
      read.release();
    };
  }, [source, retried]);

  function onError() {
    if (!source) return;
    // A long-lived video may need a new grant on seek. Never loop on a corrupt file.
    const retry = kind === "video" && !retried;
    setResult({ source, retried: retried || retry, url: retry ? undefined : null });
  }
  return { src: source ? current?.url : null, onError };
}
