import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { detectSupportedImageFile } from "./image-file-support.js";
import { detectSupportedVideoFile } from "./video-file-support.js";

export const GENERATED_IMAGES_DIR = "generated-images";
export const GENERATED_VIDEOS_DIR = "generated-videos";
export type GeneratedMediaKind = "image" | "video";

export function generatedDirForKind(kind: GeneratedMediaKind): string {
  return kind === "image" ? GENERATED_IMAGES_DIR : GENERATED_VIDEOS_DIR;
}

/** Markdown and attachments use forward slashes. Never collapse dot segments before authorization. */
export function nativeMediaPath(file: string): string {
  return path.sep === "\\" ? file.replaceAll("/", "\\") : file;
}

const GENERATED_FILENAME = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.[a-z0-9]{1,8}$/iu;

interface MediaFile {
  handle: FileHandle;
  mimeType: string;
  size: number;
}

async function openMediaFile(
  file: string,
  kind: GeneratedMediaKind,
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
  return openMediaFile(nativeMediaPath(file), "image");
}

/** Open below a canonical data directory. The caller owns the descriptor for subsequent reads. */
export async function openGeneratedMediaFile(
  canonicalDataDir: string,
  kind: GeneratedMediaKind,
  basename: string,
): Promise<MediaFile | undefined> {
  // Provider output files are issued UUIDs. Never accept an absolute path or a nested name.
  if (!GENERATED_FILENAME.test(basename)) return undefined;
  return openMediaFile(path.join(canonicalDataDir, generatedDirForKind(kind), basename), kind);
}

/** Resolve and open only an exact provider output. The caller owns the descriptor. */
export async function openGeneratedMediaReference(
  dataDir: string,
  reference: string,
  expectedKind?: GeneratedMediaKind,
) {
  const file = nativeMediaPath(reference);
  if (!path.isAbsolute(file)) return undefined;
  const basename = path.basename(file);
  if (!GENERATED_FILENAME.test(basename)) return undefined;
  const directory = path.basename(path.dirname(file));
  const kind =
    directory === GENERATED_IMAGES_DIR
      ? "image"
      : directory === GENERATED_VIDEOS_DIR
        ? "video"
        : undefined;
  if (!kind || (expectedKind && kind !== expectedKind)) return undefined;
  const root = await realpath(dataDir).catch(() => undefined);
  if (!root) return undefined;
  const canonical = path.join(root, directory, basename);
  if (file !== canonical && file !== path.join(path.resolve(dataDir), directory, basename))
    return undefined;
  const media = await openGeneratedMediaFile(root, kind, basename);
  return media && { ...media, canonical };
}

/** Only exact provider outputs qualify for generated-file read authorization. */
export async function resolveGeneratedMediaPath(
  dataDir: string,
  reference: string,
): Promise<string | undefined> {
  const media = await openGeneratedMediaReference(dataDir, reference);
  if (!media) return undefined;
  await media.handle.close();
  return media.canonical;
}
