import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";

import {
  formatGrepCountMatchesOutput,
  formatGrepFilesWithMatchesOutput,
  formatGrepToolOutput,
  runRipgrepCountMatches,
  runRipgrepFilesWithMatches,
  runRipgrepSearch,
} from "./ripgrep-search.js";

const execFileAsync = promisify(execFile);

async function withTempWorkspace(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "spirit-ripgrep-search-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function initGitRepo(root: string): Promise<void> {
  await execFileAsync("git", ["init"], { cwd: root, windowsHide: true });
}

test("runRipgrepSearch parses submatch column ranges", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "foo NEEDLE bar\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "NEEDLE",
      isRegexp: false,
      caseSensitive: true,
    });

    assert.equal(matches.length, 1);
    assert.ok(matches[0]?.submatches.length);
    assert.equal(matches[0]?.submatches[0]?.start, 4);
    assert.equal(matches[0]?.submatches[0]?.end, 10);
  });
});

test("runRipgrepSearch rejects invalid regular expressions", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "value\n", "utf8");

    await assert.rejects(
      () =>
        runRipgrepSearch({
          workspaceRoot: root,
          query: "(",
          isRegexp: true,
        }),
      /Invalid regex/u,
    );
  });
});

test("runRipgrepSearch skips files matched by .gitignore", async () => {
  await withTempWorkspace(async (root) => {
    await initGitRepo(root);
    await writeFile(join(root, ".gitignore"), "ignored.txt\n", "utf8");
    await writeFile(join(root, "ignored.txt"), "needle here\n", "utf8");
    await writeFile(join(root, "tracked.txt"), "needle here\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "tracked.txt");
  });
});

function grepToolMatch(relativePath: string, lineNumber: number, lineText: string) {
  return { relativePath, lineNumber, lineText, submatches: [] };
}

test("runRipgrepSearch returns context lines around matches", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "before\nneedle here\nafter\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      context: 1,
    });

    assert.deepEqual(
      matches.map((entry) => [entry.kind ?? "match", entry.lineNumber, entry.lineText]),
      [
        ["context", 1, "before"],
        ["match", 2, "needle here"],
        ["context", 3, "after"],
      ],
    );
  });
});

function grepContextLine(relativePath: string, lineNumber: number, lineText: string) {
  return { relativePath, lineNumber, lineText, submatches: [], kind: "context" as const };
}

test("formatGrepToolOutput pages by matches and keeps trailing context", () => {
  const entries = [
    grepToolMatch("a.txt", 1, "needle 1"),
    grepContextLine("a.txt", 2, "after 1"),
    grepToolMatch("a.txt", 5, "needle 2"),
    grepContextLine("a.txt", 6, "after 2"),
  ];

  const firstPage = JSON.parse(
    formatGrepToolOutput(entries, { headLimit: 1, blockSeparators: true }),
  );
  assert.deepEqual(firstPage, {
    mode: "content",
    matches: [
      { file: "a.txt", line: 1, text: "needle 1", kind: "match" },
      { file: "a.txt", line: 2, text: "after 1", kind: "context" },
    ],
    totalMatches: 2,
    offset: 0,
    truncated: true,
    nextOffset: 1,
  });

  const secondPage = JSON.parse(
    formatGrepToolOutput(entries, {
      headLimit: 1,
      offset: 1,
      blockSeparators: true,
    }),
  );
  assert.deepEqual(secondPage, {
    mode: "content",
    matches: [
      { file: "a.txt", line: 5, text: "needle 2", kind: "match" },
      { file: "a.txt", line: 6, text: "after 2", kind: "context" },
    ],
    totalMatches: 2,
    offset: 1,
    truncated: false,
  });
});

test("runRipgrepSearch keeps submatch byte offsets aligned for indented CJK lines", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "sample.rs"), "    timeline.beginUserTurn('你好啊');\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "你好",
    });

    assert.equal(matches.length, 1);
    const match = matches[0]!;
    assert.ok(match.lineText.startsWith("    "));
    const submatch = match.submatches[0];
    assert.ok(submatch);
    const bytes = Buffer.from(match.lineText, "utf8");
    assert.equal(bytes.subarray(submatch.start, submatch.end).toString("utf8"), "你好");
  });
});

test("runRipgrepSearch stops at maxMatches and reports truncated", async () => {
  await withTempWorkspace(async (root) => {
    for (let index = 0; index < 20; index += 1) {
      await writeFile(join(root, `file-${index}.txt`), "needle\n", "utf8");
    }

    const { matches, truncated } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      maxMatches: 5,
    });

    assert.equal(matches.length, 5);
    assert.equal(truncated, true);
  });
});

test("runRipgrepSearch searches hidden dot-directories when glob targets them while still excluding .git", async () => {
  await withTempWorkspace(async (root) => {
    await initGitRepo(root);
    await mkdir(join(root, ".spec"), { recursive: true });
    await writeFile(join(root, ".spec", "config.md"), "# Config\n## Schema\n", "utf8");
    await writeFile(join(root, ".git", "hidden-needle.md"), "# Config\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "^#{1,3} ",
      isRegexp: true,
      globPattern: ".spec/config.md",
    });

    assert.deepEqual(
      matches.map((entry) => [entry.relativePath, entry.lineNumber, entry.lineText]),
      [
        [".spec/config.md", 1, "# Config"],
        [".spec/config.md", 2, "## Schema"],
      ],
    );

    const gitCheck = await runRipgrepSearch({
      workspaceRoot: root,
      query: "^# Config",
      isRegexp: true,
      globPattern: ".git/**",
    });
    assert.deepEqual(gitCheck.matches, []);
  });
});

test("runRipgrepSearch rejects unknown file types with a clear error", async () => {
  await withTempWorkspace(async (root) => {
    await assert.rejects(
      () =>
        runRipgrepSearch({
          workspaceRoot: root,
          query: "needle",
          fileType: "not-a-real-type",
        }),
      /Invalid file type: not-a-real-type/u,
    );
  });
});

test("runRipgrepFilesWithMatches and runRipgrepCountMatches support exclusions, caps, special paths, and multi-match counts", async () => {
  await withTempWorkspace(async (root) => {
    await mkdir(join(root, "sub"), { recursive: true });
    await writeFile(join(root, "alpha.txt"), "needle one needle\nneedle two\n", "utf8");
    await writeFile(join(root, "sub", "colon:file.txt"), "needle\n", "utf8");
    await writeFile(join(root, "secret.txt"), "needle secret\n", "utf8");
    await writeFile(join(root, "中文文件.txt"), "needle 你好\n", "utf8");

    const excludeSecret = (relativePath: string) => relativePath === "secret.txt";

    const filesRes = await runRipgrepFilesWithMatches({
      workspaceRoot: root,
      query: "needle",
      isRegexp: true,
      isPathExcluded: excludeSecret,
    });
    assert.equal(filesRes.truncated, false);
    assert.deepEqual([...filesRes.files].sort(), [
      "alpha.txt",
      "sub/colon:file.txt",
      "中文文件.txt",
    ]);

    const countsRes = await runRipgrepCountMatches({
      workspaceRoot: root,
      query: "needle",
      isRegexp: true,
      isPathExcluded: excludeSecret,
    });
    assert.equal(countsRes.truncated, false);
    assert.deepEqual(
      [...countsRes.counts].sort((a, b) => a.file.localeCompare(b.file)),
      [
        { file: "alpha.txt", count: 2 },
        { file: "sub/colon:file.txt", count: 1 },
        { file: "中文文件.txt", count: 1 },
      ],
    );

    // Truncation caps stop early and report truncated: true while still honoring exclusions.
    const cappedFiles = await runRipgrepFilesWithMatches({
      workspaceRoot: root,
      query: "needle",
      maxMatches: 2,
      isPathExcluded: excludeSecret,
    });
    assert.equal(cappedFiles.files.length, 2);
    assert.equal(cappedFiles.truncated, true);
    assert.equal(cappedFiles.files.includes("secret.txt"), false);

    const cappedCounts = await runRipgrepCountMatches({
      workspaceRoot: root,
      query: "needle",
      maxMatches: 2,
      isPathExcluded: excludeSecret,
    });
    assert.equal(cappedCounts.counts.length, 2);
    assert.equal(cappedCounts.truncated, true);
    assert.equal(
      cappedCounts.counts.some((entry) => entry.file === "secret.txt"),
      false,
    );

    // Pagination & internalLimitHit formatting parity
    const pagedFiles = JSON.parse(
      formatGrepFilesWithMatchesOutput(["a.ts", "b.ts", "c.ts"], {
        offset: 1,
        headLimit: 1,
        truncated: true,
      }),
    );
    assert.deepEqual(pagedFiles, {
      mode: "files_with_matches",
      files: ["b.ts"],
      totalFiles: 3,
      offset: 1,
      truncated: true,
      nextOffset: 2,
      internalLimitHit: true,
    });

    const pagedCounts = JSON.parse(
      formatGrepCountMatchesOutput(
        [
          { file: "a.ts", count: 5 },
          { file: "b.ts", count: 2 },
        ],
        { offset: 1, headLimit: 5, truncated: false },
      ),
    );
    assert.deepEqual(pagedCounts, {
      mode: "count_matches",
      counts: [{ file: "b.ts", count: 2 }],
      totalFiles: 2,
      offset: 1,
      truncated: false,
    });

    // Invalid regex & fileType errors match content mode.
    await assert.rejects(
      () => runRipgrepFilesWithMatches({ workspaceRoot: root, query: "(", isRegexp: true }),
      /Invalid regex/u,
    );
    await assert.rejects(
      () =>
        runRipgrepCountMatches({
          workspaceRoot: root,
          query: "needle",
          fileType: "not-a-real-type",
        }),
      /Invalid file type: not-a-real-type/u,
    );
  });
});

test("runRipgrepSearch keeps a long UTF-8 record intact between neighboring matches", async () => {
  await withTempWorkspace(async (root) => {
    const prefix = "界🚀".repeat(64 * 1024);
    const longLine = `${prefix}needle`;
    await writeFile(join(root, "wide.txt"), `needle one\n${longLine}\r\nneedle three\n`);

    const { matches, truncated } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
    });

    assert.equal(truncated, false);
    assert.deepEqual(
      matches.map((entry) => entry.lineNumber),
      [1, 2, 3],
    );
    assert.equal(matches[1]?.lineText, longLine);
    const start = Buffer.byteLength(prefix);
    assert.deepEqual(matches[1]?.submatches, [{ start, end: start + 6 }]);
    assert.equal(matches[2]?.lineText, "needle three");
  });
});

test("runRipgrepSearch decodes multi-byte UTF-8 lines across large multi-chunk stdout streams", async () => {
  await withTempWorkspace(async (root) => {
    // Emit > 128 KiB of CJK match lines so stdout splits across multiple 64 KiB chunks.
    const payload = `${Array.from({ length: 1200 }, (_, i) => `row-${i}: needle 你好世界🚀`).join("\n")}\n`;
    await writeFile(join(root, "large-utf8.txt"), payload, "utf8");

    const { matches, truncated } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      maxMatches: 5000,
    });

    assert.equal(truncated, false);
    assert.equal(matches.length, 1200);
    assert.equal(
      matches.some((entry) => entry.lineText.includes("\uFFFD")),
      false,
    );
    assert.equal(matches[1199]?.lineText, "row-1199: needle 你好世界🚀");
  });
});

test("ripgrep search and count_matches ignore user RIPGREP_CONFIG_PATH overrides", async () => {
  await withTempWorkspace(async (root) => {
    const rgConfigPath = join(root, "user-rg-config");
    await writeFile(rgConfigPath, "--no-filename\n--no-ignore\n", "utf8");
    await writeFile(join(root, ".gitignore"), "ignored.txt\n", "utf8");
    await writeFile(join(root, "ignored.txt"), "needle\n", "utf8");
    await writeFile(join(root, "tracked.txt"), "needle needle\n", "utf8");
    await initGitRepo(root);

    const prevConfig = process.env.RIPGREP_CONFIG_PATH;
    process.env.RIPGREP_CONFIG_PATH = rgConfigPath;
    try {
      const counts = await runRipgrepCountMatches({
        workspaceRoot: root,
        query: "needle",
        isRegexp: true,
      });
      assert.deepEqual(counts.counts, [{ file: "tracked.txt", count: 1 }]);

      const files = await runRipgrepFilesWithMatches({
        workspaceRoot: root,
        query: "needle",
        isRegexp: true,
      });
      assert.deepEqual(files.files, ["tracked.txt"]);
    } finally {
      if (prevConfig === undefined) {
        delete process.env.RIPGREP_CONFIG_PATH;
      } else {
        process.env.RIPGREP_CONFIG_PATH = prevConfig;
      }
    }
  });
});
