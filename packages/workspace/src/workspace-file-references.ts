import { execFile } from "node:child_process";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import fg from "fast-glob";

import {
  cachedIgnoreMatchersForRelativeDir,
  shouldIgnoreWorkspacePath,
} from "./workspace-ignore.js";

const execFileAsync = promisify(execFile);
const GIT_LS_FILES_MAX_BUFFER = 64 * 1024 * 1024;
import {
  computeWorkspaceFileReferenceSuggestions,
  currentWorkspaceFileReferenceQuery,
  type WorkspaceFileReferenceSuggestionsResult,
} from "./workspace-file-reference-query.js";
import { CONTEXT_INJECTION_MAX_BYTES, decodeUtf8, sliceUtf8Head } from "@spiritagent/agent-core";
import { detectSupportedImageFile, hasSupportedImageExtension } from "./image-file-support.js";
import { detectSupportedVideoFile, hasSupportedVideoExtension } from "./video-file-support.js";
import { detectSupportedAudioFile, hasSupportedAudioExtension } from "./audio-file-support.js";
import {
  detectSupportedDocumentFile,
  hasSupportedDocumentExtension,
} from "./document-file-support.js";

const DEFAULT_IGNORED_DIRECTORY_NAMES = new Set([".git", "target", "node_modules", "bin", "obj"]);
const WORKSPACE_FILE_PATH_COLLATOR = new Intl.Collator();
export const WORKSPACE_FILE_INDEX_CACHE_MAX_ENTRIES = 16;
const ATTACHMENT_HEADER_SNIFF_BYTES = 8 * 1024;

interface WorkspaceFileIndexCacheEntry {
  promise: Promise<readonly string[]>;
  files?: readonly string[];
}

const workspaceFileIndexCache = new Map<string, WorkspaceFileIndexCacheEntry>();

function touchWorkspaceFileIndexCacheEntry(
  root: string,
  entry: WorkspaceFileIndexCacheEntry,
): WorkspaceFileIndexCacheEntry {
  workspaceFileIndexCache.delete(root);
  workspaceFileIndexCache.set(root, entry);
  return entry;
}

function setWorkspaceFileIndexCacheEntry(root: string, entry: WorkspaceFileIndexCacheEntry): void {
  workspaceFileIndexCache.delete(root);
  workspaceFileIndexCache.set(root, entry);
  while (workspaceFileIndexCache.size > WORKSPACE_FILE_INDEX_CACHE_MAX_ENTRIES) {
    const oldestKey = workspaceFileIndexCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    workspaceFileIndexCache.delete(oldestKey);
  }
}

export interface WorkspaceFileReferenceTextAttachment {
  kind: "text";
  path: string;
  totalBytes: number;
  truncated: boolean;
  attachedAtUnixMs: number;
  content: string;
}

export interface WorkspaceFileReferenceImageAttachment {
  kind: "image";
  path: string;
  attachedAtUnixMs: number;
}

export interface WorkspaceFileReferenceVideoAttachment {
  kind: "video";
  path: string;
  attachedAtUnixMs: number;
}

export interface WorkspaceFileReferenceAudioAttachment {
  kind: "audio";
  path: string;
  attachedAtUnixMs: number;
}

export interface WorkspaceFileReferenceDocumentAttachment {
  kind: "document";
  path: string;
  attachedAtUnixMs: number;
}

export type WorkspaceFileReferenceAttachment =
  | WorkspaceFileReferenceTextAttachment
  | WorkspaceFileReferenceImageAttachment
  | WorkspaceFileReferenceVideoAttachment
  | WorkspaceFileReferenceAudioAttachment
  | WorkspaceFileReferenceDocumentAttachment;

export interface ResolveWorkspaceFileReferenceAttachmentsOptions {
  maxContentBytes?: number;
}

export interface WorkspaceFileReferenceIndexSnapshot {
  ready: boolean;
  files: string[];
}

export async function listWorkspaceFileReferenceSuggestions(
  workspaceRoot: string,
  input: string,
  cursorChars: number,
): Promise<WorkspaceFileReferenceSuggestionsResult | undefined> {
  const query = currentWorkspaceFileReferenceQuery(input, cursorChars);
  if (!query) {
    return undefined;
  }

  const files = await collectWorkspaceFileReferenceIndex(workspaceRoot);
  return {
    query,
    suggestions: computeWorkspaceFileReferenceSuggestions(query.raw, files),
    indexReady: true,
  };
}

export async function listCachedWorkspaceFileReferenceSuggestions(
  workspaceRoot: string,
  input: string,
  cursorChars: number,
): Promise<WorkspaceFileReferenceSuggestionsResult | undefined> {
  const query = currentWorkspaceFileReferenceQuery(input, cursorChars);
  if (!query) {
    return undefined;
  }

  const files = await cachedWorkspaceFileReferenceIndex(workspaceRoot);
  if (!files) {
    void primeWorkspaceFileReferenceIndexCache(workspaceRoot).catch(() => undefined);
    return {
      query,
      suggestions: [],
      indexReady: false,
    };
  }

  return {
    query,
    suggestions: computeWorkspaceFileReferenceSuggestions(query.raw, files),
    indexReady: true,
  };
}

export async function collectWorkspaceFileReferenceIndex(
  workspaceRoot: string,
): Promise<readonly string[]> {
  const root = await canonicalWorkspaceRoot(workspaceRoot);
  const entry = ensureWorkspaceFileReferenceIndexCacheEntry(root);
  return await entry.promise;
}

export async function primeWorkspaceFileReferenceIndexCache(workspaceRoot: string): Promise<void> {
  const root = await canonicalWorkspaceRoot(workspaceRoot);
  const entry = ensureWorkspaceFileReferenceIndexCacheEntry(root);
  entry.promise.catch(() => undefined);
}

export async function getWorkspaceFileReferenceIndexSnapshot(
  workspaceRoot: string,
): Promise<WorkspaceFileReferenceIndexSnapshot> {
  const root = await canonicalWorkspaceRoot(workspaceRoot);
  const entry = workspaceFileIndexCache.get(root);
  if (!entry?.files) {
    return { ready: false, files: [] };
  }

  touchWorkspaceFileIndexCacheEntry(root, entry);
  return {
    ready: true,
    files: [...entry.files],
  };
}

export async function clearWorkspaceFileReferenceIndexCache(workspaceRoot?: string): Promise<void> {
  if (!workspaceRoot) {
    workspaceFileIndexCache.clear();
    return;
  }

  const resolved = resolve(workspaceRoot);
  workspaceFileIndexCache.delete(resolved);
  try {
    workspaceFileIndexCache.delete(await realpath(resolved));
  } catch {
    // Consistent with canonicalWorkspaceRoot: when the path does not exist, resolved is the cache key.
  }
}

async function cachedWorkspaceFileReferenceIndex(
  workspaceRoot: string,
): Promise<readonly string[] | undefined> {
  const root = await canonicalWorkspaceRoot(workspaceRoot);
  const entry = workspaceFileIndexCache.get(root);
  if (!entry?.files) {
    return undefined;
  }
  touchWorkspaceFileIndexCacheEntry(root, entry);
  return entry.files;
}

function ensureWorkspaceFileReferenceIndexCacheEntry(root: string): WorkspaceFileIndexCacheEntry {
  const cached = workspaceFileIndexCache.get(root);
  if (cached) {
    return touchWorkspaceFileIndexCacheEntry(root, cached);
  }

  const entry: WorkspaceFileIndexCacheEntry = {
    promise: Promise.resolve<readonly string[]>([]),
  };
  const pending = collectWorkspaceFileReferenceIndexUncached(root)
    .then((files) => {
      files.sort(WORKSPACE_FILE_PATH_COLLATOR.compare);
      const frozenFiles = Object.freeze(files);
      entry.files = frozenFiles;
      return frozenFiles;
    })
    .catch((error) => {
      if (workspaceFileIndexCache.get(root) === entry) {
        workspaceFileIndexCache.delete(root);
      }
      throw error;
    });
  entry.promise = pending;
  setWorkspaceFileIndexCacheEntry(root, entry);
  return entry;
}

export async function workspaceFileReferenceAttachmentFromPath(
  workspaceRoot: string,
  referencePath: string,
  options: ResolveWorkspaceFileReferenceAttachmentsOptions = {},
): Promise<WorkspaceFileReferenceAttachment> {
  const { absolutePath, relativePath } = await resolveWorkspaceFileReferencePath(
    workspaceRoot,
    referencePath,
  );
  return localFileAttachmentFromAbsolutePath(absolutePath, relativePath, options);
}

import type { LocalFileComposerRoute } from "@spiritagent/api/types";

export async function classifyLocalFileComposerRoute(
  absolutePath: string,
): Promise<LocalFileComposerRoute> {
  // Only media candidates need a signature check. Text and unsupported files
  // take the same route and will be read on send.
  if (
    !hasSupportedImageExtension(absolutePath) &&
    !hasSupportedVideoExtension(absolutePath) &&
    !hasSupportedAudioExtension(absolutePath) &&
    !hasSupportedDocumentExtension(absolutePath)
  ) {
    return "reference";
  }

  try {
    const attachment = await localFileAttachmentFromPath(absolutePath);
    return attachment.kind === "text" ? "reference" : "media";
  } catch {
    // Binary/validation failures are treated the same as @ references: the UI still shows the chip and silently ignores them on send (consistent with existing @ behavior)
    return "reference";
  }
}

function normalizeReferencePath(file: string): string {
  // Relative workspace references accept either separator, but POSIX filenames can contain backslashes.
  return sep === "/" && isAbsolute(file) ? file : file.replaceAll("\\", "/");
}

export async function localFileAttachmentFromPath(
  absolutePath: string,
  options: ResolveWorkspaceFileReferenceAttachmentsOptions = {},
): Promise<WorkspaceFileReferenceAttachment> {
  const normalizedPath = normalizeReferencePath(absolutePath);
  return localFileAttachmentFromAbsolutePath(absolutePath, normalizedPath, options);
}

async function readHandleRange(
  handle: FileHandle,
  buffer: Buffer,
  bufferOffset: number,
  length: number,
  filePosition: number,
): Promise<number> {
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      buffer,
      bufferOffset + totalRead,
      length - totalRead,
      filePosition + totalRead,
    );
    if (bytesRead === 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return totalRead;
}

async function localFileAttachmentFromAbsolutePath(
  absolutePath: string,
  attachmentPath: string,
  options: ResolveWorkspaceFileReferenceAttachmentsOptions = {},
): Promise<WorkspaceFileReferenceAttachment> {
  const metadata = await stat(absolutePath);
  if (!metadata.isFile()) {
    throw new Error(`Not a referenceable file: ${attachmentPath}`);
  }

  const handle = await open(absolutePath, "r");
  try {
    const headerLength = Math.min(metadata.size, ATTACHMENT_HEADER_SNIFF_BYTES);
    const headerBuffer = headerLength > 0 ? Buffer.allocUnsafe(headerLength) : Buffer.alloc(0);
    const headerBytesRead =
      headerLength > 0 ? await readHandleRange(handle, headerBuffer, 0, headerLength, 0) : 0;
    const header = headerBuffer.subarray(0, headerBytesRead);

    const image = detectSupportedImageFile(absolutePath, header);
    if (image) {
      return {
        kind: "image",
        path: attachmentPath,
        attachedAtUnixMs: Date.now(),
      };
    }

    if (hasSupportedImageExtension(absolutePath)) {
      throw new Error(`Image file validation failed: ${attachmentPath}`);
    }

    const video = detectSupportedVideoFile(absolutePath, header);
    if (video) {
      return {
        kind: "video",
        path: attachmentPath,
        attachedAtUnixMs: Date.now(),
      };
    }

    if (hasSupportedVideoExtension(absolutePath)) {
      throw new Error(`Video file validation failed: ${attachmentPath}`);
    }

    const audio = detectSupportedAudioFile(absolutePath, header);
    if (audio) {
      return {
        kind: "audio",
        path: attachmentPath,
        attachedAtUnixMs: Date.now(),
      };
    }

    if (hasSupportedAudioExtension(absolutePath)) {
      throw new Error(`Audio file validation failed: ${attachmentPath}`);
    }

    const document = detectSupportedDocumentFile(absolutePath, header);
    if (document) {
      return {
        kind: "document",
        path: attachmentPath,
        attachedAtUnixMs: Date.now(),
      };
    }

    if (hasSupportedDocumentExtension(absolutePath)) {
      throw new Error(`Document file validation failed: ${attachmentPath}`);
    }

    if (header.includes(0)) {
      throw new Error(`Referencing binary files is not supported yet: ${attachmentPath}`);
    }

    const maxContentBytes = Math.max(0, options.maxContentBytes ?? CONTEXT_INJECTION_MAX_BYTES);
    const targetBytes = Math.min(metadata.size, maxContentBytes);
    // When truncating, read one extra lookahead byte so `sliceUtf8Head` can tell whether
    // `bytes[maxContentBytes]` is a UTF-8 continuation byte and back off cleanly instead of
    // splitting a multi-byte character.
    const readBytes =
      metadata.size > maxContentBytes ? Math.min(metadata.size, maxContentBytes + 1) : targetBytes;

    let bytes: Buffer;
    let totalBytes: number;
    let truncated: boolean;

    if (readBytes <= header.length) {
      bytes = header;
      totalBytes = header.length < headerLength ? header.length : metadata.size;
      truncated = totalBytes > maxContentBytes;
    } else {
      const fullBuffer = Buffer.allocUnsafe(readBytes);
      header.copy(fullBuffer, 0);
      const remainingRead = await readHandleRange(
        handle,
        fullBuffer,
        header.length,
        readBytes - header.length,
        header.length,
      );
      const tailSlice = fullBuffer.subarray(header.length, header.length + remainingRead);
      if (tailSlice.includes(0)) {
        throw new Error(`Referencing binary files is not supported yet: ${attachmentPath}`);
      }
      const totalRead = header.length + remainingRead;
      bytes = fullBuffer.subarray(0, totalRead);
      const hitEofEarly = totalRead < readBytes;
      totalBytes = hitEofEarly ? totalRead : metadata.size;
      truncated = totalRead > maxContentBytes || (!hitEofEarly && metadata.size > maxContentBytes);
    }

    const content = truncated
      ? `${decodeUtf8(sliceUtf8Head(bytes, maxContentBytes))}\n\n...<file content truncated>`
      : bytes.subarray(0, Math.min(bytes.length, targetBytes)).toString("utf8");

    return {
      kind: "text",
      path: attachmentPath,
      totalBytes,
      truncated,
      attachedAtUnixMs: Date.now(),
      content,
    };
  } finally {
    await handle.close();
  }
}

async function collectWorkspaceFileReferenceIndexUncached(
  workspaceRoot: string,
): Promise<string[]> {
  const viaGit = await collectWorkspaceFileIndexViaGit(workspaceRoot);
  if (viaGit !== null) {
    return viaGit;
  }

  return collectWorkspaceFileIndexViaFastGlob(workspaceRoot);
}

async function collectWorkspaceFileIndexViaGit(workspaceRoot: string): Promise<string[] | null> {
  try {
    await stat(resolve(workspaceRoot, ".git"));
  } catch {
    return null;
  }

  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: workspaceRoot,
        windowsHide: true,
        maxBuffer: GIT_LS_FILES_MAX_BUFFER,
      },
    );

    return stdout
      .split("\0")
      .filter((entry) => entry.length > 0)
      .map((entry) => entry.replace(/\\/gu, "/"))
      .filter((entry) => pathPassesDefaultIgnoredDirectories(entry));
  } catch {
    return null;
  }
}

async function collectWorkspaceFileIndexViaFastGlob(workspaceRoot: string): Promise<string[]> {
  const globIgnore = [
    "**/.git/**",
    ...Array.from(DEFAULT_IGNORED_DIRECTORY_NAMES).map((directory) => `**/${directory}/**`),
  ];

  const entries = await fg("**/*", {
    cwd: workspaceRoot,
    onlyFiles: true,
    dot: true,
    followSymbolicLinks: false,
    suppressErrors: true,
    ignore: globIgnore,
  });

  const files: string[] = [];
  const matcherCache = new Map<
    string,
    Awaited<ReturnType<typeof cachedIgnoreMatchersForRelativeDir>>
  >();

  for (const entry of entries) {
    const relativePath = entry.replace(/\\/gu, "/");
    const parentDirRelPath = relativePath.includes("/")
      ? relativePath.slice(0, relativePath.lastIndexOf("/"))
      : "";
    if (
      parentDirRelPath.split("/").some((segment) => DEFAULT_IGNORED_DIRECTORY_NAMES.has(segment))
    ) {
      continue;
    }

    const matchers = await cachedIgnoreMatchersForRelativeDir(
      workspaceRoot,
      parentDirRelPath,
      matcherCache,
    );
    if (shouldIgnoreWorkspacePath(relativePath, false, matchers)) {
      continue;
    }

    files.push(relativePath);
  }

  return files;
}

function pathPassesDefaultIgnoredDirectories(relativePath: string): boolean {
  const segments = relativePath.replace(/\\/gu, "/").split("/");
  return !segments.some((segment) => DEFAULT_IGNORED_DIRECTORY_NAMES.has(segment));
}

export async function resolveWorkspaceFileReferencePath(
  workspaceRoot: string,
  referencePath: string,
): Promise<{ absolutePath: string; relativePath: string }> {
  const normalizedReferencePath = normalizeReferencePath(referencePath.replace(/\0/gu, "").trim());
  if (!normalizedReferencePath) {
    throw new Error("No file path specified");
  }
  if (
    isAbsolute(referencePath) ||
    isAbsolute(normalizedReferencePath) ||
    normalizedReferencePath.startsWith("/")
  ) {
    const canonicalTarget = await realpath(normalizedReferencePath);
    return {
      absolutePath: canonicalTarget,
      relativePath: normalizedReferencePath,
    };
  }

  const segments = normalizedReferencePath.split("/").filter((segment) => segment.length > 0);
  if (segments.includes("..")) {
    throw new Error(`Referencing files outside the workspace is not supported: ${referencePath}`);
  }

  const workspaceRootResolved = await canonicalWorkspaceRoot(workspaceRoot);
  const targetPath = resolve(workspaceRootResolved, ...segments);
  const relativeTarget = relative(workspaceRootResolved, targetPath);
  if (relativeTarget.startsWith("..") || isAbsolute(relativeTarget)) {
    throw new Error(`Referencing files outside the workspace is not supported: ${referencePath}`);
  }

  const canonicalTarget = await realpath(targetPath);
  const canonicalRelativeTarget = relative(workspaceRootResolved, canonicalTarget);
  if (canonicalRelativeTarget.startsWith("..") || isAbsolute(canonicalRelativeTarget)) {
    throw new Error(`Referencing files outside the workspace is not supported: ${referencePath}`);
  }

  return {
    absolutePath: canonicalTarget,
    relativePath: canonicalRelativeTarget.replace(/\\/gu, "/"),
  };
}

async function canonicalWorkspaceRoot(workspaceRoot: string): Promise<string> {
  const resolved = resolve(workspaceRoot);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}
