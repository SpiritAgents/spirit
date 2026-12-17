import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, vi } from "vitest";

let gitCalls = 0;

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const wrappedExecFile = ((...callArgs: unknown[]) => {
    if (callArgs[0] === "git") gitCalls++;
    return (actual.execFile as (...args: unknown[]) => unknown)(...callArgs);
  }) as typeof actual.execFile;

  Object.defineProperty(wrappedExecFile, promisify.custom, {
    value: (...callArgs: unknown[]) => {
      if (callArgs[0] === "git") gitCalls++;
      const customExecFile = (
        actual.execFile as unknown as Record<symbol, (...args: unknown[]) => Promise<unknown>>
      )[promisify.custom]!;
      return customExecFile(...callArgs);
    },
  });

  return {
    ...actual,
    execFile: wrappedExecFile,
  };
});

import { execFile } from "node:child_process";
import {
  addGitWorktree,
  buildWorktreeRootPath,
  MAX_UNTRACKED_LINE_COUNT_BYTES,
  parseGitStatusPorcelainV2,
  readGitWorkspaceSnapshot,
} from "./git-workspace.js";
import { readWorkspaceGitSnapshot } from "./git.js";

const execFileAsync = promisify(execFile);

async function runSetupGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd, windowsHide: true });
}

async function initRepo(root: string): Promise<void> {
  await runSetupGit(root, ["init"]);
  await writeFile(join(root, "README.md"), "hello\n");
  await runSetupGit(root, ["add", "README.md"]);
  await runSetupGit(root, [
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Spirit Test",
    "commit",
    "-m",
    "init",
  ]);
}

test("parseGitStatusPorcelainV2 parses branch headers, initial/detached states, renames, unmerged, and untracked paths", () => {
  const output = [
    "# branch.oid 0123456789abcdef0123456789abcdef01234567",
    "# branch.head feat/perf",
    "# branch.upstream origin/feat/perf",
    "# branch.ab +3 -2",
    "1 .M N... 100644 100644 100644 aaaa bbbb src/app file.ts",
    "2 R. N... 100644 100644 100644 aaaa bbbb R100 new name.txt",
    "old name.txt",
    "u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict.ts",
    "? 新文件.txt",
    "",
  ].join("\0");

  const parsed = parseGitStatusPorcelainV2(output);
  assert.equal(parsed.hasCommit, true);
  assert.equal(parsed.branch, "feat/perf");
  assert.equal(parsed.upstream, "origin/feat/perf");
  assert.equal(parsed.aheadCount, 3);
  assert.equal(parsed.behindCount, 2);
  assert.deepEqual(parsed.changes, [
    {
      path: "conflict.ts",
      indexStatus: "U",
      worktreeStatus: "U",
      code: "UU",
    },
    {
      path: "new name.txt",
      indexStatus: "R",
      worktreeStatus: " ",
      code: "R",
      previousPath: "old name.txt",
    },
    {
      path: "src/app file.ts",
      indexStatus: " ",
      worktreeStatus: "M",
      code: "M",
    },
    {
      path: "新文件.txt",
      indexStatus: "?",
      worktreeStatus: "?",
      code: "??",
    },
  ]);

  const initialDetached = parseGitStatusPorcelainV2(
    ["# branch.oid (initial)", "# branch.head (detached)", ""].join("\0"),
  );
  assert.equal(initialDetached.hasCommit, false);
  assert.equal(initialDetached.branch, undefined);
  assert.equal(initialDetached.changes.length, 0);
});

test("warm snapshots cache branches and remotes until refs or config change", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-snapshot-cache-"));
  try {
    await initRepo(repoRoot);

    const cold = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(cold.isRepository, true);
    assert.equal(cold.hasChanges, false);
    assert.equal(cold.branches.length, 1);
    gitCalls = 0;
    const warm = await readWorkspaceGitSnapshot(repoRoot);
    assert.equal(warm.isRepository, true);
    assert.equal(warm.hasChanges, false);
    assert.deepEqual(warm.branches, cold.branches);
    assert.equal(gitCalls, 1);
    await runSetupGit(repoRoot, ["branch", "feat/nested-branch"]);
    gitCalls = 0;
    const afterBranch = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(afterBranch.branches.includes("feat/nested-branch"), true);
    assert.equal(gitCalls, 2);

    await runSetupGit(repoRoot, ["remote", "add", "origin", repoRoot]);
    gitCalls = 0;
    const afterRemote = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(afterRemote.pushRemote, "origin");
    assert.equal(afterRemote.needsPush, true);
    assert.equal(gitCalls, 2);

    await writeFile(join(repoRoot, "README.md"), "hello\nworld\n");
    gitCalls = 0;
    const dirtyWarm = await readWorkspaceGitSnapshot(repoRoot);
    assert.equal(dirtyWarm.hasChanges, true);
    assert.deepEqual(dirtyWarm.workingTreeLineDelta, { added: 1, removed: 0 });
    assert.equal(gitCalls, 2);
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("warm readWorkspaceGitSnapshot in a linked worktree spawns only 1 git subprocess", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-worktree-cache-"));
  const worktreeName = "spirit-cache-check";
  const branchName = "spirit/cache-check";

  try {
    await initRepo(repoRoot);

    const initial = await readGitWorkspaceSnapshot(repoRoot);
    assert.ok(initial.branch);

    const worktreePath = buildWorktreeRootPath(repoRoot, worktreeName);
    await addGitWorktree(repoRoot, {
      worktreePath,
      branchName,
      baseBranch: initial.branch,
    });

    const coldWorktree = await readWorkspaceGitSnapshot(worktreePath);
    assert.equal(coldWorktree.isRepository, true);
    assert.equal(coldWorktree.isWorktreeSession, true);
    assert.equal(coldWorktree.branch, branchName);
    assert.equal(coldWorktree.defaultBranch, initial.branch);

    gitCalls = 0;
    const warmWorktree = await readWorkspaceGitSnapshot(worktreePath);
    assert.equal(warmWorktree.isWorktreeSession, true);
    assert.equal(warmWorktree.branch, branchName);
    assert.equal(warmWorktree.defaultBranch, initial.branch);
    assert.equal(gitCalls, 1);

    // Creating a branch in the primary repo invalidates the linked worktree's shared refs cache.
    await runSetupGit(repoRoot, ["branch", "feat/shared-ref"]);
    const afterBranch = await readWorkspaceGitSnapshot(worktreePath);
    assert.equal(afterBranch.isWorktreeSession, true);
    assert.equal(afterBranch.branches.includes("feat/shared-ref"), true);
  } finally {
    await rm(`${repoRoot}.worktrees`, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("readGitWorkspaceSnapshot counts multi-chunk and concurrent untracked files while skipping binary and oversized files", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-untracked-lines-"));
  try {
    await initRepo(repoRoot);

    // Exceed the untracked file scan concurrency with two lines per file.
    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        writeFile(join(repoRoot, `small-${idx}.txt`), `line1-${idx}\nline2-${idx}`),
      ),
    );
    // Cross the 64 KiB read boundary without reaching the file size limit.
    const multiChunkLine = `${"x".repeat(79)}\n`;
    await writeFile(join(repoRoot, "medium.txt"), multiChunkLine.repeat(1000));
    const binaryPayload = Buffer.alloc(128 * 1024, 65);
    binaryPayload[16] = 0;
    await writeFile(join(repoRoot, "large-binary.bin"), binaryPayload);
    const oversizedPayload = Buffer.alloc(MAX_UNTRACKED_LINE_COUNT_BYTES + 1024, 10);
    await writeFile(join(repoRoot, "huge.log"), oversizedPayload);

    await readGitWorkspaceSnapshot(repoRoot);

    gitCalls = 0;
    const snapshot = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(snapshot.hasChanges, true);
    assert.deepEqual(snapshot.workingTreeLineDelta, {
      added: 24 + 1000,
      removed: 0,
    });
    assert.equal(gitCalls, 1);
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
