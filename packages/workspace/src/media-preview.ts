import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { openGeneratedMediaReference } from "./generated-media.js";
import { detectPreviewableImageFile, hasSupportedImageExtension } from "./image-file-support.js";
import { detectSupportedVideoFile, hasSupportedVideoExtension } from "./video-file-support.js";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const SVG_PREFIX_BYTES = 8192;

interface MediaPreview {
  status: 200 | 206 | 416;
  headers: Record<string, string>;
  stream?: Readable;
}

function localPath(file: string): boolean {
  if (!path.isAbsolute(file) || /^[\\/]{2}|[\0\r\n]/u.test(file)) return false;
  if (process.platform !== "win32") return true;
  // Require a drive, excluding UNC, device namespaces and alternate data streams.
  return (
    /^[a-z]:[\\/][^:]*$/iu.test(file) &&
    !/(?:^|[\\/])(?:con|prn|aux|nul|com\d|lpt\d)(?:[. ]|$)/iu.test(file)
  );
}

async function previewPath(file: string): Promise<string | undefined> {
  if (!localPath(file)) return undefined;
  // Resolving a junction can itself initiate a network lookup. Inspect each Windows
  // path component before descending; POSIX aliases such as /var are local paths.
  if (process.platform === "win32") {
    const normalized = path.resolve(file);
    let current = path.parse(normalized).root;
    for (const part of normalized.slice(current.length).split(path.sep)) {
      current = path.join(current, part);
      if ((await lstat(current)).isSymbolicLink()) return undefined;
    }
  }
  const canonical = await realpath(file);
  return localPath(canonical) ? canonical : undefined;
}

function byteRange(range: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : undefined;
}

// File streams normally end cleanly on truncation, even if the advertised range
// is incomplete. Read on demand and only finish after the last promised byte.
function previewStream(handle: FileHandle, start: number, end: number): Readable {
  let position = start;
  return new Readable({
    read(size) {
      if (position > end) {
        this.push(null);
        return;
      }
      const buffer = Buffer.alloc(Math.min(size, end - position + 1));
      void handle.read(buffer, { position }).then(
        ({ bytesRead }) => {
          if (this.destroyed) return;
          if (bytesRead === 0) {
            this.destroy(new Error("Unexpected end of media file"));
            return;
          }
          position += bytesRead;
          this.push(buffer.subarray(0, bytesRead));
        },
        (error: Error) => this.destroy(error),
      );
    },
    destroy(error, done) {
      // HEAD requests and registration probes destroy the stream before its first read.
      void handle.close().then(
        () => done(error),
        (closeError: Error) => done(error ?? closeError),
      );
    },
  });
}

/** UI only: a preview grants no permission to read the file into a model turn. */
export async function openMediaPreview(
  filePath: string,
  kind: "image" | "video",
  range?: string,
): Promise<MediaPreview | undefined> {
  const image = kind === "image";
  const svg = image && path.extname(filePath).toLowerCase() === ".svg";
  if (!(image ? svg || hasSupportedImageExtension(filePath) : hasSupportedVideoExtension(filePath)))
    return undefined;
  let handle: FileHandle | undefined;
  try {
    const file = await previewPath(filePath);
    if (!file) return undefined;
    const entry = await lstat(file);
    if (!entry.isFile()) return undefined;
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    const size = stat.size;
    if (
      !stat.isFile() ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      (image && size > MAX_IMAGE_BYTES) ||
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino
    )
      return undefined;
    const prefix = Buffer.alloc(Math.min(size, svg ? SVG_PREFIX_BYTES : 16));
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
    const detect = image ? detectPreviewableImageFile : detectSupportedVideoFile;
    const media = detect(filePath, prefix.subarray(0, bytesRead));
    if (!media) return undefined;
    const headers: Record<string, string> = {
      "Content-Type": media.mimeType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };
    const partial = !image && range !== undefined;
    if (!image) headers["Accept-Ranges"] = "bytes";
    const bounds = partial ? byteRange(range, size) : { start: 0, end: size - 1 };
    if (!bounds) {
      headers["Content-Range"] = "bytes */" + size;
      headers["Content-Length"] = "0";
      return { status: 416, headers };
    }
    const { start, end } = bounds;
    if (partial) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    headers["Content-Length"] = String(end - start + 1);
    // Bind reads (including seeks) to the descriptor we sniffed, never reopen by name.
    const stream = previewStream(handle, start, end);
    handle = undefined;
    return { status: partial ? 206 : 200, headers, stream };
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

// Automatic previews stay bounded. Only an explicit save of a verified provider
// output may stream a larger original, never a large arbitrary file or an SVG.
export async function openImageDownload(
  filePath: string,
  dataDir: string,
): Promise<MediaPreview | undefined> {
  const preview = await openMediaPreview(filePath, "image");
  if (preview || !localPath(filePath) || !hasSupportedImageExtension(filePath)) return preview;
  const media = await openGeneratedMediaReference(dataDir, filePath, "image");
  if (!media) return undefined;
  return {
    status: 200,
    headers: { "Content-Type": media.mimeType, "Content-Length": String(media.size) },
    stream: previewStream(media.handle, 0, media.size - 1),
  };
}
