import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { detectSupportedImageFile } from "./image-file-support.js";
import { generatedDirForKind, type ManagedGeneratedAssetKind } from "./managed-generated-asset.js";
import { detectSupportedVideoFile } from "./video-file-support.js";

const GENERATED_FILENAME = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.[a-z0-9]{1,8}$/iu;

interface MediaFile {
  handle: FileHandle;
  mimeType: string;
  size: number;
}

async function openMediaFile(
  file: string,
  kind: ManagedGeneratedAssetKind,
): Promise<MediaFile | undefined> {
  const root = path.dirname(file);
  let handle: FileHandle | undefined;
  try {
    const directory = await lstat(root);
    if (!directory.isDirectory()) return undefined;
    const entry = await lstat(file);
    if (!entry.isFile() || entry.nlink !== 1) return undefined;
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const [opened, current, canonical] = await Promise.all([
      handle.stat(),
      lstat(root),
      realpath(file),
    ]);
    if (
      canonical !== file ||
      !opened.isFile() ||
      opened.nlink !== 1 ||
      !opened.size ||
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino ||
      !current.isDirectory() ||
      current.dev !== directory.dev ||
      current.ino !== directory.ino
    )
      return undefined;
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const detect = kind === "image" ? detectSupportedImageFile : detectSupportedVideoFile;
    const media = detect(file, header.subarray(0, bytesRead));
    if (!media) return undefined;
    const result = { mimeType: media.mimeType, size: opened.size, handle };
    handle = undefined;
    return result;
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

/** Open only the canonical path approved by the host. The caller owns the descriptor. */
export function openAuthorizedImageFile(file: string): Promise<MediaFile | undefined> {
  return openMediaFile(file, "image");
}

/** Open below a canonical data directory. The caller owns the descriptor for subsequent reads. */
export async function openGeneratedMediaFile(
  canonicalDataDir: string,
  kind: ManagedGeneratedAssetKind,
  basename: string,
): Promise<MediaFile | undefined> {
  // Provider output files are issued UUIDs. Never accept an absolute path or a nested name.
  if (!GENERATED_FILENAME.test(basename)) return undefined;
  return openMediaFile(path.join(canonicalDataDir, generatedDirForKind(kind), basename), kind);
}

export async function openGeneratedMedia(
  dataDir: string,
  kind: ManagedGeneratedAssetKind,
  basename: string,
): Promise<{ mimeType: string; size: number; stream: Readable } | undefined> {
  const canonical = await realpath(dataDir).catch(() => undefined);
  if (!canonical) return undefined;
  const media = await openGeneratedMediaFile(canonical, kind, basename);
  if (!media) return undefined;
  const { handle, mimeType, size } = media;
  // Keep the checked descriptor through the response, including disconnects.
  const stream = handle.createReadStream({ start: 0, end: size - 1 });
  return { mimeType, size, stream };
}
