import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  APPLY_PATCH_HOST_TOOL_NAME,
  decodeUtf8,
  encodeUtf8,
  sliceUtf8Head,
  type ToolExecutionFileChangeDiff,
} from "@spiritagent/agent-core";
import type {
  ApplyPatchOperation,
  HostFileToolRequest,
  HostToolExecutionOutput,
  HostToolRequest,
  HostWritableFileToolRequest,
} from "@spiritagent/api/tools";
import { isPathUnderPlansDir, resolvePlanFilePath } from "@spiritagent/instructions/plans";
import { APPROVAL_FILE_PREVIEW_MAX_BYTES } from "@spiritagent/permissions/approval-file-preview";
import { product } from "@spiritagent/product";
import { applyDiff } from "@spiritagent/workspace/apply-diff";
import {
  readHostFileSnapshot,
  type HostFileChangeKind,
  type HostFileChangeRequestSummary,
  type HostRecordedFileChange,
} from "@spiritagent/workspace/file-rewind";
import {
  detectSupportedImageFile,
  hasSupportedImageExtension,
} from "@spiritagent/workspace/image-file-support";
import {
  generatedDirForKind,
  parseManagedGeneratedAssetReference,
} from "@spiritagent/workspace/managed-generated-asset";
import {
  canonicalizePath,
  isRelativePathEscape,
  pathHasPrefix,
} from "@spiritagent/workspace/path-containment";
import {
  detectSupportedVideoFile,
  hasSupportedVideoExtension,
} from "@spiritagent/workspace/video-file-support";

import { createImageToolOutput, createVideoToolOutput } from "./media-tools.js";
import { createHostToolTextOutput, type ToolServiceContext } from "./tool-service-context.js";

/** Safety cap on UTF-8 bytes returned by a single `read_file` call (stays well under the 4 MiB sandbox boundary). */
const MAX_READ_FILE_BYTES_DEFAULT = 2 * 1024 * 1024;

export interface ResolvedReadFileTarget {
  canonicalPath: string;
  displayPath: string;
  managed: boolean;
}

export type SpiritDataWritePathKind =
  | "outside"
  | "plans"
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
  if (/^plans(?:\/|$)/u.test(posixLower)) {
    return "plans";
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

async function resolveExistingFilePath(workspaceRoot: string, input: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("path must not be empty");
  }
  const raw = path.isAbsolute(trimmed) ? trimmed : path.resolve(workspaceRoot, trimmed);
  return realpath(raw);
}

export async function resolveReadFileTarget(
  ctx: Pick<ToolServiceContext, "workspaceRoot" | "spiritDataDir">,
  input: string,
): Promise<ResolvedReadFileTarget> {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("path must not be empty");
  }

  const managedCanonical = await tryResolveManagedGeneratedAssetPath(ctx.spiritDataDir, trimmed);
  if (managedCanonical) {
    return {
      canonicalPath: managedCanonical,
      displayPath: trimmed,
      managed: true,
    };
  }

  const canonicalPath = await resolveExistingFilePath(ctx.workspaceRoot, trimmed);
  return {
    canonicalPath,
    displayPath: canonicalPath,
    managed: false,
  };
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

export async function executeReadFile(
  ctx: Pick<ToolServiceContext, "workspaceRoot" | "spiritDataDir" | "getModelCompatibilityProfile">,
  inputPath: string,
  offset?: number,
  limit?: number,
): Promise<HostToolExecutionOutput> {
  const target = await resolveReadFileTarget(ctx, inputPath);
  const canonical = target.canonicalPath;
  const errorPath = target.managed ? target.displayPath : canonical;

  let st;
  let bytes;
  try {
    st = await lstat(canonical);
    if (!st.isFile()) {
      throw new Error(`Not a file: ${errorPath}`);
    }

    bytes = await readFile(canonical);
  } catch (error) {
    if (error instanceof Error && error.message.includes(errorPath)) {
      throw error;
    }
    throw new Error(`Failed to read file: ${errorPath}`, { cause: error });
  }

  const image = detectSupportedImageFile(canonical, bytes);
  if (image) {
    return createImageToolOutput(ctx, target.displayPath, canonical, image.mimeType);
  }

  if (hasSupportedImageExtension(canonical)) {
    throw new Error(`Image file validation failed: ${errorPath}`);
  }

  const video = detectSupportedVideoFile(canonical, bytes);
  if (video) {
    return createVideoToolOutput(ctx, target.displayPath, canonical, video.mimeType);
  }

  if (hasSupportedVideoExtension(canonical)) {
    throw new Error(`Video file validation failed: ${errorPath}`);
  }

  if (bytes.includes(0)) {
    throw new Error(`Reading binary files as text is not supported: ${errorPath}`);
  }

  const content = bytes.toString("utf8");
  const start = offset ?? 1;
  if (start === 0) {
    throw new Error("offset is 1-based");
  }

  if (limit !== undefined && limit < 1) {
    throw new Error("limit must be >= 1");
  }

  const lines = content.split(/\r?\n/u);
  const totalLines = lines.length;
  const maxLine = Math.max(totalLines, 1);
  const s = Math.min(start, maxLine);
  const requestedEnd = limit !== undefined ? Math.min(s + limit - 1, maxLine) : maxLine;

  const keptLines: string[] = [];
  let usedBytes = 0;
  let byteCapped = false;
  let e = s;

  for (let lineNum = s; lineNum <= requestedEnd; lineNum += 1) {
    const line = lines[lineNum - 1] ?? "";
    const separatorBytes = keptLines.length > 0 ? 1 : 0;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (usedBytes + separatorBytes + lineBytes > MAX_READ_FILE_BYTES_DEFAULT) {
      if (keptLines.length === 0) {
        // Single line exceeds the safety cap: return a UTF-8-safe prefix of that line.
        keptLines.push(decodeUtf8(sliceUtf8Head(encodeUtf8(line), MAX_READ_FILE_BYTES_DEFAULT)));
        e = lineNum;
      }
      byteCapped = true;
      break;
    }
    keptLines.push(line);
    usedBytes += separatorBytes + lineBytes;
    e = lineNum;
  }

  const slicedContent = keptLines.join("\n");

  return createHostToolTextOutput(
    JSON.stringify({
      kind: "text",
      path: target.displayPath,
      startLine: s,
      endLine: e,
      totalLines,
      truncated: e < totalLines || byteCapped,
      content: slicedContent,
    }),
  );
}

export async function executeCreateFile<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "context" | "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "create_file" }>,
): Promise<string> {
  const inputPath = request.path;
  const content = request.content;
  const target = resolveWorkspaceWriteTarget(ctx, inputPath);
  assertCreateFileAllowed(ctx, target);
  if (existsSync(target)) {
    throw new Error(`File already exists: ${target}`);
  }
  const before = await readHostFileSnapshot(target);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  const after = await readHostFileSnapshot(target);
  await recordFileChange(ctx, request, target, before, after);
  return JSON.stringify({
    action: "create_file",
    path: target,
    chars: [...content].length,
  });
}

export async function executeCreatePlan<QuestionSpec>(
  ctx: Pick<ToolServiceContext, "context" | "fileChangeObserver" | "requestMetadataFor">,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "create_plan" }>,
): Promise<string> {
  const content = request.content;
  const target = resolvePlanFilePath(ctx.context, request.plan_name);
  if (existsSync(target)) {
    throw new Error(`Plan file already exists: ${target}`);
  }
  const before = await readHostFileSnapshot(target);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  const after = await readHostFileSnapshot(target);
  await recordFileChange(ctx, request, target, before, after);
  return JSON.stringify({
    action: "create_plan",
    path: target,
    chars: [...content].length,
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
  if (!existsSync(target)) {
    throw new Error(`Path does not exist or is inaccessible: ${target}`);
  }
  const st = await lstat(target);
  if (!st.isFile()) {
    throw new Error(`Not a file: ${target}`);
  }

  const source = await readFile(target, "utf8");
  const before = await readHostFileSnapshot(target);
  const occurrences = countSubstringOccurrences(source, oldText);
  if (occurrences === 0) {
    const normalizedSource = normalizeLineEndings(source);
    const normalizedOld = normalizeLineEndings(oldText);
    const normalizedHits = countSubstringOccurrences(normalizedSource, normalizedOld);
    if (normalizedHits === 1) {
      const replaced = replaceSingleMatchAllowingNewlineDifferences(source, oldText, newText);
      if (replaced) {
        await writeFile(target, replaced.updated, "utf8");
        const after = await readHostFileSnapshot(target);
        await recordFileChange(ctx, request, target, before, after);
        return JSON.stringify({
          action: "edit_file",
          path: target,
          replacedOnce: true,
          matchMode: "normalized_newlines",
          oldChars: [...oldText].length,
          newChars: [...newText].length,
        });
      }
    }
    throw new Error("edit_file failed: old_text did not match the target file");
  }
  if (occurrences > 1) {
    throw new Error(
      `edit_file failed: old_text matched ${occurrences} times; provide a more specific snippet`,
    );
  }

  await writeFile(
    target,
    source.replace(oldText, () => newText),
    "utf8",
  );
  const after = await readHostFileSnapshot(target);
  await recordFileChange(ctx, request, target, before, after);
  return JSON.stringify({
    action: "edit_file",
    path: target,
    replacedOnce: true,
    oldChars: [...oldText].length,
    newChars: [...newText].length,
  });
}

export async function executeApplyPatch<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "context" | "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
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
      if (!existsSync(target)) {
        throw new Error(`Path does not exist or is inaccessible: ${target}`);
      }
      const st = await lstat(target);
      if (!st.isFile()) {
        throw new Error(`Not a file: ${target}`);
      }
      const source = await readFile(target, "utf8");
      const before = await readHostFileSnapshot(target);
      const updated = applyDiff(source, operation.diff);
      await writeFile(target, updated, "utf8");
      const after = await readHostFileSnapshot(target);
      await recordWritableFileChange(ctx, request, target, before, after, "edit_file", {
        name: "edit_file",
        path: operation.path,
        oldChars: [...source].length,
        newChars: [...updated].length,
      });
      return hostOutputWithFileChangeDiff(
        JSON.stringify({
          action: "apply_patch",
          operation: "update_file",
          path: target,
          oldChars: [...source].length,
          newChars: [...updated].length,
        }),
        { path: operation.path, before: source, after: updated },
      );
    }
    case "delete_file": {
      // Read the doomed content before unlink so the tool card can render a real delete diff.
      const target = resolveWorkspaceWriteTarget(ctx, operation.path);
      const doomed = await readFile(target, "utf8").catch(() => undefined);
      const summary = await executeDeleteFile(ctx, {
        name: "delete_file",
        path: operation.path,
      });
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

export async function executeDeleteFile<QuestionSpec>(
  ctx: Pick<
    ToolServiceContext,
    "workspaceRoot" | "spiritDataDir" | "fileChangeObserver" | "requestMetadataFor"
  >,
  request: Extract<HostToolRequest<QuestionSpec>, { name: "delete_file" }>,
): Promise<string> {
  const inputPath = request.path;
  const target = resolveWorkspaceWriteTarget(ctx, inputPath);
  if (!existsSync(target)) {
    throw new Error(`Path does not exist or is inaccessible: ${target}`);
  }
  const st = await lstat(target);
  if (!st.isFile()) {
    throw new Error(`Not a file: ${target}`);
  }
  const before = await readHostFileSnapshot(target);
  await unlink(target);
  const after = await readHostFileSnapshot(target);
  await recordFileChange(ctx, request, target, before, after);
  return JSON.stringify({
    action: "delete_file",
    path: target,
  });
}

export function replaceSingleMatchAllowingNewlineDifferences(
  source: string,
  oldText: string,
  newText: string,
): { updated: string } | undefined {
  const normalizedSource = normalizeLineEndings(source);
  const normalizedOld = normalizeLineEndings(oldText);
  const nBuf = Buffer.from(normalizedSource, "utf8");
  const oBuf = Buffer.from(normalizedOld, "utf8");
  const matches: number[] = [];
  if (!oBuf.length) {
    return undefined;
  }
  for (let index = 0; index <= nBuf.length - oBuf.length; index += 1) {
    if (nBuf.subarray(index, index + oBuf.length).equals(oBuf)) {
      matches.push(index);
    }
  }
  if (matches.length !== 1) {
    return undefined;
  }
  const normalizedStart = matches[0]!;
  const mapping = normalizedByteOffsetsToSourceByteOffsets(source);
  const normalizedEnd = normalizedStart + oBuf.length;
  const sourceStart = mapping[normalizedStart];
  const sourceEnd = mapping[normalizedEnd];
  if (sourceStart === undefined || sourceEnd === undefined) {
    return undefined;
  }
  const matchedBytes = Buffer.from(source, "utf8").subarray(sourceStart, sourceEnd);
  const matchedSlice = matchedBytes.toString("utf8");
  const replacement = rewriteLineEndings(newText, preferredLineEndingStyle(matchedSlice, source));
  const prefix = Buffer.from(source, "utf8").subarray(0, sourceStart).toString("utf8");
  const suffix = Buffer.from(source, "utf8").subarray(sourceEnd).toString("utf8");
  return { updated: `${prefix}${replacement}${suffix}` };
}

async function tryResolveManagedGeneratedAssetPath(
  spiritDataDir: string,
  reference: string,
): Promise<string | undefined> {
  const parsed = parseManagedGeneratedAssetReference(reference);
  if (!parsed) {
    return undefined;
  }

  const { kind, basename, reference: trimmed } = parsed;
  const assetLabel = kind === "image" ? "image" : "video";

  const managedRoot = path.join(spiritDataDir, generatedDirForKind(kind));
  const candidatePath = path.join(managedRoot, basename);
  try {
    const managedRootStats = await lstat(managedRoot);
    if (!managedRootStats.isDirectory() || managedRootStats.isSymbolicLink()) {
      throw new Error(`Invalid ${product.name}-managed ${assetLabel} directory: ${trimmed}`);
    }

    const candidate = await lstat(candidatePath);
    if (candidate.isSymbolicLink()) {
      throw new Error(
        `${product.name}-managed ${assetLabel} reference must not be a symlink: ${trimmed}`,
      );
    }
    if (!candidate.isFile()) {
      throw new Error(`${product.name}-managed ${assetLabel} not found: ${trimmed}`);
    }

    const [canonicalSpiritRoot, canonicalRoot, canonical] = await Promise.all([
      realpath(spiritDataDir),
      realpath(managedRoot),
      realpath(candidatePath),
    ]);
    if (!pathHasPrefix(canonicalRoot, canonicalSpiritRoot)) {
      throw new Error(
        `${product.name}-managed ${assetLabel} directory escapes allowed root: ${trimmed}`,
      );
    }
    if (!pathHasPrefix(canonical, canonicalRoot)) {
      throw new Error(
        `${product.name}-managed ${assetLabel} reference escapes allowed root: ${trimmed}`,
      );
    }

    const st = await lstat(canonical);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`${product.name}-managed ${assetLabel} not found: ${trimmed}`);
    }

    return canonical;
  } catch (error) {
    if (error instanceof Error && error.message.includes(trimmed)) {
      throw error;
    }
    throw new Error(`${product.name}-managed ${assetLabel} not found: ${trimmed}`, {
      cause: error,
    });
  }
}

function assertCreateFileAllowed(
  ctx: Pick<ToolServiceContext, "context">,
  resolvedPath: string,
): void {
  if (isPathUnderPlansDir(resolvedPath, ctx.context)) {
    throw new Error(
      "Use create_plan to create files under plans/; use edit_file to modify existing plan files.",
    );
  }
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
  const encoder = new TextEncoder();
  if (
    encoder.encode(fileChangeDiff.before).length > APPROVAL_FILE_PREVIEW_MAX_BYTES ||
    encoder.encode(fileChangeDiff.after).length > APPROVAL_FILE_PREVIEW_MAX_BYTES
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

async function recordFileChange<QuestionSpec>(
  ctx: Pick<ToolServiceContext, "fileChangeObserver" | "requestMetadataFor">,
  request: HostFileToolRequest<QuestionSpec>,
  resolvedPath: string,
  before: HostRecordedFileChange["before"],
  after: HostRecordedFileChange["after"],
): Promise<void> {
  const changeKind: HostFileChangeKind =
    request.name === "create_plan" ? "create_file" : request.name;
  await recordWritableFileChange(
    ctx,
    request,
    resolvedPath,
    before,
    after,
    changeKind,
    summarizeFileToolRequest(request),
  );
}

function summarizeFileToolRequest<QuestionSpec>(
  request: HostFileToolRequest<QuestionSpec>,
): HostFileChangeRequestSummary {
  switch (request.name) {
    case "create_file":
      return {
        name: request.name,
        path: request.path,
        contentChars: [...request.content].length,
      };
    case "create_plan":
      return {
        name: "create_file",
        path: request.plan_name,
        contentChars: [...request.content].length,
      };
    case "edit_file":
      return {
        name: request.name,
        path: request.path,
        oldChars: [...request.old_text].length,
        newChars: [...request.new_text].length,
      };
    case "delete_file":
      return {
        name: request.name,
        path: request.path,
      };
  }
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
  const hasCrlf = text.includes("\r\n");
  const normalized = text.replace(/\r\n/g, "");
  const hasLf = normalized.includes("\n");
  const hasCr = normalized.includes("\r");
  if (!hasCrlf && !hasLf && !hasCr) {
    return "none";
  }
  if (hasCrlf && !hasLf && !hasCr) {
    return "crlf";
  }
  if (!hasCrlf && hasLf && !hasCr) {
    return "lf";
  }
  if (!hasCrlf && !hasLf && hasCr) {
    return "cr";
  }
  return "mixed";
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

function normalizedByteOffsetsToSourceByteOffsets(source: string): number[] {
  const bytes = Buffer.from(source, "utf8");
  const mapping: number[] = [0];
  let index = 0;
  while (index < bytes.length) {
    if (bytes[index] === 0x0d && index + 1 < bytes.length && bytes[index + 1] === 0x0a) {
      mapping.push(index + 2);
      index += 2;
    } else if (bytes[index] === 0x0d) {
      mapping.push(index + 1);
      index += 1;
    } else {
      mapping.push(index + 1);
      index += 1;
    }
  }
  return mapping;
}
