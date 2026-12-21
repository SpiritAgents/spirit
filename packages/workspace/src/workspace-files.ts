import { Buffer } from "node:buffer";
import { lstat, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { resolveWorkspaceExplorerIgnoreFlags } from "./workspace-ignore.js";
import { detectSupportedImageFile, hasSupportedImageExtension } from "./image-file-support.js";

import i18n from "@spiritagent/i18n/host";
import type {
  WorkspaceExplorerEntry,
  WorkspaceExplorerListResult,
  WorkspaceReadTextFileResult,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";

/** Per-file size cap, to keep large files from overwhelming the renderer process. */
export const WORKSPACE_TEXT_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** Image preview limit for the workspace sidebar. */
export const WORKSPACE_IMAGE_FILE_MAX_BYTES = 8 * 1024 * 1024;

const BINARY_SCAN_BYTES = 8192;
const EXPLORER_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

export async function resolveCanonicalWorkspaceRoot(workspaceRoot: string): Promise<string> {
  return realpath(path.resolve(workspaceRoot));
}

function maxReadableFileBytes(filePath: string): number {
  return hasSupportedImageExtension(filePath)
    ? WORKSPACE_IMAGE_FILE_MAX_BYTES
    : WORKSPACE_TEXT_FILE_MAX_BYTES;
}

/** Scanned buffer prefix: NUL or invalid UTF-8 counts as binary. */
export function isBinaryTextFileBuffer(buffer: Buffer): boolean {
  if (buffer.length === 0) {
    return false;
  }
  const sample = buffer.subarray(0, Math.min(buffer.length, BINARY_SCAN_BYTES));
  if (sample.includes(0)) {
    return true;
  }
  try {
    // Only a truncated sample may end partway through a UTF-8 sequence.
    new TextDecoder("utf-8", { fatal: true }).decode(sample, {
      stream: sample.length < buffer.length,
    });
    return false;
  } catch {
    return true;
  }
}

export function workspaceTextFileResultFromBuffer(
  buffer: Buffer,
  filePath: string,
): WorkspaceReadTextFileResult {
  const image = detectSupportedImageFile(filePath, buffer);
  if (image) {
    return { text: "", image: { mimeType: image.mimeType } };
  }
  if (hasSupportedImageExtension(filePath)) {
    return { text: "", binary: true };
  }
  if (isBinaryTextFileBuffer(buffer)) {
    return { text: "", binary: true };
  }
  return { text: buffer.toString("utf8") };
}

/**
 * Resolves a workspace-relative path to an absolute path; segments use `/`, and `..` and absolute paths are rejected.
 */
export async function resolveWorkspaceRelativePath(
  workspaceRoot: string,
  relativePath: string,
): Promise<string> {
  const root = path.resolve(workspaceRoot);
  const cleaned = relativePath.replace(/\0/g, "");
  const posix = cleaned.replace(/\\/g, "/").trim();
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    throw new Error(i18n.t("error.invalidPath"));
  }
  const segments = posix.split("/").filter((segment) => segment.length > 0);
  for (const segment of segments) {
    if (segment === ".." || segment === ".") {
      throw new Error(i18n.t("error.invalidPath"));
    }
  }

  if (segments.length === 0) {
    await resolveCanonicalWorkspaceRoot(root);
    return root;
  }

  const target = path.resolve(root, ...segments);
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(i18n.t("error.pathOutsideWorkspace"));
  }

  const prefixes: string[] = [];
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    prefixes.push(current);
  }

  const [canonicalRoot, lstatResults, canonicalTarget] = await Promise.all([
    resolveCanonicalWorkspaceRoot(root),
    Promise.all(
      prefixes.map((prefix) =>
        lstat(prefix).then(
          (entry) => ({ exists: true as const, isSymlink: entry.isSymbolicLink() }),
          () => ({ exists: false as const, isSymlink: false }),
        ),
      ),
    ),
    realpath(target).catch(() => undefined),
  ]);

  for (const result of lstatResults) {
    if (!result.exists) {
      break;
    }
    if (result.isSymlink) {
      throw new Error(i18n.t("error.pathContainsSymlink"));
    }
  }

  if (canonicalTarget !== undefined) {
    const canonicalRel = path.relative(canonicalRoot, canonicalTarget);
    if (canonicalRel.startsWith("..") || path.isAbsolute(canonicalRel)) {
      throw new Error(i18n.t("error.pathOutsideWorkspace"));
    }
  }

  return target;
}

export async function listWorkspaceExplorerChildren(
  workspaceRoot: string,
  relativePath: string,
): Promise<WorkspaceExplorerListResult> {
  const dir = await resolveWorkspaceRelativePath(workspaceRoot, relativePath);
  let fileStat;
  try {
    fileStat = await stat(dir);
  } catch {
    return { entries: [] };
  }
  if (!fileStat.isDirectory()) {
    return { entries: [] };
  }
  const dirents = await readdir(dir, { withFileTypes: true });
  const entries: WorkspaceExplorerEntry[] = dirents
    .filter((dirent) => dirent.name && dirent.name !== "." && dirent.name !== "..")
    .map((dirent) => ({
      name: dirent.name,
      kind: dirent.isDirectory() ? "dir" : "file",
    }));
  entries.sort((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === "dir" ? -1 : 1;
    }
    return EXPLORER_COLLATOR.compare(left.name, right.name);
  });

  const normalizedParent = relativePath.replace(/\\/g, "/").trim();
  let ignoreFlags: boolean[];
  try {
    ignoreFlags = await resolveWorkspaceExplorerIgnoreFlags(
      workspaceRoot,
      normalizedParent,
      entries,
      {
        preferInProcess: true,
      },
    );
  } catch {
    ignoreFlags = entries.map(() => false);
  }
  for (let index = 0; index < entries.length; index += 1) {
    if (ignoreFlags[index]) {
      entries[index]!.ignored = true;
    }
  }

  return { entries };
}

export async function readWorkspaceTextFile(
  workspaceRoot: string,
  relativePath: string,
): Promise<WorkspaceReadTextFileResult> {
  const posix = relativePath.replace(/\0/g, "").replace(/\\/g, "/").trim();
  if (!posix) {
    throw new Error(i18n.t("error.noFilePath"));
  }
  const filePath = await resolveWorkspaceRelativePath(workspaceRoot, relativePath);
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch (statError) {
    throw new Error(i18n.t("error.fileNotAccessible"), { cause: statError });
  }
  if (!fileStat.isFile()) {
    throw new Error(i18n.t("error.notAFile"));
  }
  if (fileStat.size > maxReadableFileBytes(filePath)) {
    throw new Error(i18n.t("error.fileTooLarge"));
  }
  const buffer = await readFile(filePath);
  return workspaceTextFileResultFromBuffer(buffer, filePath);
}

export async function writeWorkspaceTextFile(
  workspaceRoot: string,
  request: WriteWorkspaceTextFileRequest,
): Promise<void> {
  const posix = request.relativePath.replace(/\0/g, "").replace(/\\/g, "/").trim();
  if (!posix) {
    throw new Error(i18n.t("error.noFilePath"));
  }
  const filePath = await resolveWorkspaceRelativePath(workspaceRoot, request.relativePath);
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error(i18n.t("error.fileNotAccessible"));
  }
  if (!fileStat.isFile()) {
    throw new Error(i18n.t("error.onlyRegularFile"));
  }
  const bytes = Buffer.byteLength(request.text, "utf8");
  if (bytes > WORKSPACE_TEXT_FILE_MAX_BYTES) {
    throw new Error(i18n.t("error.contentTooLarge"));
  }
  await writeFile(filePath, request.text, "utf8");
}
