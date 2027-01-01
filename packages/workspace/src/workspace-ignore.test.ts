import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";

import {
  cachedIgnoreMatchersForRelativeDir,
  filterWorkspaceFilePathsByIgnore,
  resolveWorkspaceExplorerIgnoreFlags,
} from "./workspace-ignore.js";

const execFileAsync = promisify(execFile);

async function withTempWorkspace(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "spirit-workspace-ignore-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("resolveWorkspaceExplorerIgnoreFlags falls back to ignore library without git", async () => {
  await withTempWorkspace(async (root) => {
    await writeFile(join(root, ".gitignore"), "dist/\n", "utf8");
    await mkdir(join(root, "dist"), { recursive: true });
    await writeFile(join(root, "app.ts"), "export {}\n", "utf8");

    const flags = await resolveWorkspaceExplorerIgnoreFlags(root, "", [
      { name: "dist", kind: "dir" },
      { name: "app.ts", kind: "file" },
    ]);

    assert.deepEqual(flags, [true, false]);
  });
});

test("resolveWorkspaceExplorerIgnoreFlags returns all false when git is broken and no ignore rules", async () => {
  await withTempWorkspace(async (root) => {
    await mkdir(join(root, ".git"), { recursive: true });

    const flags = await resolveWorkspaceExplorerIgnoreFlags(root, "", [
      { name: "src.ts", kind: "file" },
    ]);

    assert.deepEqual(flags, [false]);
  });
});

test("Explorer normalizes a nested parent while keeping child names and directory markers", async () => {
  await withTempWorkspace(async (root) => {
    const gitOptions = { cwd: root, windowsHide: true };
    await execFileAsync("git", ["init", "-q"], gitOptions);
    // Only Git consults the user's global ignore file.
    const excludesFile = join(root, ".git", "empty-excludes");
    await writeFile(excludesFile, "");
    await execFileAsync(
      "git",
      ["config", "--local", "core.excludesFile", excludesFile],
      gitOptions,
    );

    await mkdir(join(root, "src", "nested"), { recursive: true });
    const entries = [
      { name: "cache", kind: "dir" },
      { name: "keep.log", kind: "file" },
      { name: "debug.log", kind: "file" },
      { name: "other", kind: "file" },
    ] as const;
    const list = (preferInProcess: boolean) =>
      resolveWorkspaceExplorerIgnoreFlags(root, " src\\nested ", entries, { preferInProcess });
    assert.deepEqual(await list(true), [false, false, false, false]);
    await writeFile(
      join(root, ".gitignore"),
      "/src/nested/cache/\n/src/nested/debug.log\nother/\n",
    );
    const expected = [true, false, true, false];
    assert.deepEqual(await list(true), expected);
    assert.deepEqual(await list(false), expected);
  });
});

test("in-process Explorer ignore flags reflect rules added, edited, and deleted after listing", async () => {
  await withTempWorkspace(async (root) => {
    const list = () =>
      resolveWorkspaceExplorerIgnoreFlags(
        root,
        "",
        [
          { name: "first.log", kind: "file" },
          { name: "second.log", kind: "file" },
        ],
        { preferInProcess: true },
      );
    const ignorePath = join(root, ".gitignore");
    const before = await list();
    await writeFile(ignorePath, "first.log\n");
    const added = await list();
    await writeFile(ignorePath, "second.log\n");
    const edited = await list();
    await rm(ignorePath);
    const deleted = await list();

    assert.deepEqual(
      [before, added, edited, deleted],
      [
        [false, false],
        [true, false],
        [false, true],
        [false, false],
      ],
    );
  });
});

test("Git and in-process Explorer agree on directory rules and local exclude precedence", async () => {
  await withTempWorkspace(async (root) => {
    await execFileAsync("git", ["init"], { cwd: root, windowsHide: true });
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await mkdir(join(root, "dist"));
    await writeFile(join(root, ".git", "info", "exclude"), "*.log\n");
    await writeFile(join(root, ".gitignore"), "dist/\n!keep.log\n");
    await writeFile(join(root, "keep.log"), "");
    await writeFile(join(root, "other.log"), "");
    const entries = [
      { name: "dist", kind: "dir" },
      { name: "keep.log", kind: "file" },
      { name: "other.log", kind: "file" },
    ] as const;
    const gitFlags = await resolveWorkspaceExplorerIgnoreFlags(root, "", entries);
    assert.deepEqual(gitFlags, [true, false, true]);
    assert.deepEqual(
      await resolveWorkspaceExplorerIgnoreFlags(root, "", entries, { preferInProcess: true }),
      gitFlags,
    );
  });
});

test("cachedIgnoreMatchersForRelativeDir populates and reuses ancestor entries incrementally", async () => {
  await withTempWorkspace(async (root) => {
    await mkdir(join(root, "a", "b", "c"), { recursive: true });
    await mkdir(join(root, "a", "b", "d"), { recursive: true });
    await writeFile(join(root, ".gitignore"), "*.log\n!keep.log\n", "utf8");
    await writeFile(join(root, "a", ".gitignore"), "*.tmp\n", "utf8");
    await writeFile(join(root, "a", "b", "d", ".gitignore"), "local-only.ts\n", "utf8");

    const cache = new Map<string, Awaited<ReturnType<typeof cachedIgnoreMatchersForRelativeDir>>>();
    const cMatchers = await cachedIgnoreMatchersForRelativeDir(root, "a/b/c", cache);

    // Every ancestor prefix must be populated on the first deep lookup.
    assert.ok(cache.has(""));
    assert.ok(cache.has("a"));
    assert.ok(cache.has("a/b"));
    assert.ok(cache.has("a/b/c"));
    // Directories without their own ignore files share their parent's matcher array reference.
    assert.equal(cache.get("a/b"), cache.get("a"));
    assert.equal(cMatchers, cache.get("a"));

    // Mutate root .gitignore after caching: sibling lookup under `a/b/d` must inherit cached
    // ancestors instead of re-reading root `.gitignore`, while still reading `a/b/d/.gitignore`.
    await writeFile(join(root, ".gitignore"), "*.ts\n", "utf8");
    const dMatchers = await cachedIgnoreMatchersForRelativeDir(root, "a\\b\\d\\", cache);
    assert.equal(dMatchers.length, cMatchers.length + 1);
    assert.equal(dMatchers[0], cMatchers[0]);
    assert.equal(dMatchers[1], cMatchers[1]);
    assert.equal(dMatchers[2]?.baseRelPath, "a/b/d");
  });
});

test("filterWorkspaceFilePathsByIgnore applies nested .gitignore negation and .ignore precedence", async () => {
  await withTempWorkspace(async (root) => {
    await mkdir(join(root, "packages", "app", "sub"), { recursive: true });
    await writeFile(join(root, ".gitignore"), "*.log\n!keep.log\ndist/\n", "utf8");
    await writeFile(
      join(root, "packages", "app", ".gitignore"),
      "*.generated.ts\n!important.generated.ts\n",
      "utf8",
    );
    await writeFile(join(root, "packages", "app", ".ignore"), "scratch.ts\n", "utf8");

    const kept = await filterWorkspaceFilePathsByIgnore(root, [
      "drop.log",
      "keep.log",
      "dist/index.js",
      "packages/app/drop.log",
      "packages/app/keep.log",
      "packages/app/foo.generated.ts",
      "packages/app/important.generated.ts",
      "packages/app/sub/bar.generated.ts",
      "packages/app/sub/important.generated.ts",
      "packages/app/scratch.ts",
      "packages/app/sub/index.ts",
    ]);

    assert.deepEqual(kept, [
      "keep.log",
      "packages/app/keep.log",
      "packages/app/important.generated.ts",
      "packages/app/sub/important.generated.ts",
      "packages/app/sub/index.ts",
    ]);
  });
});
