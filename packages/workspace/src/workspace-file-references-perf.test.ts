import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

const readByteCountsByPath = new Map<string, number>();
const observedSuggestionFileArrays: Array<readonly string[]> = [];

vi.mock("./workspace-file-reference-query.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspace-file-reference-query.js")>();
  return {
    ...actual,
    computeWorkspaceFileReferenceSuggestions(
      query: string,
      files: readonly string[],
      options?: { includeDirectories?: boolean },
    ) {
      observedSuggestionFileArrays.push(files);
      return actual.computeWorkspaceFileReferenceSuggestions(query, files, options);
    },
  };
});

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
  classifyLocalFileComposerRoute,
  clearWorkspaceFileReferenceIndexCache,
  collectWorkspaceFileReferenceIndex,
  getWorkspaceFileReferenceIndexSnapshot,
  listCachedWorkspaceFileReferenceSuggestions,
  listWorkspaceFileReferenceSuggestions,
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

test("suggestion queries pass the identical frozen cached files array across keystrokes for WeakMap hits", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-file-ref-weakmap-hit-"));
  try {
    await writeFile(join(root, "alpha.ts"), "export const a = 1;\n");
    await writeFile(join(root, "beta.ts"), "export const b = 2;\n");

    await clearWorkspaceFileReferenceIndexCache(root);
    observedSuggestionFileArrays.length = 0;

    const index = await collectWorkspaceFileReferenceIndex(root);
    const first = await listCachedWorkspaceFileReferenceSuggestions(root, "@a", 2);
    const second = await listCachedWorkspaceFileReferenceSuggestions(root, "@al", 3);
    const third = await listWorkspaceFileReferenceSuggestions(root, "@b", 2);

    assert.deepEqual(first?.suggestions, ["alpha.ts", "beta.ts"]);
    assert.deepEqual(second?.suggestions, ["alpha.ts"]);
    assert.deepEqual(third?.suggestions, ["beta.ts"]);
    assert.equal(observedSuggestionFileArrays.length, 3);
    assert.equal(observedSuggestionFileArrays[0], index);
    assert.equal(observedSuggestionFileArrays[1], index);
    assert.equal(observedSuggestionFileArrays[2], index);
    assert.equal(Object.isFrozen(observedSuggestionFileArrays[0]), true);
  } finally {
    await clearWorkspaceFileReferenceIndexCache(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
    assert.equal(await classifyLocalFileComposerRoute(logPath), "reference");
    assert.equal(await classifyLocalFileComposerRoute(binPath), "reference");
    assert.equal(readByteCountsByPath.size, 0);
    assert.equal(await classifyLocalFileComposerRoute(mp4Path), "media");
    assert.ok((readByteCountsByPath.get(mp4Path) ?? 0) > 0);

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
