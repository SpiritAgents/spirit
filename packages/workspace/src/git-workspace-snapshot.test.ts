import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, vi } from "vitest";

let gitCalls = 0;

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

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
  readGitWorkingTreeLineDelta,
  readGitWorkspaceSnapshot,
} from "./git-workspace.js";
import {
  mergeWorktreeBranchToMain,
  pushWorkspaceGitBranch,
  readWorkspaceGitSnapshot,
  workspaceGitSnapshotsEqual,
} from "./git.js";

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

test("checkout inventory tracks sibling HEAD changes, nested roots and missing worktrees", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spirit-checkouts-")));
  const linked = join(root, "nested", "project");
  try {
    await initRepo(root);
    await runSetupGit(root, ["branch", "topic"]);
    await runSetupGit(root, ["tag", "topic"]);
    await runSetupGit(root, ["branch", "other"]);
    const initial = await readWorkspaceGitSnapshot(root);
    assert.ok(initial.branches.includes("topic"));
    await runSetupGit(root, ["worktree", "add", linked, "topic"]);
    const main = await readWorkspaceGitSnapshot(root);
    assert.deepEqual(main.worktrees, [
      { path: root, branch: initial.branch, isMain: true, isCurrent: true },
      { path: linked, branch: "topic", isMain: false, isCurrent: false },
    ]);
    await mkdir(join(linked, "src"));
    const child = await readWorkspaceGitSnapshot(join(linked, "src"));
    assert.equal(child.worktrees?.find((tree) => tree.isCurrent)?.path, linked);
    await runSetupGit(linked, ["checkout", "other"]);
    const updated = await readWorkspaceGitSnapshot(root);
    assert.equal(updated.worktrees?.[1]?.branch, "other");
    assert.equal(workspaceGitSnapshotsEqual(main, updated), false);
    await runSetupGit(linked, ["checkout", "--detach"]);
    assert.equal((await readWorkspaceGitSnapshot(root)).worktrees?.[1]?.branch, undefined);
    await rm(linked, { recursive: true });
    assert.equal((await readWorkspaceGitSnapshot(root)).worktrees?.[1]?.missing, true);
    await runSetupGit(root, ["worktree", "prune"]);
    assert.equal((await readWorkspaceGitSnapshot(root)).worktrees, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a replaced worktree stays occupied but cannot become the current checkout", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spirit-replaced-")));
  const linked = join(root, "linked");
  const sibling = join(root, "sibling");
  try {
    await initRepo(root);
    await runSetupGit(root, ["worktree", "add", "-b", "topic", linked]);
    const alias = join(root, "alias");
    await symlink(root, alias, "junction");
    await runSetupGit(root, ["worktree", "add", "-b", "other", join(alias, "sibling")]);
    const viaAlias = await readWorkspaceGitSnapshot(join(alias, "sibling"));
    assert.equal(viaAlias.worktrees?.find((tree) => tree.isCurrent)?.path, sibling);
    await rm(alias, { recursive: true });
    const main = await readWorkspaceGitSnapshot(root);
    const missing = {
      path: linked,
      branch: "topic",
      isMain: false,
      isCurrent: false,
      missing: true,
    };
    await rm(linked, { recursive: true });
    await mkdir(linked);
    const nested = await readWorkspaceGitSnapshot(linked);
    assert.deepEqual(nested.worktrees?.[0], main.worktrees?.[0]);
    assert.deepEqual(nested.worktrees?.[1], missing);

    await writeFile(join(linked, ".git"), await readFile(join(sibling, ".git")));
    assert.deepEqual((await readWorkspaceGitSnapshot(root)).worktrees?.[1], missing);
    await rm(join(linked, ".git"));
    await runSetupGit(linked, ["init"]);
    assert.deepEqual((await readWorkspaceGitSnapshot(root)).worktrees?.[1], missing);
    await rm(linked, { recursive: true });
    await symlink(sibling, linked, "junction");
    assert.deepEqual((await readWorkspaceGitSnapshot(root)).worktrees?.[1], missing);
  } finally {
    await rm(root, { recursive: true, force: true });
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

test("snapshots stay equal until a changed path or its staged state changes", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-status-fingerprint-"));
  try {
    await initRepo(repoRoot);
    await writeFile(join(repoRoot, "new.txt"), "one\n");
    const untracked = await readWorkspaceGitSnapshot(repoRoot);
    assert.ok(workspaceGitSnapshotsEqual(untracked, await readWorkspaceGitSnapshot(repoRoot)));

    // Neither change alters the line counts.
    await writeFile(join(repoRoot, "empty.txt"), "");
    const added = await readWorkspaceGitSnapshot(repoRoot);
    assert.ok(!workspaceGitSnapshotsEqual(untracked, added));
    await runSetupGit(repoRoot, ["add", "new.txt"]);
    assert.ok(!workspaceGitSnapshotsEqual(added, await readWorkspaceGitSnapshot(repoRoot)));
  } finally {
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

    // Modifying an untracked file invalidates the cached line count.
    await writeFile(join(repoRoot, "small-0.txt"), "one\ntwo\nthree\nfour\n");
    const updated = await readGitWorkspaceSnapshot(repoRoot);
    assert.deepEqual(updated.workingTreeLineDelta, {
      added: 26 + 1000,
      removed: 0,
    });
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a large Git refresh reuses cached line counts even when new paths sort first", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-git-untracked-cache-"));
  const capacity = 2048;
  const batchSize = 64;
  const writeBatch = async (prefix: string) =>
    Promise.all(
      Array.from({ length: batchSize }, (_, i) =>
        writeFile(join(root, `${prefix}-${i}.ts`), "a\n"),
      ),
    );
  try {
    await initRepo(root);
    for (let i = 0; i < capacity; i += batchSize) {
      await writeBatch(`existing-${i}`);
    }
    const initial = await readWorkspaceGitSnapshot(root);
    assert.deepEqual(initial.workingTreeLineDelta, { added: capacity, removed: 0 });

    await writeBatch("added");
    for (let i = 0; i < 2; i += 1) {
      vi.mocked(open).mockClear();
      const snapshot = await readWorkspaceGitSnapshot(root);
      assert.deepEqual(snapshot.workingTreeLineDelta, { added: capacity + batchSize, removed: 0 });
      assert.equal(vi.mocked(open).mock.calls.length, batchSize);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a large uncached prefix yields to file I/O before reaching the cached tail", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-git-untracked-prefix-"));
  const file = "tail.ts";
  const read = (untrackedPaths: string[]) =>
    readGitWorkingTreeLineDelta(root, {
      statusOutput: "",
      hasCommit: true,
      hasTrackedChanges: false,
      untrackedPaths,
    });
  try {
    await writeFile(join(root, file), "first\n");
    assert.deepEqual(await read([file]), { added: 1, removed: 0 });
    await writeFile(join(root, file), "first\nsecond\n");

    // A getter observes synchronous traversal without depending on wall-clock timing.
    const paths = Array.from({ length: 8192 }, (_, i) => `removed-${i}.ts`);
    let reachedTail = false;
    Object.defineProperty(paths, paths.length, {
      get() {
        reachedTail = true;
        return file;
      },
    });
    const pending = read(paths);
    const traversedSynchronously = reachedTail;
    assert.deepEqual(await pending, { added: 2, removed: 0 });
    assert.equal(traversedSynchronously, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pushWorkspaceGitBranch and mergeWorktreeBranchToMain use lightweight prechecks", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-light-precheck-"));
  const remoteRoot = await mkdtemp(join(tmpdir(), "spirit-git-light-remote-"));
  const worktreeName = "spirit-light-merge";
  const branchName = "spirit/light-merge";

  try {
    await runSetupGit(remoteRoot, ["init", "--bare"]);
    await initRepo(repoRoot);
    await runSetupGit(repoRoot, ["remote", "add", "origin", remoteRoot]);
    const initial = await readGitWorkspaceSnapshot(repoRoot);
    assert.ok(initial.branch);

    // Warm push precheck on a single-remote repo spawns only the `git push` itself.
    await writeFile(join(repoRoot, "untracked.txt"), "a\nb\nc\n");
    gitCalls = 0;
    await pushWorkspaceGitBranch(repoRoot);
    assert.equal(gitCalls, 1);

    // Dirty merge precheck spawns only a single `git status` call (no diff/branches/remotes).
    gitCalls = 0;
    await assert.rejects(
      () => mergeWorktreeBranchToMain(repoRoot, branchName),
      /uncommitted changes/u,
    );
    assert.equal(gitCalls, 1);

    // Clean up untracked file and verify detached HEAD push is rejected before pushing.
    await rm(join(repoRoot, "untracked.txt"));
    const worktreePath = buildWorktreeRootPath(repoRoot, worktreeName);
    await addGitWorktree(repoRoot, {
      worktreePath,
      branchName,
      baseBranch: initial.branch,
    });
    await runSetupGit(worktreePath, ["checkout", "--detach"]);
    gitCalls = 0;
    await assert.rejects(() => pushWorkspaceGitBranch(worktreePath), /No branch to push/u);
    assert.equal(gitCalls, 0);
  } finally {
    await rm(`${repoRoot}.worktrees`, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await rm(remoteRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("nested bare repos and fake .git directories are rejected without poisoning outer cache", async () => {
  const outerRepo = await mkdtemp(join(tmpdir(), "spirit-git-nested-bare-"));
  const fakeDir = await mkdtemp(join(tmpdir(), "spirit-git-fake-dir-"));

  try {
    await initRepo(outerRepo);
    await runSetupGit(outerRepo, ["remote", "add", "origin", outerRepo]);

    const nestedBare = join(outerRepo, "nested-bare.git");
    await mkdir(nestedBare, { recursive: true });
    await runSetupGit(nestedBare, ["init", "--bare"]);
    await runSetupGit(nestedBare, ["remote", "add", "bare-remote", outerRepo]);

    // Snapshotting and pushing from the nested bare repo (and its subdir) must report non-repo.
    const bareSnap = await readGitWorkspaceSnapshot(nestedBare);
    assert.equal(bareSnap.isRepository, false);
    const bareSubdirSnap = await readGitWorkspaceSnapshot(join(nestedBare, "refs"));
    assert.equal(bareSubdirSnap.isRepository, false);
    await assert.rejects(() => pushWorkspaceGitBranch(nestedBare), /Not a git repository/u);

    // Outer repo snapshot must retain its own remote and branches (unpoisoned by nested bare repo).
    const outerSnap = await readGitWorkspaceSnapshot(outerRepo);
    assert.equal(outerSnap.isRepository, true);
    assert.equal(outerSnap.pushRemote, "origin");

    // A fake `.git/HEAD` directory without objects/refs is rejected as non-repository.
    await mkdir(join(fakeDir, ".git"), { recursive: true });
    await writeFile(join(fakeDir, ".git", "HEAD"), "ref: refs/heads/main\n");
    assert.equal((await readGitWorkspaceSnapshot(fakeDir)).isRepository, false);
    await assert.rejects(() => pushWorkspaceGitBranch(fakeDir), /Not a git repository/u);
  } finally {
    await rm(outerRepo, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await rm(fakeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
