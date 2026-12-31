import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import i18nHost from "@spiritagent/i18n/host";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

export const CLIPBOARD_PASTE_DIR_NAME = "clipboard-paste";
export const CLIPBOARD_PASTE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CLIPBOARD_PASTE_MAX_FILES = 200;
const CLIPBOARD_PASTE_FILE_PATTERN = /^(?:element|paste)-\d+(?:-[0-9a-f-]+)?\.png$/i;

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
