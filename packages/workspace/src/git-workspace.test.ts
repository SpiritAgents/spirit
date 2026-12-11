import { test } from "vitest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  checkoutWorkspaceGitBranch,
  mergeWorktreeBranchToMain,
  pushWorkspaceGitBranch,
} from "./git.js";
import { GitCommandError, runGit as runGitRunner } from "./git-runner.js";
import {
  addGitWorktree,
  buildWorktreeRootPath,
  isGitCheckoutBlockedError,
  listGitWorktrees,
  parseGitCommonDirContent,
  parseGitDirFileContent,
  readGitWorkingTreeChanges,
  readGitWorkspaceSnapshot,
  readWorktreeContext,
  resolveDefaultBranch,
  resolvePrimaryRepoRoot,
  resolveWorkspaceGroupingRoot,
} from "./git-workspace.js";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd, windowsHide: true });
}

test("readGitWorkspaceSnapshot and checkoutWorkspaceGitBranch work in a temp repository", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-git-"));

  try {
    await runGit(repoRoot, ["init"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "README.md"), "# hello\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);
    const { stdout: defaultBranchOutput } = await execFileAsync(
      "git",
      ["branch", "--show-current"],
      {
        cwd: repoRoot,
        windowsHide: true,
      },
    );
    const defaultBranch = defaultBranchOutput.trim();
    await runGit(repoRoot, ["branch", "feature-a"]);
    await runGit(repoRoot, ["checkout", "-b", "feature-b"]);

    const snapshotBefore = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(snapshotBefore.isRepository, true);
    assert.equal(snapshotBefore.branch, "feature-b");
    assert.deepEqual(snapshotBefore.branches, ["feature-b", "feature-a", defaultBranch]);

    const snapshotAfter = await checkoutWorkspaceGitBranch(repoRoot, "feature-a");
    assert.equal(snapshotAfter.branch, "feature-a");
    assert.equal(snapshotAfter.branches[0], "feature-a");
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("checkoutWorkspaceGitBranch throws GitCheckoutBlockedError when local changes block checkout", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-git-blocked-"));

  try {
    await runGit(repoRoot, ["init"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "README.md"), "v1\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);
    const { stdout: defaultBranchOutput } = await execFileAsync(
      "git",
      ["branch", "--show-current"],
      {
        cwd: repoRoot,
        windowsHide: true,
      },
    );
    const defaultBranch = defaultBranchOutput.trim();
    await runGit(repoRoot, ["checkout", "-b", "other"]);
    await writeFile(join(repoRoot, "README.md"), "v2\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "other"]);
    await runGit(repoRoot, ["checkout", defaultBranch]);
    await writeFile(join(repoRoot, "README.md"), "v1-local\n");

    await assert.rejects(
      () => checkoutWorkspaceGitBranch(repoRoot, "other"),
      (error: unknown) => isGitCheckoutBlockedError(error),
    );

    const snapshot = await checkoutWorkspaceGitBranch(repoRoot, "other", {
      discardLocalChanges: true,
    });
    assert.equal(snapshot.branch, "other");
    const readme = await readFile(join(repoRoot, "README.md"), "utf8");
    assert.equal(readme.replace(/\r\n/g, "\n"), "v2\n");
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("parseGitDirFileContent and parseGitCommonDirContent resolve worktree pointers", () => {
  assert.equal(
    parseGitDirFileContent("gitdir: ../.git/worktrees/spirit-feat\n", "/repo.worktrees/feat"),
    "/repo.worktrees/.git/worktrees/spirit-feat",
  );
  assert.equal(parseGitDirFileContent("not-a-gitdir", "/repo"), undefined);
  assert.equal(
    parseGitCommonDirContent("../..\n", "/repo/.git/worktrees/spirit-feat"),
    "/repo/.git",
  );
  assert.equal(parseGitCommonDirContent("   \n", "/repo/.git/worktrees/spirit-feat"), undefined);
});

test("runGit throws structured GitCommandError on command failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-domain-git-err-"));
  try {
    await assert.rejects(
      () => runGitRunner(dir, ["rev-parse", "--is-inside-work-tree"]),
      (error: unknown) =>
        error instanceof GitCommandError &&
        error.command === "rev-parse --is-inside-work-tree" &&
        error.detail.length > 0 &&
        error.message.includes(error.detail),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("pushWorkspaceGitBranch runs git push -u after local commit without upstream", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-push-"));

  try {
    await runGit(repoRoot, ["init"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "README.md"), "# hello\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);

    const snapshot = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(snapshot.needsPush, false);
    assert.equal(snapshot.pushRemote, undefined);

    await runGit(repoRoot, ["remote", "add", "origin", repoRoot]);
    const snapshotWithRemote = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(snapshotWithRemote.needsPush, true);
    assert.equal(snapshotWithRemote.pushRemote, "origin");

    await pushWorkspaceGitBranch(repoRoot);
    const afterPush = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(afterPush.needsPush, false);
    assert.equal(afterPush.upstreamRemote, "origin");
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test.skipIf(process.platform !== "win32")(
  "resolveWorkspaceGroupingRoot maps linked worktrees and preserves drive roots on Windows",
  () => {
    assert.equal(
      resolveWorkspaceGroupingRoot("D:\\Spirit.worktrees\\spirit-hello-test"),
      "D:\\Spirit",
    );
    assert.equal(resolveWorkspaceGroupingRoot("D:\\Spirit"), "D:\\Spirit");
    assert.equal(resolveWorkspaceGroupingRoot("C:\\"), "C:\\");
    assert.equal(resolveWorkspaceGroupingRoot("C:/"), "C:\\");
  },
);

test.skipIf(process.platform === "win32")(
  "resolveWorkspaceGroupingRoot maps linked worktrees and preserves POSIX root",
  () => {
    assert.equal(
      resolveWorkspaceGroupingRoot("/Users/dev/spirit.worktrees/spirit-hello-test"),
      "/Users/dev/spirit",
    );
    assert.equal(resolveWorkspaceGroupingRoot("/Users/dev/spirit"), "/Users/dev/spirit");
    assert.equal(resolveWorkspaceGroupingRoot("/"), "/");
  },
);

test("addGitWorktree, readWorktreeContext, and mergeWorktreeBranchToMain work in a temp repository", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-worktree-"));
  const worktreeName = "spirit-test-feature";
  const branchName = "spirit/test-feature";

  try {
    await runGit(repoRoot, ["init"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "README.md"), "# hello\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);

    const { stdout: defaultBranchOutput } = await execFileAsync(
      "git",
      ["branch", "--show-current"],
      {
        cwd: repoRoot,
        windowsHide: true,
      },
    );
    const defaultBranch = defaultBranchOutput.trim();
    // git rev-parse resolves symlinks (macOS /var -> /private/var), so compare real paths.
    const realRepoRoot = await realpath(repoRoot);
    const primaryRepoRoot = await resolvePrimaryRepoRoot(repoRoot);
    assert.equal(primaryRepoRoot, realRepoRoot);

    const worktreePath = buildWorktreeRootPath(repoRoot, worktreeName);
    await addGitWorktree(repoRoot, {
      worktreePath,
      branchName,
      baseBranch: defaultBranch,
    });

    const worktrees = await listGitWorktrees(repoRoot);
    const realWorktreePath = await realpath(worktreePath);
    assert.equal(
      worktrees.some((entry) => entry.path === realWorktreePath),
      true,
    );

    const context = await readWorktreeContext(worktreePath);
    assert.equal(context.isWorktree, true);
    assert.equal(context.repoRoot, realRepoRoot);
    assert.equal(context.worktreeName, worktreeName);
    assert.equal(context.branch, branchName);

    await writeFile(join(worktreePath, "feature.txt"), "feature\n");
    await runGit(worktreePath, ["add", "feature.txt"]);
    await runGit(worktreePath, ["commit", "-m", "feature"]);

    const resolvedDefaultBranch = await resolveDefaultBranch(repoRoot);
    assert.equal(resolvedDefaultBranch, defaultBranch);

    await mergeWorktreeBranchToMain(repoRoot, branchName);
    const mergedReadme = await readFile(join(repoRoot, "feature.txt"), "utf8");
    assert.equal(mergedReadme.replace(/\r\n/g, "\n"), "feature\n");
    assert.equal((await readGitWorkspaceSnapshot(repoRoot)).branch, defaultBranch);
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

test("readGitWorkingTreeLineDelta counts tracked edits and untracked files", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-git-line-delta-"));

  try {
    await runGit(repoRoot, ["init"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "README.md"), "one\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);

    const cleanSnapshot = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(cleanSnapshot.hasChanges, false);
    assert.equal(cleanSnapshot.workingTreeLineDelta, undefined);

    await writeFile(join(repoRoot, "README.md"), "one\ntwo\n");
    const trackedSnapshot = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(trackedSnapshot.hasChanges, true);
    assert.ok((trackedSnapshot.workingTreeLineDelta?.added ?? 0) > 0);
    assert.equal(trackedSnapshot.workingTreeLineDelta?.removed ?? -1, 0);

    await runGit(repoRoot, ["checkout", "--", "README.md"]);
    await writeFile(join(repoRoot, "new.txt"), "alpha\nbeta\n");
    const untrackedSnapshot = await readGitWorkspaceSnapshot(repoRoot);
    assert.equal(untrackedSnapshot.hasChanges, true);
    assert.deepEqual(untrackedSnapshot.workingTreeLineDelta, { added: 2, removed: 0 });
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Git change paths and line counts preserve filenames from porcelain output", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-change-paths-"));
  try {
    await runGit(repoRoot, ["init"]);
    await runGit(repoRoot, ["config", "core.quotePath", "true"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "old name.txt"), "before\n");
    await runGit(repoRoot, ["add", "old name.txt"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);
    await runGit(repoRoot, ["mv", "old name.txt", "renamed file.txt"]);
    await writeFile(join(repoRoot, "新文件.txt"), "one\ntwo\n");

    const { changes } = await readGitWorkingTreeChanges(repoRoot);
    assert.equal(changes.find((change) => change.code === "??")?.path, "新文件.txt");
    const rename = changes.find((change) => change.code === "R");
    assert.equal(rename?.path, "renamed file.txt");
    assert.equal(rename?.previousPath, "old name.txt");
    assert.deepEqual((await readGitWorkspaceSnapshot(repoRoot)).workingTreeLineDelta, {
      added: 2,
      removed: 0,
    });
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("Git line totals exclude binary files before they are staged", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-binary-lines-"));
  try {
    await runGit(repoRoot, ["init"]);
    await writeFile(join(repoRoot, "binary.dat"), Buffer.from([0, 10, 255, 10]));
    await writeFile(join(repoRoot, "text.txt"), "one\n");
    const untracked = await readGitWorkspaceSnapshot(repoRoot);
    await runGit(repoRoot, ["add", "binary.dat"]);
    const staged = await readGitWorkspaceSnapshot(repoRoot);
    assert.deepEqual(staged.workingTreeLineDelta, { added: 1, removed: 0 });
    assert.deepEqual(untracked.workingTreeLineDelta, staged.workingTreeLineDelta);
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")("Git worktree paths retain trailing spaces", async () => {
  const root = await mkdtemp(join(tmpdir(), "spirit-git-worktree-path-"));
  try {
    const repoRoot = join(root, "repo");
    const worktreePath = join(root, "linked ");
    await runGit(root, ["init", repoRoot]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await runGit(repoRoot, ["commit", "--allow-empty", "-m", "init"]);
    await runGit(repoRoot, ["worktree", "add", "-b", "linked", worktreePath]);
    const worktree = (await listGitWorktrees(repoRoot)).find((entry) => entry.branch === "linked");
    assert.equal(worktree?.path, await realpath(worktreePath));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
