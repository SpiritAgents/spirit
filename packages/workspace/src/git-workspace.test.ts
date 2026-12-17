import { test } from "vitest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  checkoutWorkspaceGitBranch,
  commitWorkspaceChanges,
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

async function initRepo(repoRoot: string, cwd = repoRoot): Promise<void> {
  await runGit(cwd, ["init", "-b", "main", repoRoot]);
  await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
  await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
}

test("checkoutWorkspaceGitBranch throws GitCheckoutBlockedError when local changes block checkout", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-git-blocked-"));

  try {
    await initRepo(repoRoot);
    await writeFile(join(repoRoot, "README.md"), "v1\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);
    await runGit(repoRoot, ["checkout", "-b", "other"]);
    await writeFile(join(repoRoot, "README.md"), "v2\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "other"]);
    const restored = await checkoutWorkspaceGitBranch(repoRoot, "main");
    assert.deepEqual(restored.branches, ["main", "other"]);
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

test("committing preserves the message and the first push establishes an upstream", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-push-"));

  try {
    await initRepo(repoRoot);
    await writeFile(join(repoRoot, "README.md"), "# hello\n");
    const message = "feat(scope): summary\n\n- first body item\n- second body item";
    await commitWorkspaceChanges(repoRoot, message);
    const { stdout } = await execFileAsync("git", ["log", "-1", "--format=%B"], { cwd: repoRoot });
    assert.equal(stdout.trimEnd(), message);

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
    await initRepo(repoRoot);
    await writeFile(join(repoRoot, "README.md"), "# hello\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);

    // git rev-parse resolves symlinks (macOS /var -> /private/var), so compare real paths.
    const realRepoRoot = await realpath(repoRoot);
    const primaryRepoRoot = await resolvePrimaryRepoRoot(repoRoot);
    assert.equal(primaryRepoRoot, realRepoRoot);

    const worktreePath = buildWorktreeRootPath(repoRoot, worktreeName);
    await addGitWorktree(repoRoot, {
      worktreePath,
      branchName,
      baseBranch: "main",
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
    assert.equal(resolvedDefaultBranch, "main");

    await mergeWorktreeBranchToMain(repoRoot, branchName);
    const mergedReadme = await readFile(join(repoRoot, "feature.txt"), "utf8");
    assert.equal(mergedReadme.replace(/\r\n/g, "\n"), "feature\n");
    assert.equal((await readGitWorkspaceSnapshot(repoRoot)).branch, "main");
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

test("Git paths preserve Unicode and spaces while line counts exclude staged and untracked binaries", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-git-change-paths-"));
  try {
    await initRepo(repoRoot);
    await runGit(repoRoot, ["config", "core.quotePath", "true"]);
    await writeFile(join(repoRoot, "old name.txt"), "before\n");
    await runGit(repoRoot, ["add", "old name.txt"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);
    await runGit(repoRoot, ["mv", "old name.txt", "renamed file.txt"]);
    await writeFile(join(repoRoot, "新文件.txt"), "one\ntwo\n");
    await writeFile(join(repoRoot, "binary.dat"), Buffer.from([0, 10, 255, 10]));

    const { changes } = await readGitWorkingTreeChanges(repoRoot);
    assert.ok(changes.some((change) => change.code === "??" && change.path === "新文件.txt"));
    const rename = changes.find((change) => change.code === "R");
    assert.equal(rename?.path, "renamed file.txt");
    assert.equal(rename?.previousPath, "old name.txt");
    const untracked = await readGitWorkspaceSnapshot(repoRoot);
    await runGit(repoRoot, ["add", "binary.dat"]);
    const staged = await readGitWorkspaceSnapshot(repoRoot);
    assert.deepEqual(staged.workingTreeLineDelta, { added: 2, removed: 0 });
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
    await initRepo(repoRoot, root);
    await runGit(repoRoot, ["commit", "--allow-empty", "-m", "init"]);
    await runGit(repoRoot, ["worktree", "add", "-b", "linked", worktreePath]);
    const worktree = (await listGitWorktrees(repoRoot)).find((entry) => entry.branch === "linked");
    assert.equal(worktree?.path, await realpath(worktreePath));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
