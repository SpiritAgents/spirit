import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";

import {
  buildRipgrepArgs,
  formatGrepToolOutput,
  normalizeSearchLine,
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

test("buildRipgrepArgs maps text query to fixed-string case-insensitive search", () => {
  const args = buildRipgrepArgs({
    workspaceRoot: "/workspace",
    query: "needle",
    isRegexp: false,
  });

  assert.deepEqual(args, [
    "--json",
    "--no-heading",
    "--color=never",
    "--line-number",
    "--max-filesize",
    "1M",
    "--hidden",
    "-g",
    "!**/.git/**",
    "-F",
    "-i",
    "needle",
    ".",
  ]);
});

test("buildRipgrepArgs maps case-sensitive whole-word text search", () => {
  const args = buildRipgrepArgs({
    workspaceRoot: "/workspace",
    query: "Needle",
    isRegexp: false,
    caseSensitive: true,
    wholeWord: true,
  });

  assert.deepEqual(args, [
    "--json",
    "--no-heading",
    "--color=never",
    "--line-number",
    "--max-filesize",
    "1M",
    "--hidden",
    "-g",
    "!**/.git/**",
    "-w",
    "-F",
    "Needle",
    ".",
  ]);
});

test("buildRipgrepArgs includes --hidden even when glob is set", () => {
  const args = buildRipgrepArgs({
    workspaceRoot: "C:\\repo",
    query: "runtime\\s+parity",
    isRegexp: true,
    globPattern: "src/**/*.ts",
  });

  assert.deepEqual(args, [
    "--json",
    "--no-heading",
    "--color=never",
    "--line-number",
    "--max-filesize",
    "1M",
    "--hidden",
    "-g",
    "src/**/*.ts",
    "-g",
    "!**/.git/**",
    "-i",
    "--regexp",
    "runtime\\s+parity",
    ".",
  ]);
});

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

test("runRipgrepSearch finds case-insensitive text matches", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "NEEDLE here\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      isRegexp: false,
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "alpha.txt");
    assert.equal(matches[0]?.lineNumber, 1);
    assert.equal(matches[0]?.lineText, "NEEDLE here");
  });
});

test("runRipgrepSearch supports case-insensitive regular expressions", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "Runtime    parity\n", "utf8");
    await writeFile(join(root, "beta.txt"), "no match here\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "runtime\\s+parity",
      isRegexp: true,
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "alpha.txt");
    assert.match(matches[0]?.lineText ?? "", /Runtime\s+parity/u);
  });
});

test("runRipgrepSearch limits search to glob pattern", async () => {
  await withTempWorkspace(async (root) => {
    await mkdir(join(root, "src"), { recursive: true });
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "src", "app.ts"), "needle here\n", "utf8");
    await writeFile(join(root, "docs", "readme.md"), "needle here\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      globPattern: "src/**/*.ts",
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "src/app.ts");
  });
});

test("runRipgrepSearch returns no matches for missing query hits", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "nothing here\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
    });

    assert.deepEqual(matches, []);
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

test("runRipgrepSearch searches hidden directories in full-workspace mode", async () => {
  await withTempWorkspace(async (root) => {
    await mkdir(join(root, ".cursor"), { recursive: true });
    await writeFile(join(root, ".cursor", "rules.md"), "needle in hidden dir\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, ".cursor/rules.md");
  });
});

test("runRipgrepSearch excludes .git directory at any path", async () => {
  await withTempWorkspace(async (root) => {
    await initGitRepo(root);
    await writeFile(join(root, "tracked.txt"), "needle in tracked file\n", "utf8");
    await writeFile(join(root, ".git", "spirit-test-needle"), "needle in git dir\n", "utf8");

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

test("formatGrepToolOutput renders structured JSON content entries", () => {
  const output = JSON.parse(formatGrepToolOutput([grepToolMatch("src/app.ts", 1, "needle here")]));

  assert.deepEqual(output, {
    mode: "content",
    matches: [{ file: "src/app.ts", line: 1, text: "needle here", kind: "match" }],
    totalMatches: 1,
    offset: 0,
    truncated: false,
  });
});

test("formatGrepToolOutput omits line numbers when disabled", () => {
  const output = JSON.parse(
    formatGrepToolOutput([grepToolMatch("src/app.ts", 1, "needle here")], {
      lineNumbers: false,
    }),
  );

  assert.deepEqual(output, {
    mode: "content",
    matches: [{ file: "src/app.ts", text: "needle here", kind: "match" }],
    totalMatches: 1,
    offset: 0,
    truncated: false,
  });
});

test("formatGrepToolOutput lists unique paths in files_with_matches mode", () => {
  const output = JSON.parse(
    formatGrepToolOutput(
      [
        grepToolMatch("src/app.ts", 1, "needle"),
        grepToolMatch("src/app.ts", 5, "needle again"),
        grepToolMatch("docs/readme.md", 2, "needle"),
      ],
      { mode: "files_with_matches" },
    ),
  );

  assert.deepEqual(output, {
    mode: "files_with_matches",
    files: ["src/app.ts", "docs/readme.md"],
    totalFiles: 2,
    offset: 0,
    truncated: false,
  });
});

test("formatGrepToolOutput counts matches per file in count_matches mode", () => {
  const output = JSON.parse(
    formatGrepToolOutput(
      [
        grepToolMatch("src/app.ts", 1, "needle"),
        grepToolMatch("src/app.ts", 5, "needle again"),
        grepToolMatch("docs/readme.md", 2, "needle"),
      ],
      { mode: "count_matches" },
    ),
  );

  assert.deepEqual(output, {
    mode: "count_matches",
    counts: [
      { file: "src/app.ts", count: 2 },
      { file: "docs/readme.md", count: 1 },
    ],
    totalFiles: 2,
    offset: 0,
    truncated: false,
  });
});

test("formatGrepToolOutput pages entries with headLimit and offset", () => {
  const matches = [
    grepToolMatch("a.txt", 1, "needle 1"),
    grepToolMatch("a.txt", 2, "needle 2"),
    grepToolMatch("a.txt", 3, "needle 3"),
  ];

  const firstPage = JSON.parse(formatGrepToolOutput(matches, { headLimit: 2 }));
  assert.deepEqual(firstPage, {
    mode: "content",
    matches: [
      { file: "a.txt", line: 1, text: "needle 1", kind: "match" },
      { file: "a.txt", line: 2, text: "needle 2", kind: "match" },
    ],
    totalMatches: 3,
    offset: 0,
    truncated: true,
    nextOffset: 2,
  });

  const secondPage = JSON.parse(formatGrepToolOutput(matches, { headLimit: 2, offset: 2 }));
  assert.deepEqual(secondPage, {
    mode: "content",
    matches: [{ file: "a.txt", line: 3, text: "needle 3", kind: "match" }],
    totalMatches: 3,
    offset: 2,
    truncated: false,
  });
});

test("formatGrepToolOutput notes when the internal match cap was hit", () => {
  const output = JSON.parse(
    formatGrepToolOutput([grepToolMatch("a.txt", 1, "needle")], {
      truncated: true,
    }),
  );

  assert.equal(output.truncated, true);
  assert.equal(output.internalLimitHit, true);
});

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

test("formatGrepToolOutput renders context lines with kind annotations", () => {
  const output = JSON.parse(
    formatGrepToolOutput(
      [
        grepContextLine("a.txt", 1, "before"),
        grepToolMatch("a.txt", 2, "needle one"),
        grepContextLine("a.txt", 3, "after"),
        grepToolMatch("a.txt", 9, "needle two"),
        grepContextLine("a.txt", 10, "trailing"),
      ],
      { blockSeparators: true },
    ),
  );

  assert.deepEqual(output.matches, [
    { file: "a.txt", line: 1, text: "before", kind: "context" },
    { file: "a.txt", line: 2, text: "needle one", kind: "match" },
    { file: "a.txt", line: 3, text: "after", kind: "context" },
    { file: "a.txt", line: 9, text: "needle two", kind: "match" },
    { file: "a.txt", line: 10, text: "trailing", kind: "context" },
  ]);
});

test("formatGrepToolOutput ignores context lines in files and count modes", () => {
  const entries = [
    grepContextLine("a.txt", 1, "before"),
    grepToolMatch("a.txt", 2, "needle"),
    grepContextLine("a.txt", 3, "after"),
  ];

  assert.deepEqual(JSON.parse(formatGrepToolOutput(entries, { mode: "files_with_matches" })), {
    mode: "files_with_matches",
    files: ["a.txt"],
    totalFiles: 1,
    offset: 0,
    truncated: false,
  });
  assert.deepEqual(JSON.parse(formatGrepToolOutput(entries, { mode: "count_matches" })), {
    mode: "count_matches",
    counts: [{ file: "a.txt", count: 1 }],
    totalFiles: 1,
    offset: 0,
    truncated: false,
  });
});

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

test("normalizeSearchLine strips trailing newline but keeps leading indent", () => {
  assert.equal(normalizeSearchLine("  needle here\n"), "  needle here");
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

test("runRipgrepSearch supports single-character text queries", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "alphabet\n", "utf8");
    await writeFile(join(root, "noise.bin"), Buffer.from([0x00, 0x61, 0x62, 0x00]));

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "a",
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "alpha.txt");
    assert.equal(matches[0]?.lineText, "alphabet");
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

test("formatGrepToolOutput reports empty results", () => {
  assert.deepEqual(JSON.parse(formatGrepToolOutput([])), {
    mode: "content",
    matches: [],
    totalMatches: 0,
    offset: 0,
    truncated: false,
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

test("runRipgrepSearch restricts search to a file type", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.ts"), "needle\n", "utf8");
    await writeFile(join(root, "beta.txt"), "needle\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      fileType: "ts",
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "alpha.ts");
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

test("runRipgrepSearch searches ignored files with includeIgnored", async () => {
  await withTempWorkspace(async (root) => {
    await initGitRepo(root);
    await writeFile(join(root, ".gitignore"), "ignored.txt\n", "utf8");
    await writeFile(join(root, "ignored.txt"), "needle\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "needle",
      includeIgnored: true,
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.relativePath, "ignored.txt");
  });
});

test("runRipgrepSearch matches across line boundaries with multiline", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, "alpha.txt"), "foo\nbar\nplain\n", "utf8");

    const { matches } = await runRipgrepSearch({
      workspaceRoot: root,
      query: "foo\\nbar",
      isRegexp: true,
      multiline: true,
    });

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.lineNumber, 1);
    assert.equal(matches[0]?.lineText, "foo\nbar");
  });
});
