import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import i18nHost from "@spiritagent/i18n/host";
import { product } from "@spiritagent/product";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";
import { detectPreviewableImageFile } from "@spiritagent/workspace/image-file-support";

const LOCAL_IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const MANAGED_ASSET_PROTOCOL = `${product.urlProtocol}:`;
const MANAGED_ASSET_HOST = "generated";
const MANAGED_GENERATED_IMAGES_DIR = "generated-images";
const MANAGED_GENERATED_VIDEOS_DIR = "generated-videos";
export const CLIPBOARD_PASTE_DIR_NAME = "clipboard-paste";
export const CLIPBOARD_PASTE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CLIPBOARD_PASTE_MAX_FILES = 200;
const CLIPBOARD_PASTE_FILE_PATTERN = /^(?:element|paste)-\d+(?:-[0-9a-f-]+)?\.png$/i;

export function imagePreviewMimeType(extension: string): string | undefined {
  switch (extension) {
    case ".bmp":
      return "image/bmp";
    case ".gif":
      return "image/gif";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".ico":
      return "image/x-icon";
    default:
      return undefined;
  }
}

export function videoPreviewMimeType(extension: string): string | null {
  switch (extension) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mpeg":
    case ".mpg":
      return "video/mpeg";
    default:
      return null;
  }
}

function pathIsWithinRoot(candidatePath: string, rootPath: string): boolean {
  const relative = path.relative(rootPath, candidatePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function managedGeneratedVideoRefFromPath(filePath: string): string | null {
  const extension = path.extname(filePath).toLowerCase();
  if (!videoPreviewMimeType(extension)) {
    return null;
  }

  const assetId = path.basename(filePath);
  if (!assetId || assetId === "." || assetId === "..") {
    return null;
  }

  return `${MANAGED_ASSET_PROTOCOL}//${MANAGED_ASSET_HOST}/video/${encodeURIComponent(assetId)}`;
}

export async function readLocalVideoPreviewUrlFromPath(filePath: string): Promise<string | null> {
  const extension = path.extname(filePath).toLowerCase();
  if (!videoPreviewMimeType(extension)) {
    return null;
  }

  try {
    const managedRoot = path.join(spiritDataDir(), MANAGED_GENERATED_VIDEOS_DIR);
    const [rootStats, candidateStats] = await Promise.all([lstat(managedRoot), lstat(filePath)]);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      return null;
    }
    if (!candidateStats.isFile() || candidateStats.isSymbolicLink()) {
      return null;
    }

    const [canonicalRoot, canonicalPath] = await Promise.all([
      realpath(managedRoot),
      realpath(filePath),
    ]);
    if (!pathIsWithinRoot(canonicalPath, canonicalRoot)) {
      return null;
    }

    return managedGeneratedVideoRefFromPath(canonicalPath);
  } catch {
    return null;
  }
}

export async function readImagePreviewDataUrlFromPath(filePath: string): Promise<string | null> {
  try {
    const metadata = await stat(filePath);
    if (!metadata.isFile() || metadata.size > LOCAL_IMAGE_PREVIEW_MAX_BYTES) {
      return null;
    }

    const bytes = await readFile(filePath);
    const detected = detectPreviewableImageFile(filePath, bytes);
    if (!detected) {
      return null;
    }
    return `data:${detected.mimeType};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function resolveManagedGeneratedAssetPath(reference: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(reference);
  } catch {
    return null;
  }

  if (url.protocol !== MANAGED_ASSET_PROTOCOL || url.hostname !== MANAGED_ASSET_HOST) {
    return null;
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    return null;
  }

  const segments = url.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
  if (segments.length !== 2) {
    return null;
  }

  const kind = segments[0]?.toLowerCase();
  if (kind !== "image" && kind !== "video") {
    return null;
  }

  let assetId: string;
  try {
    assetId = decodeURIComponent(segments[1] ?? "").trim();
  } catch {
    return null;
  }
  if (!assetId || assetId !== path.basename(assetId) || assetId === "." || assetId === "..") {
    return null;
  }

  const managedDir = kind === "image" ? MANAGED_GENERATED_IMAGES_DIR : MANAGED_GENERATED_VIDEOS_DIR;
  const managedRoot = path.join(spiritDataDir(), managedDir);
  const candidatePath = path.join(managedRoot, assetId);

  try {
    const [rootStats, candidateStats] = await Promise.all([
      lstat(managedRoot),
      lstat(candidatePath),
    ]);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      return null;
    }
    if (!candidateStats.isFile() || candidateStats.isSymbolicLink()) {
      return null;
    }

    const [canonicalRoot, canonicalPath] = await Promise.all([
      realpath(managedRoot),
      realpath(candidatePath),
    ]);
    if (!pathIsWithinRoot(canonicalPath, canonicalRoot)) {
      return null;
    }

    return canonicalPath;
  } catch {
    return null;
  }
}

export function buildClipboardPasteFileName(
  prefix: "element" | "paste",
  nowMs = Date.now(),
  id = randomUUID(),
): string {
  return `${prefix}-${nowMs}-${id}.png`;
}

export async function writeClipboardPastePng(
  prefix: "element" | "paste",
  pngBytes: Buffer,
  dataDir = spiritDataDir(),
): Promise<string> {
  const dir = path.join(dataDir, CLIPBOARD_PASTE_DIR_NAME);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, buildClipboardPasteFileName(prefix));
  await writeFile(filePath, pngBytes);
  return filePath;
}

/**
 * Prunes aged or excess PNG files under `<dataDir>/clipboard-paste/` so pasted
 * screenshots do not accumulate on disk indefinitely.
 */
export async function pruneClipboardPasteDir(options?: {
  dataDir?: string;
  maxAgeMs?: number;
  maxFiles?: number;
  nowMs?: number;
}): Promise<number> {
  const dataDir = options?.dataDir ?? spiritDataDir();
  const maxAgeMs = options?.maxAgeMs ?? CLIPBOARD_PASTE_MAX_AGE_MS;
  const maxFiles = options?.maxFiles ?? CLIPBOARD_PASTE_MAX_FILES;
  const nowMs = options?.nowMs ?? Date.now();
  const dir = path.join(dataDir, CLIPBOARD_PASTE_DIR_NAME);

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return 0;
    }
    throw error;
  }

  const kept: Array<{ filePath: string; mtimeMs: number }> = [];
  let removed = 0;

  for (const entry of entries) {
    if (!CLIPBOARD_PASTE_FILE_PATTERN.test(entry)) {
      continue;
    }
    const filePath = path.join(dir, entry);
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(filePath);
    } catch {
      continue;
    }
    if (!stats.isFile() || stats.isSymbolicLink()) {
      continue;
    }
    if (nowMs - stats.mtimeMs > maxAgeMs) {
      try {
        await unlink(filePath);
        removed += 1;
      } catch {
        // Ignore concurrent deletion.
      }
      continue;
    }
    kept.push({ filePath, mtimeMs: stats.mtimeMs });
  }

  if (kept.length > maxFiles) {
    kept.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of kept.slice(maxFiles)) {
      try {
        await unlink(stale.filePath);
        removed += 1;
      } catch {
        // Ignore concurrent deletion.
      }
    }
  }

  return removed;
}

export async function assertReadableImageFileForSave(
  sourcePath: string,
  missingMessage = i18nHost.t("app.saveImageAsFileMissing"),
  statFn: typeof stat = stat,
): Promise<void> {
  let sourceStat: Awaited<ReturnType<typeof stat>>;
  try {
    sourceStat = await statFn(sourcePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new Error(missingMessage);
    }
    throw error;
  }
  if (!sourceStat.isFile()) {
    throw new Error(missingMessage);
  }
}

export interface SaveImageDialogFilterLabels {
  image: string;
  allFiles: string;
}

export function buildSaveImageDialogOptions(
  sourcePath: string,
  extension: string,
  labels: SaveImageDialogFilterLabels = {
    image: i18nHost.t("app.saveImageAsFilterImage"),
    allFiles: i18nHost.t("app.saveImageAsFilterAllFiles"),
  },
): Electron.SaveDialogOptions {
  const normalizedExtension = extension.startsWith(".") ? extension.slice(1) : extension;
  return {
    defaultPath: path.basename(sourcePath),
    filters: [
      {
        name: labels.image,
        extensions: normalizedExtension ? [normalizedExtension] : ["png"],
      },
      {
        name: labels.allFiles,
        extensions: ["*"],
      },
    ],
  };
}
