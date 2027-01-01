import { lstat, mkdir, open, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  APPLY_PATCH_HOST_TOOL_NAME,
  decodeUtf8,
  sliceUtf8Head,
  type ToolExecutionFileChangeDiff,
} from "@spiritagent/agent-core";
import type {
  ApplyPatchOperation,
  HostToolExecutionOutput,
  HostToolRequest,
  HostWritableFileToolRequest,
} from "@spiritagent/api/tools";
import { APPROVAL_FILE_PREVIEW_MAX_BYTES } from "@spiritagent/permissions/approval-file-preview";
import { applyDiff } from "@spiritagent/workspace/apply-diff";
import {
  createHostFileSnapshotFromContent,
  createMissingHostFileSnapshot,
  type HostFileChangeKind,
  type HostFileChangeRequestSummary,
  type HostRecordedFileChange,
} from "@spiritagent/workspace/file-rewind";
import {
  detectSupportedImageFile,
  hasSupportedImageExtension,
} from "@spiritagent/workspace/image-file-support";
import {
  GENERATED_IMAGES_DIR,
  openGeneratedMediaFile,
  resolveGeneratedMediaPath,
} from "@spiritagent/workspace/generated-media";
import { canonicalizePath, isRelativePathEscape } from "@spiritagent/workspace/path-containment";
import {
  detectSupportedVideoFile,
  hasSupportedVideoExtension,
} from "@spiritagent/workspace/video-file-support";

import { createImageToolOutput, createVideoToolOutput } from "./media-tools.js";
import { createHostToolTextOutput, type ToolServiceContext } from "./tool-service-context.js";

/** Safety cap on UTF-8 bytes returned by a single `read_file` call (stays well under the 4 MiB sandbox boundary). */
const MAX_READ_FILE_BYTES_DEFAULT = 2 * 1024 * 1024;
/** Leading bytes sniffed for image/video signatures and NUL binary detection before streaming text. */
const READ_FILE_SNIFF_BYTES = 8 * 1024;
/** Reusable chunk buffer size for streaming large text files without loading full files into RAM. */
const READ_FILE_STREAM_CHUNK_BYTES = 256 * 1024;

export interface ResolvedReadFileTarget {
  canonicalPath: string;
  generated: boolean;
}

export type SpiritDataWritePathKind =
  | "outside"
  | "session-storage"
  | "host-managed-immutable"
  | "spirit-data";

export function classifyCanonicalSpiritDataWritePath(
  canonicalTarget: string,
  canonicalDataRoot: string,
): SpiritDataWritePathKind {
  const relative = path.relative(canonicalDataRoot, canonicalTarget);
  if (isRelativePathEscape(relative)) {
    return "outside";
  }
  const posixLower = relative.replaceAll("\\", "/").toLowerCase();
  if (/^(?:sessions\.db(?:-wal|-shm)?$|(?:sessions|blobs)(?:\/|$))/u.test(posixLower)) {
    return "session-storage";
  }
  if (/^(?:config\.json(?:\.lock)?$|workspace-capability-trust\.json$)/u.test(posixLower)) {
    return "host-managed-immutable";
  }
  return "spirit-data";
}

export async function resolveExistingAbsoluteDirectory(input: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("path must not be empty");
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`ls only accepts absolute paths: ${trimmed}`);
  }
  const canonical = await realpath(trimmed);
  const st = await lstat(canonical);
  if (!st.isDirectory()) {
    throw new Error(`Not a directory: ${canonical}`);
  }
  return canonical;
}

export async function resolveReadFileTarget(
  ctx: Pick<ToolServiceContext, "workspaceRoot" | "spiritDataDir">,
  input: string,
): Promise<ResolvedReadFileTarget> {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("path must not be empty");
  }

  const generated = await resolveGeneratedMediaPath(ctx.spiritDataDir, trimmed);
  if (generated) return { canonicalPath: generated, generated: true };
  // Let realpath traverse absolute paths before collapsing any symlink/.. segments.
  const raw = path.isAbsolute(trimmed) ? trimmed : path.resolve(ctx.workspaceRoot, trimmed);
  return { canonicalPath: await realpath(raw), generated: false };
}

export function resolveWorkspaceWriteTarget(
  ctx: Pick<ToolServiceContext, "workspaceRoot" | "spiritDataDir">,
  input: string,
): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("path must not be empty");
  }
  // Writes are gated by authorize(); do not re-apply a workspace allowlist here.
  const target = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(ctx.workspaceRoot, trimmed);
  const classification = classifyCanonicalSpiritDataWritePath(
    canonicalizePath(target),
    canonicalizePath(ctx.spiritDataDir),
  );
  if (classification === "session-storage") {
    throw new Error("Session storage is read-only and managed by the host.");
  }
  if (classification === "host-managed-immutable") {
    throw new Error(
      "Host configuration and trust files are managed by the host and cannot be modified by file tools.",
    );
  }
  return target;
}

async function readSniffPrefix(
  fh: FileHandle,
  hintSize: number,
): Promise<{ sniff: Buffer; reachedEof: boolean }> {
  const targetLen =
    hintSize > 0 ? Math.min(hintSize, READ_FILE_SNIFF_BYTES) : READ_FILE_SNIFF_BYTES;
  const buf = Buffer.allocUnsafe(targetLen);
  let total = 0;
  let reachedEof = false;
  while (total < targetLen) {
    const { bytesRead } = await fh.read(buf, total, targetLen - total, total);
    if (bytesRead === 0) {
      reachedEof = true;
      break;
    }
    total += bytesRead;
  }
  return { sniff: buf.subarray(0, total), reachedEof };
}

function sliceUtf8PrefixToMaxBytes(raw: Buffer): string {
  let prefix = decodeUtf8(sliceUtf8Head(raw, MAX_READ_FILE_BYTES_DEFAULT));
  if (Buffer.byteLength(prefix, "utf8") > MAX_READ_FILE_BYTES_DEFAULT) {
    prefix = decodeUtf8(sliceUtf8Head(Buffer.from(prefix, "utf8"), MAX_READ_FILE_BYTES_DEFAULT));
  }
  return prefix;
}

async function readTextFileSlice(
  fh: FileHandle,
  sniff: Buffer,
  sniffReachedEof: boolean,
  start: number,
  limit: number | undefined,
  errorPath: string,
): Promise<{
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  content: string;
}> {
  const requestedEnd = limit !== undefined ? start + limit - 1 : Number.POSITIVE_INFINITY;
  // Keep the selected byte range in chunks. Each CRLF occupies one extra byte
  // on disk, and an oversized first line needs one UTF-8 code point of lookahead.
  const firstLineLimit = MAX_READ_FILE_BYTES_DEFAULT + 4;
  const parts: Buffer[] = [];
  let fileOffset = 0;
  let totalLines = 1;
  let startByte = 0;
  let endByte = 0;
  let endLine = start;
  let crlfCount = 0;
  let previousCr = false;
  let byteCapped = false;
  let firstLineOverflowed = false;

  const finishLine = (rawEnd: number, crlf: boolean): void => {
    const end = crlf ? rawEnd - 1 : rawEnd;
    if (end - startByte - crlfCount > MAX_READ_FILE_BYTES_DEFAULT) {
      byteCapped = true;
      if (totalLines <= start) {
        firstLineOverflowed = rawEnd - startByte > firstLineLimit;
        endByte = firstLineOverflowed ? startByte + firstLineLimit : end;
        endLine = totalLines;
      }
      return;
    }
    endByte = end;
    endLine = totalLines;
    if (crlf) crlfCount += 1;
  };

  const processChunk = (chunk: Buffer): void => {
    // Count all lines even after the requested range or byte budget is exhausted.
    for (let nl = chunk.indexOf(0x0a); nl !== -1; nl = chunk.indexOf(0x0a, nl + 1)) {
      if (totalLines < start) {
        startByte = fileOffset + nl + 1;
      } else if (totalLines <= requestedEnd && !byteCapped) {
        finishLine(fileOffset + nl, nl === 0 ? previousCr : chunk[nl - 1] === 0x0d);
      }
      totalLines += 1;
    }

    if (totalLines >= start) {
      const from = Math.max(0, startByte - fileOffset);
      const keepUntil =
        totalLines > requestedEnd || byteCapped ? endByte : startByte + firstLineLimit + crlfCount;
      if (from < chunk.length && fileOffset + from < keepUntil) {
        // Subsequent reads overwrite the stream buffer.
        parts.push(Buffer.from(chunk.subarray(from, keepUntil - fileOffset)));
      }
    }
    fileOffset += chunk.length;
    previousCr = chunk[chunk.length - 1] === 0x0d;
  };

  processChunk(sniff);
  if (!sniffReachedEof) {
    const chunkBuf = Buffer.allocUnsafe(READ_FILE_STREAM_CHUNK_BYTES);
    while (true) {
      const { bytesRead } = await fh.read(chunkBuf, 0, READ_FILE_STREAM_CHUNK_BYTES, fileOffset);
      if (bytesRead === 0) break;
      const chunk = chunkBuf.subarray(0, bytesRead);
      if (chunk.includes(0)) {
        throw new Error(`Reading binary files as text is not supported: ${errorPath}`);
      }
      processChunk(chunk);
    }
  }

  const startLine = Math.min(start, totalLines);
  if (start > totalLines) {
    // Clamp a request beyond EOF to the last line without retaining skipped lines.
    const tail = Buffer.allocUnsafe(Math.min(fileOffset - startByte, firstLineLimit + 1));
    let tailBytes = 0;
    while (tailBytes < tail.length) {
      const { bytesRead } = await fh.read(
        tail,
        tailBytes,
        tail.length - tailBytes,
        startByte + tailBytes,
      );
      if (bytesRead === 0) break;
      tailBytes += bytesRead;
    }
    parts.push(tail.subarray(0, tailBytes));
    finishLine(startByte + tailBytes, false);
  } else if (!byteCapped && totalLines <= requestedEnd) {
    finishLine(fileOffset, false);
  }

  const length = endByte - startByte;
  const raw = parts.length === 1 ? parts[0]!.subarray(0, length) : Buffer.concat(parts, length);
  let content = firstLineOverflowed ? sliceUtf8PrefixToMaxBytes(raw) : raw.toString("utf8");
  if (crlfCount > 0) content = content.replaceAll("\r\n", "\n");
  if (Buffer.byteLength(content, "utf8") > MAX_READ_FILE_BYTES_DEFAULT) {
    // Replacement characters can make malformed UTF-8 exceed the original byte
    // count. Keep whole lines unless the very first line already exceeds the cap.
    const encoded = Buffer.from(content, "utf8");
    const cut = encoded.lastIndexOf(0x0a, MAX_READ_FILE_BYTES_DEFAULT);
    content = cut === -1 ? sliceUtf8PrefixToMaxBytes(encoded) : encoded.toString("utf8", 0, cut);
    byteCapped = true;
    endLine = startLine;
    for (let nl = content.indexOf("\n"); nl !== -1; nl = content.indexOf("\n", nl + 1)) {
      endLine += 1;
    }
  }
  return { startLine, endLine, totalLines, truncated: endLine < totalLines || byteCapped, content };
}

export async function executeReadFile(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "getModelCompatibilityProfile" | "persistMedia"
  >,
  inputPath: string | ResolvedReadFileTarget,
  offset?: number,
  limit?: number,
): Promise<HostToolExecutionOutput> {
  const target =
    typeof inputPath === "string" ? await resolveReadFileTarget(ctx, inputPath) : inputPath;
  const canonical = target.canonicalPath;

  let fh: FileHandle | undefined;
  let sniff: Buffer;
  let sniffReachedEof: boolean;
  try {
    let size: number;
    if (target.generated) {
      // Never fall back to a normal read if the exempt file changed after authorization.
      const directory = path.dirname(canonical);
      const kind = path.basename(directory) === GENERATED_IMAGES_DIR ? "image" : "video";
      const media = await openGeneratedMediaFile(
        path.dirname(directory),
        kind,
        path.basename(canonical),
      );
      if (!media) throw new Error(`Generated media changed after authorization: ${canonical}`);
      fh = media.handle;
      size = media.size;
    } else {
      const st = await lstat(canonical);
      if (!st.isFile()) throw new Error(`Not a file: ${canonical}`);
      fh = await open(canonical, "r");
      size = st.size;
    }
    const prefix = await readSniffPrefix(fh, size);
    sniff = prefix.sniff;
    sniffReachedEof = prefix.reachedEof;
  } catch (error) {
    if (fh) {
      await fh.close().catch(() => {});
    }
    if (error instanceof Error && error.message.includes(canonical)) {
      throw error;
    }
    throw new Error(`Failed to read file: ${canonical}`, { cause: error });
  }

  try {
    const image = detectSupportedImageFile(canonical, sniff);
    if (image) {
      const output = createImageToolOutput(ctx, canonical, canonical, image.mimeType);
      const part = output.content.find((item) => item.type === "image");
      if (part && ctx.persistMedia) {
        const bytes = await fh.readFile();
        if (!detectSupportedImageFile(canonical, bytes))
          throw new Error("Media changed while reading.");
        part.path = await ctx.persistMedia(bytes, image.extension);
      }
      return output;
    }

    if (hasSupportedImageExtension(canonical)) {
      throw new Error(`Image file validation failed: ${canonical}`);
    }

    const video = detectSupportedVideoFile(canonical, sniff);
    if (video) {
      const output = createVideoToolOutput(ctx, canonical, canonical, video.mimeType);
      const part = output.content.find((item) => item.type === "video");
      if (part && ctx.persistMedia) {
        const bytes = await fh.readFile();
        if (!detectSupportedVideoFile(canonical, bytes))
          throw new Error("Media changed while reading.");
        part.path = await ctx.persistMedia(bytes, video.extension);
      }
      return output;
    }

    if (hasSupportedVideoExtension(canonical)) {
      throw new Error(`Video file validation failed: ${canonical}`);
    }

    if (sniff.includes(0)) {
      throw new Error(`Reading binary files as text is not supported: ${canonical}`);
    }

    const start = offset ?? 1;
    if (!Number.isInteger(start) || start < 1) {
      throw new Error("offset is 1-based");
    }

    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new Error("limit must be >= 1");
    }

    let sliced;
    try {
      sliced = await readTextFileSlice(fh, sniff, sniffReachedEof, start, limit, canonical);
    } catch (error) {
      if (error instanceof Error && error.message.includes(canonical)) {
        throw error;
      }
      throw new Error(`Failed to read file: ${canonical}`, { cause: error });
    }

    return createHostToolTextOutput(
      JSON.stringify({
        kind: "text",
        path: canonical,
        startLine: sliced.startLine,
        endLine: sliced.endLine,
        totalLines: sliced.totalLines,
        truncated: sliced.truncated,
        content: sliced.content,
      }),
    );
  } finally {
    await fh.close();
  }
}

async function assertExistingWritableFile(
  target: string,
): Promise<{ mtimeMs: number; size: number }> {
  let st;
  try {
    st = await lstat(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") {
      throw new Error(`Path does not exist or is inaccessible: ${target}`, { cause: error });
    }
    throw error;
  }
  if (!st.isFile()) {
    throw new Error(`Not a file: ${target}`);
  }
  return st;
}

async function assertTargetDoesNotExist(target: string): Promise<void> {
  try {
    await lstat(target);
    throw new Error(`File already exists: ${target}`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return;
    }
    throw error;
  }
}

export async function executeCreateFile<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "create_file" }>,
): Promise<string> {
  const inputPath = request.path;
  const content = request.content;
  const target = resolveWorkspaceWriteTarget(ctx, inputPath);
  await assertTargetDoesNotExist(target);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  const chars = countUnicodeCodePoints(content);
  if (ctx.fileChangeObserver) {
    const afterStat = await lstat(target);
    await recordWritableFileChange(
      ctx,
      request,
      target,
      createMissingHostFileSnapshot(),
      createHostFileSnapshotFromContent(content, afterStat),
      "create_file",
      {
        name: "create_file",
        path: request.path,
        contentChars: chars,
      },
    );
  }
  return JSON.stringify({
    action: "create_file",
    path: target,
    chars,
  });
}

export async function executeEditFile<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "edit_file" }>,
): Promise<string> {
  const inputPath = request.path;
  const oldText = request.old_text;
  const newText = request.new_text;
  if (!oldText.length) {
    throw new Error("edit_file old_text must not be empty");
  }
  const target = resolveWorkspaceWriteTarget(ctx, inputPath);
  const beforeStat = await assertExistingWritableFile(target);

  const source = await readFile(target, "utf8");
  const occurrences = countSubstringOccurrences(source, oldText);
  let updated: string;
  let matchMode: "normalized_newlines" | undefined;

  if (occurrences === 0) {
    const replaced = replaceSingleMatchAllowingNewlineDifferences(source, oldText, newText);
    if (!replaced) {
      throw new Error("edit_file failed: old_text did not match the target file");
    }
    updated = replaced.updated;
    matchMode = "normalized_newlines";
  } else if (occurrences > 1) {
    throw new Error(
      `edit_file failed: old_text matched ${occurrences} times; provide a more specific snippet`,
    );
  } else {
    updated = source.replace(oldText, () => newText);
  }

  await writeFile(target, updated, "utf8");
  const oldChars = countUnicodeCodePoints(oldText);
  const newChars = countUnicodeCodePoints(newText);
  if (ctx.fileChangeObserver) {
    const afterStat = await lstat(target);
    await recordWritableFileChange(
      ctx,
      request,
      target,
      createHostFileSnapshotFromContent(source, beforeStat),
      createHostFileSnapshotFromContent(updated, afterStat),
      "edit_file",
      {
        name: "edit_file",
        path: request.path,
        oldChars,
        newChars,
      },
    );
  }

  return JSON.stringify({
    action: "edit_file",
    path: target,
    replacedOnce: true,
    ...(matchMode ? { matchMode } : {}),
    oldChars,
    newChars,
  });
}

export async function executeApplyPatch<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: typeof APPLY_PATCH_HOST_TOOL_NAME }>,
): Promise<HostToolExecutionOutput> {
  const { operation } = request;
  switch (operation.type) {
    case "create_file": {
      if (operation.diff === undefined || operation.diff.trim().length === 0) {
        throw new Error("apply_patch create_file requires a non-empty diff");
      }
      const content = applyDiff("", operation.diff, "create");
      const summary = await executeCreateFile(ctx, {
        name: "create_file",
        path: operation.path,
        content,
      });
      return hostOutputWithFileChangeDiff(summary, {
        path: operation.path,
        before: "",
        after: content,
      });
    }
    case "update_file": {
      if (operation.diff === undefined || operation.diff.trim().length === 0) {
        throw new Error("apply_patch update_file requires a non-empty diff");
      }
      const inputPath = operation.path;
      const target = resolveWorkspaceWriteTarget(ctx, inputPath);
      const beforeStat = await assertExistingWritableFile(target);
      const source = await readFile(target, "utf8");
      const updated = applyDiff(source, operation.diff);
      await writeFile(target, updated, "utf8");
      const oldChars = countUnicodeCodePoints(source);
      const newChars = countUnicodeCodePoints(updated);
      if (ctx.fileChangeObserver) {
        const afterStat = await lstat(target);
        await recordWritableFileChange(
          ctx,
          request,
          target,
          createHostFileSnapshotFromContent(source, beforeStat),
          createHostFileSnapshotFromContent(updated, afterStat),
          "edit_file",
          {
            name: "edit_file",
            path: operation.path,
            oldChars,
            newChars,
          },
        );
      }
      return hostOutputWithFileChangeDiff(
        JSON.stringify({
          action: "apply_patch",
          operation: "update_file",
          path: target,
          oldChars,
          newChars,
        }),
        { path: operation.path, before: source, after: updated },
      );
    }
    case "delete_file": {
      const { summary, doomed } = await deleteFileInternal(
        ctx,
        {
          name: "delete_file",
          path: operation.path,
        },
        true,
      );
      if (doomed === undefined) {
        return createHostToolTextOutput(summary);
      }
      return hostOutputWithFileChangeDiff(summary, {
        path: operation.path,
        before: doomed,
        after: "",
      });
    }
    default:
      throw new Error(
        `Unsupported apply_patch operation: ${(operation as ApplyPatchOperation).type}`,
      );
  }
}

async function deleteFileInternal<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "delete_file" }>,
  captureBeforeContent: boolean,
): Promise<{ summary: string; doomed?: string }> {
  const inputPath = request.path;
  const target = resolveWorkspaceWriteTarget(ctx, inputPath);
  const beforeStat = await assertExistingWritableFile(target);
  const shouldReadContent = captureBeforeContent || ctx.fileChangeObserver !== undefined;
  const doomed = shouldReadContent ? await readFile(target, "utf8") : undefined;
  await unlink(target);
  if (ctx.fileChangeObserver && doomed !== undefined) {
    await recordWritableFileChange(
      ctx,
      request,
      target,
      createHostFileSnapshotFromContent(doomed, beforeStat),
      createMissingHostFileSnapshot(),
      "delete_file",
      {
        name: "delete_file",
        path: request.path,
      },
    );
  }
  return {
    summary: JSON.stringify({
      action: "delete_file",
      path: target,
    }),
    ...(doomed !== undefined ? { doomed } : {}),
  };
}

export async function executeDeleteFile<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "delete_file" }>,
): Promise<string> {
  const { summary } = await deleteFileInternal(ctx, request, false);
  return summary;
}

export function replaceSingleMatchAllowingNewlineDifferences(
  source: string,
  oldText: string,
  newText: string,
): { updated: string } | undefined {
  if (!oldText.length) {
    return undefined;
  }
  const normalizedSource = normalizeLineEndings(source);
  const normalizedOld = normalizeLineEndings(oldText);
  if (!normalizedOld.length) {
    return undefined;
  }
  const normalizedStart = normalizedSource.indexOf(normalizedOld);
  if (normalizedStart === -1) {
    return undefined;
  }
  if (normalizedSource.indexOf(normalizedOld, normalizedStart + 1) !== -1) {
    return undefined;
  }

  const normalizedEnd = normalizedStart + normalizedOld.length;
  const offsets = mapNormalizedRangeToSourceRange(source, normalizedStart, normalizedEnd);
  if (!offsets) {
    return undefined;
  }
  const { start: sourceStart, end: sourceEnd } = offsets;
  const matchedSlice = source.slice(sourceStart, sourceEnd);
  const replacement = rewriteLineEndings(newText, preferredLineEndingStyle(matchedSlice, source));
  return { updated: `${source.slice(0, sourceStart)}${replacement}${source.slice(sourceEnd)}` };
}

/**
 * Attaches the exact before/after pair of an apply_patch write to the tool output, so hosts can
 * render a real diff on the completed tool card. Over-sized sides drop the payload; the card
 * then falls back to reconstructing the diff from the patch text.
 */
function hostOutputWithFileChangeDiff(
  summaryText: string,
  fileChangeDiff: ToolExecutionFileChangeDiff,
): HostToolExecutionOutput {
  const output = createHostToolTextOutput(summaryText);
  if (
    Buffer.byteLength(fileChangeDiff.before, "utf8") > APPROVAL_FILE_PREVIEW_MAX_BYTES ||
    Buffer.byteLength(fileChangeDiff.after, "utf8") > APPROVAL_FILE_PREVIEW_MAX_BYTES
  ) {
    return output;
  }
  return { ...output, hostUi: { fileChangeDiff } };
}

async function recordWritableFileChange<QuestionSpec>(
  ctx: Pick<ToolServiceContext, "fileChangeObserver" | "requestMetadataFor">,
  request: HostWritableFileToolRequest<QuestionSpec>,
  resolvedPath: string,
  before: HostRecordedFileChange["before"],
  after: HostRecordedFileChange["after"],
  kind: HostFileChangeKind,
  summary: HostFileChangeRequestSummary,
): Promise<void> {
  if (!ctx.fileChangeObserver) {
    return;
  }

  const metadata = ctx.requestMetadataFor(request);
  const change: HostRecordedFileChange = {
    kind,
    path: summary.path,
    resolvedPath,
    toolName: metadata?.toolName ?? request.name,
    ...(metadata?.toolCallId ? { toolCallId: metadata.toolCallId } : {}),
    ...(metadata?.subagentSessionId ? { subagentSessionId: metadata.subagentSessionId } : {}),
    ...(metadata?.subagentTitle ? { subagentTitle: metadata.subagentTitle } : {}),
    request: summary,
    before,
    after,
    createdAtUnixMs: Date.now(),
  };

  try {
    await ctx.fileChangeObserver.recordFileChange(change);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `File change was written, but recording the rewind snapshot failed: ${message}`,
      { cause: error },
    );
  }
}

function countUnicodeCodePoints(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
      }
    }
    count += 1;
  }
  return count;
}

function countSubstringOccurrences(haystack: string, needle: string): number {
  if (!needle.length) {
    return 0;
  }
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      break;
    }
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function lineEndingStyle(text: string): "none" | "crlf" | "lf" | "cr" | "mixed" {
  let hasCrlf = false;
  let hasLf = false;
  let hasCr = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x0d) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 0x0a) {
        hasCrlf = true;
        i += 1;
      } else {
        hasCr = true;
      }
    } else if (code === 0x0a) {
      hasLf = true;
    }
    if ((hasCrlf ? 1 : 0) + (hasLf ? 1 : 0) + (hasCr ? 1 : 0) > 1) {
      return "mixed";
    }
  }
  if (hasCrlf) {
    return "crlf";
  }
  if (hasLf) {
    return "lf";
  }
  if (hasCr) {
    return "cr";
  }
  return "none";
}

function rewriteLineEndings(text: string, targetStyle: "crlf" | "lf" | "cr"): string {
  const normalized = normalizeLineEndings(text);
  if (targetStyle === "crlf") {
    return normalized.replace(/\n/g, "\r\n");
  }
  if (targetStyle === "cr") {
    return normalized.replace(/\n/g, "\r");
  }
  return normalized;
}

function preferredLineEndingStyle(matchedSlice: string, source: string): "crlf" | "lf" | "cr" {
  const matchedStyle = lineEndingStyle(matchedSlice);
  if (matchedStyle === "crlf" || matchedStyle === "lf" || matchedStyle === "cr") {
    return matchedStyle;
  }
  const sourceStyle = lineEndingStyle(source);
  if (sourceStyle === "crlf" || sourceStyle === "cr") {
    return sourceStyle;
  }
  return "lf";
}

/**
 * Maps a `[normalizedStart, normalizedEnd]` UTF-16 range from `normalizeLineEndings(source)`
 * back to the exact `[start, end]` range in `source`. Only `\r\n` changes UTF-16 length
 * (2 code units -> 1), so jumping between `\r\n` positions via `indexOf` maps both endpoints
 * in one zero-allocation pass.
 */
function mapNormalizedRangeToSourceRange(
  source: string,
  normalizedStart: number,
  normalizedEnd: number,
): { start: number; end: number } | undefined {
  let delta = 0;
  let searchFrom = 0;

  while (true) {
    const crlfPos = source.indexOf("\r\n", searchFrom);
    if (crlfPos === -1 || crlfPos - delta >= normalizedStart) {
      break;
    }
    delta += 1;
    searchFrom = crlfPos + 2;
  }
  const start = normalizedStart + delta;

  while (true) {
    const crlfPos = source.indexOf("\r\n", searchFrom);
    if (crlfPos === -1 || crlfPos - delta >= normalizedEnd) {
      break;
    }
    delta += 1;
    searchFrom = crlfPos + 2;
  }
  const end = normalizedEnd + delta;

  if (start > source.length || end > source.length) {
    return undefined;
  }
  return { start, end };
}
