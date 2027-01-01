import { open, readdir, stat } from "node:fs/promises";

import type {
  ToolApprovalFileContentPreview,
  ToolApprovalFileDiffPreview,
} from "@spiritagent/agent-core";

import { applyDiff } from "@spiritagent/workspace/apply-diff";

/** Match the desktop diff budget to keep unusable previews off the host bridge. */
export const APPROVAL_FILE_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const PREVIEW_BINARY_SNIFF_BYTES = 8 * 1024;

export type ApprovalFileDiffPreviewSource =
  | { kind: "create_file"; path: string; content: string }
  | { kind: "edit_file"; path: string; oldText: string; newText: string }
  | { kind: "delete_file"; path: string }
  | {
      kind: "apply_patch";
      operation: {
        type: "create_file" | "update_file" | "delete_file";
        path: string;
        diff?: string;
      };
    };

function capped(preview: ToolApprovalFileDiffPreview): ToolApprovalFileDiffPreview | undefined {
  if (
    Buffer.byteLength(preview.original, "utf8") > APPROVAL_FILE_PREVIEW_MAX_BYTES ||
    Buffer.byteLength(preview.modified, "utf8") > APPROVAL_FILE_PREVIEW_MAX_BYTES
  ) {
    return undefined;
  }
  return preview;
}

async function readBoundedPreviewText(
  filePath: string,
  options: { rejectBinary: boolean },
): Promise<string | undefined> {
  const st = await stat(filePath);
  if (st.isFile() && st.size > APPROVAL_FILE_PREVIEW_MAX_BYTES) {
    return undefined;
  }

  const fh = await open(filePath, "r");
  try {
    const initialSize =
      st.isFile() && st.size > 0
        ? Math.min(st.size + 1, PREVIEW_BINARY_SNIFF_BYTES)
        : PREVIEW_BINARY_SNIFF_BYTES;
    const sniffBuf = Buffer.allocUnsafe(initialSize);
    let sniffLen = 0;
    let reachedEof = false;
    while (sniffLen < initialSize) {
      const { bytesRead } = await fh.read(sniffBuf, sniffLen, initialSize - sniffLen, null);
      if (bytesRead === 0) {
        reachedEof = true;
        break;
      }
      sniffLen += bytesRead;
    }

    const sniff = sniffBuf.subarray(0, sniffLen);
    if (options.rejectBinary && sniff.includes(0)) {
      return undefined;
    }

    let fullBytes: Buffer;
    if (reachedEof) {
      fullBytes = sniff;
    } else {
      const maxRemaining = APPROVAL_FILE_PREVIEW_MAX_BYTES + 1 - sniffLen;
      const chunks: Buffer[] = sniffLen > 0 ? [sniff] : [];
      let remaining = maxRemaining;
      let totalLen = sniffLen;
      let fileOffset = sniffLen;
      while (remaining > 0) {
        const readSize =
          st.isFile() && st.size > fileOffset
            ? Math.min(st.size - fileOffset + 1, remaining, 256 * 1024)
            : Math.min(remaining, 256 * 1024);
        const chunk = Buffer.allocUnsafe(readSize);
        const { bytesRead } = await fh.read(chunk, 0, readSize, null);
        if (bytesRead === 0) {
          break;
        }
        const slice = chunk.subarray(0, bytesRead);
        if (options.rejectBinary && slice.includes(0)) {
          return undefined;
        }
        chunks.push(slice);
        totalLen += bytesRead;
        fileOffset += bytesRead;
        remaining -= bytesRead;
        if (totalLen > APPROVAL_FILE_PREVIEW_MAX_BYTES) {
          return undefined;
        }
      }
      fullBytes = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, totalLen);
    }

    if (fullBytes.length > APPROVAL_FILE_PREVIEW_MAX_BYTES) {
      return undefined;
    }

    const content = fullBytes.toString("utf8");
    if (Buffer.byteLength(content, "utf8") > APPROVAL_FILE_PREVIEW_MAX_BYTES) {
      return undefined;
    }
    return content;
  } finally {
    await fh.close();
  }
}

async function deletePreview(
  path: string,
  resolveWriteTarget: (inputPath: string) => string,
): Promise<ToolApprovalFileDiffPreview | undefined> {
  const original = await readBoundedPreviewText(resolveWriteTarget(path), { rejectBinary: false });
  if (original === undefined) {
    return undefined;
  }
  return capped({ path, original, modified: "", operation: "delete" });
}

async function applyPatchPreview(
  operation: { type: "create_file" | "update_file" | "delete_file"; path: string; diff?: string },
  resolveWriteTarget: (inputPath: string) => string,
): Promise<ToolApprovalFileDiffPreview | undefined> {
  switch (operation.type) {
    case "create_file": {
      if (operation.diff === undefined || operation.diff.trim().length === 0) {
        return undefined;
      }
      const modified = applyDiff("", operation.diff, "create");
      return capped({ path: operation.path, original: "", modified, operation: "create" });
    }
    case "update_file": {
      if (operation.diff === undefined || operation.diff.trim().length === 0) {
        return undefined;
      }
      const original = await readBoundedPreviewText(resolveWriteTarget(operation.path), {
        rejectBinary: false,
      });
      if (original === undefined) {
        return undefined;
      }
      const modified = applyDiff(original, operation.diff);
      return capped({ path: operation.path, original, modified, operation: "update" });
    }
    case "delete_file":
      return deletePreview(operation.path, resolveWriteTarget);
  }
}

/**
 * Resolves the preview for one approval source, or `undefined` when there is nothing meaningful
 * to show (empty edit, empty patch diff, over-sized content). Throws on unreadable targets or
 * inapplicable patches; the caller treats that as "no preview".
 */
export async function buildApprovalFileDiffPreview(
  source: ApprovalFileDiffPreviewSource,
  resolveWriteTarget: (inputPath: string) => string,
): Promise<ToolApprovalFileDiffPreview | undefined> {
  switch (source.kind) {
    case "create_file":
      return capped({
        path: source.path,
        original: "",
        modified: source.content,
        operation: "create",
      });
    case "edit_file":
      // Snippet-level pair (old_text vs new_text), mirroring the conversation tool diff.
      if (source.oldText.length === 0) {
        return undefined;
      }
      return capped({
        path: source.path,
        original: source.oldText,
        modified: source.newText,
        operation: "update",
      });
    case "delete_file":
      return deletePreview(source.path, resolveWriteTarget);
    case "apply_patch":
      return applyPatchPreview(source.operation, resolveWriteTarget);
  }
}

/** Takes a canonical target. Binary and oversized files omit previews. Read errors propagate. */
export async function buildApprovalFileContentPreview(
  canonical: string,
  operation: "read_file" | "ls",
): Promise<ToolApprovalFileContentPreview | undefined> {
  const content =
    operation === "ls"
      ? await listDirectoryPreviewLines(canonical)
      : await readBoundedPreviewText(canonical, { rejectBinary: true });
  if (content === undefined) {
    return undefined;
  }
  return { path: canonical, content };
}

/** Directory names first with a trailing slash, then files; same ordering as `executeLs`. */
async function listDirectoryPreviewLines(canonical: string): Promise<string | undefined> {
  const entries = await readdir(canonical, { withFileTypes: true });
  const directories: string[] = [];
  const files: string[] = [];
  // Sorting cannot change the byte count. Include one newline between adjacent entries.
  let bytes = Math.max(0, entries.length - 1);
  for (const entry of entries) {
    const directory = entry.isDirectory();
    const line = directory ? `${entry.name}/` : entry.name;
    bytes += Buffer.byteLength(line, "utf8");
    if (bytes > APPROVAL_FILE_PREVIEW_MAX_BYTES) return undefined;
    if (directory) directories.push(line);
    else files.push(line);
  }
  directories.sort((left, right) => left.localeCompare(right));
  files.sort((left, right) => left.localeCompare(right));
  const content = [...directories, ...files].join("\n");
  return content.includes("\0") ? undefined : content;
}
