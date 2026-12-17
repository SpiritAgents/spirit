import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

const readByteCountsByPath = new Map<string, number>();

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const trackedOpen: typeof actual.open = async (filePath, flags, mode) => {
    const handle = await actual.open(filePath, flags, mode);
    const key = String(filePath);
    const originalRead = handle.read.bind(handle);
    handle.read = (async (...args: Parameters<typeof handle.read>) => {
      const result = await originalRead(...args);
      readByteCountsByPath.set(key, (readByteCountsByPath.get(key) ?? 0) + result.bytesRead);
      return result;
    }) as typeof handle.read;
    return handle;
  };
  return {
    ...actual,
    open: trackedOpen,
  };
});

import {
  clearWorkspaceFileReferenceIndexCache,
  collectWorkspaceFileReferenceIndex,
  getWorkspaceFileReferenceIndexSnapshot,
  localFileAttachmentFromPath,
  WORKSPACE_FILE_INDEX_CACHE_MAX_ENTRIES,
} from "./workspace-file-references.js";

test("workspace file reference index cache enforces LRU eviction and promotes recently accessed roots", async () => {
  const dirs: string[] = [];
  try {
    await clearWorkspaceFileReferenceIndexCache();

    for (let index = 0; index < WORKSPACE_FILE_INDEX_CACHE_MAX_ENTRIES; index += 1) {
      const dir = await mkdtemp(join(tmpdir(), `spirit-file-ref-lru-${index}-`));
      dirs.push(dir);
      await writeFile(join(dir, `file-${index}.txt`), `content ${index}\n`);
      await collectWorkspaceFileReferenceIndex(dir);
    }

    // Touch dirs[0] so dirs[1] becomes the least-recently-used entry.
    const touched = await getWorkspaceFileReferenceIndexSnapshot(dirs[0]!);
    assert.equal(touched.ready, true);

    const overflowDir = await mkdtemp(join(tmpdir(), "spirit-file-ref-lru-overflow-"));
    dirs.push(overflowDir);
    await writeFile(join(overflowDir, "overflow.txt"), "overflow\n");
    await collectWorkspaceFileReferenceIndex(overflowDir);

    assert.equal((await getWorkspaceFileReferenceIndexSnapshot(dirs[0]!)).ready, true);
    assert.equal((await getWorkspaceFileReferenceIndexSnapshot(dirs[1]!)).ready, false);
    assert.equal((await getWorkspaceFileReferenceIndexSnapshot(overflowDir)).ready, true);
  } finally {
    await clearWorkspaceFileReferenceIndexCache();
    await Promise.all(
      dirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
    );
  }
});

test("localFileAttachmentFromPath validates media, binary, and oversized text files using bounded reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-file-ref-bounded-"));
  try {
    const mp4Path = join(root, "large.mp4");
    const mp4Bytes = Buffer.alloc(2 * 1024 * 1024, 0x22);
    Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).copy(
      mp4Bytes,
      0,
    );
    await writeFile(mp4Path, mp4Bytes);

    const binPath = join(root, "large.bin");
    const binBytes = Buffer.alloc(2 * 1024 * 1024, 0x41);
    binBytes[100] = 0x00;
    await writeFile(binPath, binBytes);

    const logPath = join(root, "large.log");
    await writeFile(logPath, Buffer.alloc(2 * 1024 * 1024, 0x61));

    readByteCountsByPath.clear();
    const mp4Attachment = await localFileAttachmentFromPath(mp4Path);
    assert.equal(mp4Attachment.kind, "video");
    assert.ok((readByteCountsByPath.get(mp4Path) ?? 0) <= 8 * 1024);

    readByteCountsByPath.clear();
    await assert.rejects(
      () => localFileAttachmentFromPath(binPath),
      /Referencing binary files is not supported yet/u,
    );
    assert.ok((readByteCountsByPath.get(binPath) ?? 0) <= 8 * 1024);

    readByteCountsByPath.clear();
    const textAttachment = await localFileAttachmentFromPath(logPath, {
      maxContentBytes: 16 * 1024,
    });
    assert.equal(textAttachment.kind, "text");
    if (textAttachment.kind !== "text") {
      throw new Error("Expected text attachment");
    }
    assert.equal(textAttachment.totalBytes, 2 * 1024 * 1024);
    assert.equal(textAttachment.truncated, true);
    assert.equal(readByteCountsByPath.get(logPath), 16 * 1024 + 1);

    const cjkPath = join(root, "cjk-boundary.txt");
    // The byte limit splits a three-byte character after its first byte.
    await writeFile(cjkPath, "中".repeat(10_000), "utf8");
    const cjkAttachment = await localFileAttachmentFromPath(cjkPath, {
      maxContentBytes: 10_000,
    });
    assert.equal(cjkAttachment.kind, "text");
    if (cjkAttachment.kind !== "text") {
      throw new Error("Expected text attachment");
    }
    assert.equal(cjkAttachment.truncated, true);
    assert.equal(cjkAttachment.content.includes("\uFFFD"), false);
    assert.ok(cjkAttachment.content.startsWith("中".repeat(3_333)));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
