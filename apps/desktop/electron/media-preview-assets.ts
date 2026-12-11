import { lstat, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { product } from "@spiritagent/product";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";
import { detectPreviewableImageFile } from "@spiritagent/workspace/image-file-support";

const LOCAL_IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const MANAGED_ASSET_PROTOCOL = `${product.urlProtocol}:`;
const MANAGED_ASSET_HOST = "generated";
const MANAGED_GENERATED_IMAGES_DIR = "generated-images";
const MANAGED_GENERATED_VIDEOS_DIR = "generated-videos";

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

export function buildSaveImageDialogOptions(
  sourcePath: string,
  extension: string,
): Electron.SaveDialogOptions {
  const normalizedExtension = extension.startsWith(".") ? extension.slice(1) : extension;
  return {
    defaultPath: path.basename(sourcePath),
    filters: [
      {
        name: "Image",
        extensions: normalizedExtension ? [normalizedExtension] : ["png"],
      },
      {
        name: "All Files",
        extensions: ["*"],
      },
    ],
  };
}
