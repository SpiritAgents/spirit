import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sessionFilesRoot, webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import type { HostRecordedFileChange } from "@spiritagent/workspace/file-rewind";
import { test } from "vitest";

import { isSpiritDataInternalReadPath, sessionApprovalKey } from "./approval-descriptors.js";
import {
  classifyCanonicalSpiritDataWritePath,
  executeCreateFile,
  executeEditFile,
  executeReadFile,
  replaceSingleMatchAllowingNewlineDifferences,
} from "./fs-tools.js";
import { detectGeneratedImageType, detectGeneratedVideoType } from "./media-tools.js";
import {
  parseApplyPatchOperation,
  parseAskQuestionsRequest,
  parseFunctionCallRequest,
  parseTodoWriteItems,
  tokenizeCommand,
} from "./parse-requests.js";
import { normalizeWorkspaceGlobPattern } from "./search-tools.js";
import {
  inferSupportedImageExtensionFromWebResponse,
  prunePersistedWebFetchedImages,
  WEB_FETCH_IMAGE_CACHE_MAX_FILES,
  WEB_FETCH_IMAGE_RETENTION_MS,
} from "./web-fetch-tool.js";

const ONE_PIXEL_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zp1cAAAAASUVORK5CYII=",
  "base64",
);
const MINIMAL_WEBM_BYTES = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00, 0x00]);
const MINIMAL_MP4_BYTES = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
]);

test("parse-requests tokenizes quoted paths and validates ask_questions, todo_write, and apply_patch", () => {
  assert.deepEqual(tokenizeCommand('read "path with spaces/file.ts" 10 20'), [
    "read",
    "path with spaces/file.ts",
    "10",
    "20",
  ]);

  assert.throws(() => parseAskQuestionsRequest({ questions: [] }), /at least one question/u);
  assert.throws(
    () =>
      parseAskQuestionsRequest({
        questions: [
          { id: "q1", title: "First" },
          { id: "q1", title: "Duplicate" },
        ],
      }),
    /question id must be unique: q1/u,
  );
  assert.throws(
    () =>
      parseAskQuestionsRequest({
        questions: [
          {
            id: "q1",
            title: "Pick one",
            options: [
              { id: "a", label: "A" },
              { id: "a", label: "A2" },
            ],
          },
        ],
      }),
    /option id must be unique: q1\/a/u,
  );

  assert.deepEqual(
    parseAskQuestionsRequest({
      title: "Clarify",
      questions: [
        {
          id: "q1",
          title: "Choose targets",
          allowMultiple: true,
          options: [{ id: "opt1", label: "Option 1", summary: "Summary text" }],
        },
      ],
    }),
    {
      name: "ask_questions",
      title: "Clarify",
      questions: [
        {
          id: "q1",
          title: "Choose targets",
          allowMultiple: true,
          options: [{ id: "opt1", label: "Option 1", summary: "Summary text" }],
        },
      ],
    },
  );

  assert.throws(() => parseTodoWriteItems({ todos: "not-array" }), /todos must be an array/u);
  assert.throws(
    () => parseTodoWriteItems({ todos: [{ title: "Item", status: "unknown" }] }),
    /status is invalid/u,
  );
  assert.deepEqual(
    parseTodoWriteItems({
      todos: [{ id: " t1 ", title: " Ship fix ", status: "in_progress" }],
    }),
    [{ id: "t1", title: "Ship fix", status: "in_progress" }],
  );

  assert.throws(() => parseApplyPatchOperation({ operation: [] }), /requires an operation object/u);
  assert.throws(
    () => parseApplyPatchOperation({ operation: { type: "rename", path: "a.ts" } }),
    /operation\.type is invalid/u,
  );
  assert.deepEqual(
    parseApplyPatchOperation({
      operation: { type: "update_file", path: "src/a.ts", diff: "+line" },
    }),
    { type: "update_file", path: "src/a.ts", diff: "+line" },
  );

  let resolverCalls = 0;
  const resolveAvailableTools = () => {
    resolverCalls += 1;
    return [
      {
        name: "read_file",
        description: "Read file",
        inputSchema: { type: "object" as const, properties: {} },
      },
    ];
  };
  assert.deepEqual(
    parseFunctionCallRequest(
      "read_file",
      JSON.stringify({ path: "README.md" }),
      resolveAvailableTools,
    ),
    { name: "read_file", path: "README.md" },
  );
  assert.equal(resolverCalls, 0);
  assert.throws(
    () => parseFunctionCallRequest("read_file", "{invalid json", resolveAvailableTools),
    SyntaxError,
  );
  assert.equal(resolverCalls, 0);
  assert.throws(
    () => parseFunctionCallRequest("unknown_tool", "{}", resolveAvailableTools),
    /unknown_tool/u,
  );
  assert.equal(resolverCalls, 1);
});

test("fs-tools preserves CRLF/CR line endings across multibyte UTF-8 offsets and classifies data paths", () => {
  const crlfSource = "第一行\r\nsecond line\r\n第三行\r\n";
  const crlfResult = replaceSingleMatchAllowingNewlineDifferences(
    crlfSource,
    "第一行\nsecond line",
    "第一行\nupdated line",
  );
  assert.deepEqual(crlfResult, {
    updated: "第一行\r\nupdated line\r\n第三行\r\n",
  });

  const duplicateResult = replaceSingleMatchAllowingNewlineDifferences(
    "dup\r\ndup\r\n",
    "dup",
    "changed",
  );
  assert.equal(duplicateResult, undefined);

  // Overlapping matches must also be rejected as ambiguous.
  assert.equal(replaceSingleMatchAllowingNewlineDifferences("a\r\na\r\na", "a\na", "x"), undefined);

  // 4-byte UTF-8 emojis (UTF-16 surrogate pairs), CJK, bare CR, and \r\r\n boundaries map cleanly.
  const mixedEmojiSource = "头😀\r\r\n中🚀line\r\n尾🎉\r\n";
  const mixedEmojiResult = replaceSingleMatchAllowingNewlineDifferences(
    mixedEmojiSource,
    "\n中🚀line\n",
    "\n新✨line\n",
  );
  assert.deepEqual(mixedEmojiResult, {
    updated: "头😀\r\r\n新✨line\r\n尾🎉\r\n",
  });

  // Bare CR files preserve CR line endings in replacements.
  const crOnlyResult = replaceSingleMatchAllowingNewlineDifferences(
    "alpha\rbeta 😀\rgamma\r",
    "beta 😀\ngamma",
    "BETA 🎯\nGAMMA",
  );
  assert.deepEqual(crOnlyResult, {
    updated: "alpha\rBETA 🎯\rGAMMA\r",
  });

  const dataRoot = path.resolve(tmpdir(), "spirit-data-root");
  assert.equal(
    classifyCanonicalSpiritDataWritePath(path.resolve(tmpdir(), "workspace", "file.ts"), dataRoot),
    "outside",
  );
  assert.equal(
    classifyCanonicalSpiritDataWritePath(path.join(dataRoot, "sessions.db-wal"), dataRoot),
    "session-storage",
  );
  assert.equal(
    classifyCanonicalSpiritDataWritePath(path.join(dataRoot, "blobs", "abc"), dataRoot),
    "session-storage",
  );
  assert.equal(
    classifyCanonicalSpiritDataWritePath(path.join(dataRoot, "config.json.lock"), dataRoot),
    "host-managed-immutable",
  );
  assert.equal(
    classifyCanonicalSpiritDataWritePath(
      path.join(dataRoot, "workspace-capability-trust.json"),
      dataRoot,
    ),
    "host-managed-immutable",
  );
  assert.equal(
    classifyCanonicalSpiritDataWritePath(path.join(dataRoot, "custom.txt"), dataRoot),
    "spirit-data",
  );
});

test("executeReadFile streams sliced reads across UTF-8/CRLF chunk boundaries and rejects NUL bytes in streamed chunks", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-read-stream-"));
  const spiritDataDir = path.join(dir, ".spirit-data");
  await mkdir(spiritDataDir, { recursive: true });
  const ctx = { workspaceRoot: dir, spiritDataDir, getModelCompatibilityProfile: undefined };

  try {
    // 1. NUL inside the 8KB sniff window is rejected as binary.
    const binaryPrefixPath = path.join(dir, "binary-prefix.dat");
    const binaryPrefix = Buffer.alloc(16 * 1024, 0x61);
    binaryPrefix[4096] = 0x00;
    await writeFile(binaryPrefixPath, binaryPrefix);
    await assert.rejects(
      () => executeReadFile(ctx, binaryPrefixPath, 1, 5),
      /Reading binary files as text is not supported/u,
    );

    // 2. Large (>16 KiB) ASCII file with a trailing NUL byte past the 8 KiB sniff window is rejected as binary.
    const lateNulPath = path.join(dir, "late-nul.dat");
    const asciiHeader = Buffer.alloc(20 * 1024, 0x61);
    const tailWithNul = Buffer.concat([asciiHeader, Buffer.from([0x0a, 0x00])]);
    await writeFile(lateNulPath, tailWithNul);
    await assert.rejects(
      () => executeReadFile(ctx, lateNulPath, 1, 10),
      /Reading binary files as text is not supported/u,
    );

    // 3. CRLF and 4-byte UTF-8 emojis straddling the 8KB sniff boundary and 256KB stream chunk boundary.
    const boundaryPath = path.join(dir, "boundary-utf8-crlf.txt");
    // Line 1: 8191 'a' bytes + '\r\n' -> '\r' at offset 8191, '\n' at offset 8192 (exact 8KB sniff split).
    const line1 = "a".repeat(8191);
    // Line 2: 262141 'b' bytes + '🚀' (4 UTF-8 bytes) + '\r\n' -> emoji & CRLF cross the 8KB + 256KB chunk boundary.
    const line2 = `${"b".repeat(262_141)}🚀`;
    const line3 = "中文第三行🎉";
    await writeFile(boundaryPath, `${line1}\r\n${line2}\r\n${line3}\r\n`, "utf8");

    const fullBoundary = JSON.parse(
      (await executeReadFile(ctx, boundaryPath, 1, 4)).summaryText,
    ) as {
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
      content: string;
    };
    assert.equal(fullBoundary.startLine, 1);
    assert.equal(fullBoundary.endLine, 4);
    assert.equal(fullBoundary.totalLines, 4);
    assert.equal(fullBoundary.truncated, false);
    assert.equal(fullBoundary.content, `${line1}\n${line2}\n${line3}\n`);

    // 4. Offset past EOF clamps to the final line cleanly.
    const clamped = JSON.parse((await executeReadFile(ctx, boundaryPath, 999, 5)).summaryText) as {
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
      content: string;
    };
    assert.equal(clamped.startLine, 4);
    assert.equal(clamped.endLine, 4);
    assert.equal(clamped.totalLines, 4);
    assert.equal(clamped.truncated, false);
    assert.equal(clamped.content, "");

    const noTrailingNewlinePath = path.join(dir, "no-trailing-nl.txt");
    await writeFile(noTrailingNewlinePath, "first\nfinal-line-😀", "utf8");
    const clampedTail = JSON.parse(
      (await executeReadFile(ctx, noTrailingNewlinePath, 50, 5)).summaryText,
    ) as { startLine: number; endLine: number; totalLines: number; content: string };
    assert.equal(clampedTail.startLine, 2);
    assert.equal(clampedTail.endLine, 2);
    assert.equal(clampedTail.totalLines, 2);
    assert.equal(clampedTail.content, "final-line-😀");

    // 5. Non-positive or non-integer offset/limit values are rejected cleanly.
    await assert.rejects(
      () => executeReadFile(ctx, noTrailingNewlinePath, -1, 2),
      /offset is 1-based/u,
    );
    await assert.rejects(
      () => executeReadFile(ctx, noTrailingNewlinePath, Number.NaN, 2),
      /offset is 1-based/u,
    );
    await assert.rejects(
      () => executeReadFile(ctx, noTrailingNewlinePath, 1, Number.NaN),
      /limit must be >= 1/u,
    );

    // 6. create_file rejects dangling symlinks instead of writing through and corrupting rewind snapshots.
    if (process.platform !== "win32") {
      const danglingLink = path.join(dir, "dangling.txt");
      await symlink(path.join(dir, "does-not-exist.txt"), danglingLink);
      await assert.rejects(
        () =>
          executeCreateFile(
            {
              workspaceRoot: dir,
              spiritDataDir,
              fileChangeObserver: undefined,
              requestMetadataFor: () => undefined,
            },
            { name: "create_file", path: danglingLink, content: "nope" },
          ),
        /File already exists/u,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeEditFile builds accurate in-memory rewind snapshots and counts Unicode code points", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "spirit-edit-rewind-"));
  const spiritDataDir = path.join(dir, ".spirit-data");
  await mkdir(spiritDataDir, { recursive: true });

  try {
    const filePath = path.join(dir, "emoji.txt");
    const beforeText = "hello 😀\nworld\n";
    const afterText = "hello 🚀✨\nworld\n";
    await writeFile(filePath, beforeText, "utf8");

    const recorded: HostRecordedFileChange[] = [];
    const summary = JSON.parse(
      await executeEditFile(
        {
          workspaceRoot: dir,
          spiritDataDir,
          fileChangeObserver: {
            recordFileChange: (change) => {
              recorded.push(change);
            },
          },
          requestMetadataFor: () => undefined,
        },
        {
          name: "edit_file",
          path: filePath,
          old_text: "😀",
          new_text: "🚀✨",
        },
      ),
    ) as { oldChars: number; newChars: number };

    assert.equal(summary.oldChars, 1);
    assert.equal(summary.newChars, 2);
    assert.equal(recorded.length, 1);
    const change = recorded[0]!;
    assert.equal(change.before.exists, true);
    assert.equal(change.before.file, true);
    assert.equal(change.before.content, beforeText);
    assert.equal(change.before.size, Buffer.byteLength(beforeText, "utf8"));
    assert.equal(
      change.before.sha256,
      createHash("sha256").update(beforeText, "utf8").digest("hex"),
    );
    assert.equal(typeof change.before.mtimeMs, "number");

    assert.equal(change.after.exists, true);
    assert.equal(change.after.file, true);
    assert.equal(change.after.content, afterText);
    assert.equal(change.after.size, Buffer.byteLength(afterText, "utf8"));
    assert.equal(change.after.sha256, createHash("sha256").update(afterText, "utf8").digest("hex"));
    assert.equal(typeof change.after.mtimeMs, "number");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("media-tools detects generated image and video types from magic bytes with media-type fallback", () => {
  assert.deepEqual(detectGeneratedImageType("image/jpeg", ONE_PIXEL_PNG_BYTES), {
    extension: ".png",
    mimeType: "image/png",
  });
  assert.deepEqual(detectGeneratedImageType("image/webp; charset=binary", new Uint8Array([1, 2])), {
    extension: ".webp",
    mimeType: "image/webp",
  });
  assert.deepEqual(detectGeneratedImageType("application/octet-stream", new Uint8Array([1, 2])), {
    extension: ".png",
    mimeType: "image/png",
  });

  assert.deepEqual(detectGeneratedVideoType("video/mp4", MINIMAL_WEBM_BYTES), {
    extension: ".webm",
    mimeType: "video/webm",
  });
  assert.deepEqual(detectGeneratedVideoType("application/octet-stream", MINIMAL_MP4_BYTES), {
    extension: ".mp4",
    mimeType: "video/mp4",
  });
  assert.deepEqual(detectGeneratedVideoType("video/quicktime", new Uint8Array([1, 2, 3, 4])), {
    extension: ".mov",
    mimeType: "video/quicktime",
  });
});

test("web-fetch-tool infers image extensions and prunes expired and excess cached images", async () => {
  assert.equal(
    inferSupportedImageExtensionFromWebResponse(
      "https://example.test/asset",
      "image/jpeg; charset=binary",
    ),
    ".jpg",
  );
  assert.equal(
    inferSupportedImageExtensionFromWebResponse(
      "https://example.test/images/photo.webp?v=2",
      "application/octet-stream",
    ),
    ".webp",
  );
  assert.equal(
    inferSupportedImageExtensionFromWebResponse("https://example.test/page.html", "text/html"),
    undefined,
  );

  const cacheDir = await mkdtemp(path.join(tmpdir(), "spirit-web-fetch-cache-"));
  try {
    const expiredFile = path.join(cacheDir, "expired.png");
    await writeFile(expiredFile, ONE_PIXEL_PNG_BYTES);
    const expiredTime = new Date(Date.now() - WEB_FETCH_IMAGE_RETENTION_MS - 60_000);
    await utimes(expiredFile, expiredTime, expiredTime);

    const baseTime = Date.now() - 10_000;
    const totalFresh = WEB_FETCH_IMAGE_CACHE_MAX_FILES + 3;
    for (let index = 0; index < totalFresh; index += 1) {
      const filePath = path.join(cacheDir, `fresh-${String(index).padStart(3, "0")}.png`);
      await writeFile(filePath, ONE_PIXEL_PNG_BYTES);
      const stamp = new Date(baseTime + index * 10);
      await utimes(filePath, stamp, stamp);
    }

    await prunePersistedWebFetchedImages(cacheDir);
    const remaining = (await readdir(cacheDir)).sort();
    assert.equal(remaining.length, WEB_FETCH_IMAGE_CACHE_MAX_FILES);
    assert.equal(remaining.includes("expired.png"), false);
    assert.equal(remaining.includes("fresh-000.png"), false);
    assert.equal(remaining.includes("fresh-002.png"), false);
    assert.equal(remaining.includes(`fresh-${String(totalFresh - 1).padStart(3, "0")}.png`), true);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("search-tools normalizes workspace glob patterns and rejects escapes", () => {
  assert.equal(normalizeWorkspaceGlobPattern("./src\\**\\*.ts"), "src/**/*.ts");
  assert.throws(() => normalizeWorkspaceGlobPattern("   "), /must not be empty/u);
  assert.throws(() => normalizeWorkspaceGlobPattern("./"), /must not be empty/u);
  assert.throws(() => normalizeWorkspaceGlobPattern("/etc/passwd"), /workspace-relative/u);
  assert.throws(() => normalizeWorkspaceGlobPattern("C:\\secret\\*.txt"), /workspace-relative/u);
  assert.throws(() => normalizeWorkspaceGlobPattern("src/../../outside/*.ts"), /must not escape/u);
});

test("approval-descriptors builds domain-prefixed session keys and checks internal data read roots", () => {
  assert.equal(sessionApprovalKey({ kind: "shell", command: "ls -la" }), "shell:ls -la");
  assert.equal(
    sessionApprovalKey({ kind: "read_file", path: "/tmp/file.txt" }),
    "read_file:/tmp/file.txt",
  );
  assert.notEqual(
    sessionApprovalKey({ kind: "shell", command: "/tmp/file.txt" }),
    sessionApprovalKey({ kind: "read_file", path: "/tmp/file.txt" }),
  );

  const spiritDataDir = path.resolve(tmpdir(), "spirit-data-read-check");
  assert.equal(
    isSpiritDataInternalReadPath(
      path.join(sessionFilesRoot(spiritDataDir), "s1", "output.txt"),
      spiritDataDir,
    ),
    true,
  );
  assert.equal(
    isSpiritDataInternalReadPath(
      path.join(webViewDownloadsRoot(spiritDataDir), "report.pdf"),
      spiritDataDir,
    ),
    true,
  );
  assert.equal(
    isSpiritDataInternalReadPath(path.join(spiritDataDir, "config.json"), spiritDataDir),
    false,
  );
});
