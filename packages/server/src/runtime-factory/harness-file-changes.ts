import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { APPROVAL_FILE_PREVIEW_MAX_BYTES as MAX_BYTES } from "@spiritagent/permissions/approval-file-preview";
import type { HarnessOperation, HarnessTool } from "@spiritagent/provider";
import {
  createHostFileSnapshotFromContent,
  createMissingHostFileSnapshot,
  type HostFileChangeKind,
  type HostFileChangeObserver,
  type HostFileSnapshot,
} from "@spiritagent/workspace/file-rewind";
import { canonicalizePath, isRelativePathEscape } from "@spiritagent/workspace/path-containment";

type Write = Extract<HarnessOperation, { kind: HostFileChangeKind }>;

// Each native call can retain two full buffers until its terminal event arrives.
const MAX_PENDING_WRITES = 16;

function isWrite(op: HarnessOperation): op is Write {
  return op.kind === "create_file" || op.kind === "edit_file" || op.kind === "delete_file";
}

/** Both the approval preview and the recorded change must use the same unambiguous edits. */
export function applyHarnessEdits(
  original: string,
  edits: ReadonlyArray<{ original: string; modified: string }>,
): string | undefined {
  const ranges: Array<{ start: number; end: number; modified: string }> = [];
  let bytes = Buffer.byteLength(original);
  for (const edit of edits) {
    if (!edit.original) return undefined;
    const start = original.indexOf(edit.original);
    if (start < 0 || original.indexOf(edit.original, start + 1) !== -1) return undefined;
    bytes += Buffer.byteLength(edit.modified) - Buffer.byteLength(edit.original);
    ranges.push({ start, end: start + edit.original.length, modified: edit.modified });
  }
  if (bytes > MAX_BYTES) return undefined;
  ranges.sort((a, b) => a.start - b.start);
  let cursor = 0;
  let modified = "";
  for (const range of ranges) {
    if (range.start < cursor) return undefined;
    modified += original.slice(cursor, range.start) + range.modified;
    cursor = range.end;
  }
  return modified + original.slice(cursor);
}

/** Reject links even when dangling. A missing file is a valid snapshot only for ENOENT. */
async function snapshot(file: string): Promise<HostFileSnapshot | undefined> {
  if (canonicalizePath(file) !== file) return;
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return createMissingHostFileSnapshot();
  if (!info.isFile() || info.size > MAX_BYTES || info.nlink !== 1) return;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || (await realpath(file)) !== file)
      return;
    // Read through the checked descriptor with a hard cap even if the file grows.
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const content = bytes.subarray(0, total);
    const end = await lstat(file);
    if (
      total !== info.size ||
      end.dev !== info.dev ||
      end.ino !== info.ino ||
      end.ctimeMs !== info.ctimeMs ||
      !isUtf8(content) ||
      content.includes(0)
    )
      return;
    return createHostFileSnapshotFromContent(content.toString("utf8"), info);
  } finally {
    await handle.close();
  }
}

function expectedContent(op: Write, before: HostFileSnapshot): string | null | undefined {
  if (op.kind === "delete_file") {
    if (!before.file || (op.original !== undefined && op.original !== before.content)) return;
    return null;
  }
  if (op.kind === "create_file" || (!op.edits && op.original === undefined)) return op.modified;
  if (before.content === undefined) return;
  if (op.edits?.length) return applyHarnessEdits(before.content, op.edits);
  if (op.modified === undefined || op.original === undefined) return;
  if (op.original === before.content) return op.modified;
  return applyHarnessEdits(before.content, [{ original: op.original, modified: op.modified }]);
}

interface PendingWrite {
  toolCallId: string;
  toolName: HostFileChangeKind;
  kind: HostFileChangeKind;
  path: string;
  resolvedPath: string;
  before: HostFileSnapshot;
  expected: string | null;
  conflicted: boolean;
}

/** One per turn. Only an approved write can supply a preimage, never a provider event. */
export function createHarnessFileChanges(workspaceRoot: string, observer?: HostFileChangeObserver) {
  const pending = new Map<string, PendingWrite>();
  let queue = Promise.resolve();
  function enqueue(task: () => Promise<void>) {
    // A missing or unverifiable snapshot must not change the native tool's result.
    queue = queue.then(task).catch(() => {});
    return queue;
  }

  function target(file: string) {
    if (file.split(path.sep).includes("..")) return;
    const relative = path.relative(workspaceRoot, path.resolve(workspaceRoot, file));
    if (!relative || isRelativePathEscape(relative)) return;
    return path.join(canonicalizePath(workspaceRoot), relative);
  }

  return {
    allowed(tool: HarnessTool, toolCallId = tool.id) {
      return enqueue(async () => {
        const op = tool.operation;
        if (pending.delete(tool.id) || !observer || !isWrite(op)) return;
        const resolvedPath = target(op.path);
        if (!resolvedPath) return;
        // Overlapping calls can share a preimage even though only one produced the final bytes.
        let conflicted = false;
        for (const prior of pending.values()) {
          if (prior.resolvedPath === resolvedPath) {
            prior.conflicted = true;
            conflicted = true;
          }
        }
        if (pending.size >= MAX_PENDING_WRITES) return;
        const before = await snapshot(resolvedPath);
        if (!before) return;
        const expected = expectedContent(op, before);
        if (
          expected === undefined ||
          expected === before.content ||
          (expected !== null && Buffer.byteLength(expected) > MAX_BYTES)
        )
          return;
        // A content-only write reveals whether it creates or overwrites only on disk.
        const kind =
          expected === null ? "delete_file" : before.exists ? "edit_file" : "create_file";
        pending.set(tool.id, {
          toolCallId,
          toolName: op.kind,
          kind,
          path: op.path,
          resolvedPath,
          before,
          expected,
          conflicted,
        });
      });
    },
    failed(tool: HarnessTool) {
      void enqueue(async () => {
        pending.delete(tool.id);
      });
    },
    done(tool: HarnessTool) {
      return enqueue(async () => {
        const write = pending.get(tool.id);
        pending.delete(tool.id);
        const op = tool.operation;
        if (
          !observer ||
          !write ||
          write.conflicted ||
          !isWrite(op) ||
          (op.kind !== write.toolName && op.kind !== write.kind) ||
          target(op.path) !== write.resolvedPath
        )
          return;
        const { before, expected, resolvedPath, toolCallId, toolName, kind } = write;
        const after = await snapshot(resolvedPath);
        if (!after || (expected === null ? after.exists : after.content !== expected)) return;
        await observer.recordFileChange({
          kind,
          path: write.path,
          resolvedPath,
          toolName,
          toolCallId,
          request: { name: kind, path: write.path },
          before,
          after,
          createdAtUnixMs: Date.now(),
        });
      });
    },
    flush: () => queue,
  };
}
