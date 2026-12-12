import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sessionFilesRoot, webViewDownloadsRoot } from "@spiritagent/config/data-paths";
import { test } from "vitest";

import { isSpiritDataInternalReadPath, sessionApprovalKey } from "./approval-descriptors.js";
import {
  classifyCanonicalSpiritDataWritePath,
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
    classifyCanonicalSpiritDataWritePath(path.join(dataRoot, "plans", "plan.md"), dataRoot),
    "plans",
  );
  assert.equal(
    classifyCanonicalSpiritDataWritePath(path.join(dataRoot, "custom.txt"), dataRoot),
    "spirit-data",
  );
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

test("packages/tools/src production modules contain zero circular static imports", async () => {
  const srcRoot = path.dirname(fileURLToPath(import.meta.url));

  async function collectProductionTsFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "fixtures") {
          continue;
        }
        files.push(...(await collectProductionTsFiles(fullPath)));
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".d.ts")
      ) {
        files.push(fullPath);
      }
    }
    return files;
  }

  const files = (await collectProductionTsFiles(srcRoot)).sort();
  const fileSet = new Set(files);
  const graph = new Map<string, string[]>();
  const specifierRegex = /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s+["'](\.[^"']+)["']/gu;

  for (const filePath of files) {
    const content = await readFile(filePath, "utf8");
    const deps: string[] = [];
    for (const match of content.matchAll(specifierRegex)) {
      const rawSpecifier = match[1];
      if (!rawSpecifier) {
        continue;
      }
      const withoutJsExt = rawSpecifier.replace(/\.js$/u, "");
      const baseResolved = path.resolve(path.dirname(filePath), withoutJsExt);
      const candidates = [
        `${baseResolved}.ts`,
        path.join(baseResolved, "index.ts"),
        path.resolve(path.dirname(filePath), rawSpecifier),
      ];
      const resolved = candidates.find((candidate) => fileSet.has(candidate));
      if (resolved) {
        deps.push(resolved);
      }
    }
    graph.set(filePath, [...new Set(deps)].sort());
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const cycles: string[] = [];

  function dfs(node: string): void {
    visiting.add(node);
    stack.push(node);
    for (const dep of graph.get(node) ?? []) {
      if (visiting.has(dep)) {
        const cycleStart = stack.indexOf(dep);
        const cycle = [...stack.slice(cycleStart), dep]
          .map((item) => path.relative(srcRoot, item))
          .join(" -> ");
        cycles.push(cycle);
      } else if (!visited.has(dep)) {
        dfs(dep);
      }
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  }

  for (const filePath of files) {
    if (!visited.has(filePath)) {
      dfs(filePath);
    }
  }

  assert.deepEqual(
    cycles,
    [],
    `Circular imports detected in packages/tools/src: ${cycles.join("; ")}`,
  );
});
