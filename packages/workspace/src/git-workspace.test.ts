import { onTestFinished, test, vi } from "vitest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  checkoutWorkspaceGitBranch,
  commitWorkspaceChanges,
  createWorkspaceGitWorktree,
  mergeWorktreeBranchToMain,
  pushWorkspaceGitBranch,
  readWorkspaceGitSnapshot,
} from "./git.js";
import { GitCommandError, runGit as runGitRunner } from "./git-runner.js";
import * as gitRunner from "./git-runner.js";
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

async function worktreeFixture() {
  const root = await mkdtemp(join(tmpdir(), "spirit-branch-worktree-"));
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const repo = join(root, "repo");
  await initRepo(repo, root);
  await writeFile(join(repo, "tracked"), "initial");
  await commitWorkspaceChanges(repo, "Initial");
  const names = { worktreeName: "spirit-task", branchName: "spirit/task" };
  return { repo, names, generateNames: vi.fn(async () => names) };
}

test("a free local branch is checked out without naming, even with a same-named tag", async () => {
  const { repo, generateNames } = await worktreeFixture();
  await runGit(repo, ["tag", "feature/topic"]);
  await writeFile(join(repo, "tracked"), "updated");
  await commitWorkspaceChanges(repo, "Update");
  await runGit(repo, ["branch", "feature/topic"]);
  await writeFile(join(repo, "tracked"), "dirty");

  const created = await createWorkspaceGitWorktree(repo, "feature/topic", generateNames);
  assert.equal(created.branchName, "feature/topic");
  assert.equal((await readWorktreeContext(created.worktreePath)).branch, "feature/topic");
  assert.equal(await readFile(join(created.worktreePath, "tracked"), "utf8"), "updated");
  assert.equal(await readFile(join(repo, "tracked"), "utf8"), "dirty");
  assert.equal(generateNames.mock.calls.length, 0);
});

test("merging a directly checked-out branch uses the local branch, not a tag or revision", async () => {
  const { repo, generateNames } = await worktreeFixture();
  const branch = "feature/topic";
  await runGit(repo, ["branch", branch]);
  const { worktreePath } = await createWorkspaceGitWorktree(repo, branch, generateNames);
  await writeFile(join(worktreePath, "tracked"), "change");
  await commitWorkspaceChanges(worktreePath, "Change");
  await runGit(repo, ["tag", branch]);
  await runGit(repo, ["checkout", "-b", "other"]);

  await assert.rejects(mergeWorktreeBranchToMain(repo, `${branch}~1`));
  assert.equal((await readGitWorkspaceSnapshot(repo)).branch, "other");
  await mergeWorktreeBranchToMain(repo, branch);
  assert.equal((await readGitWorkspaceSnapshot(repo)).branch, "main");
  assert.equal(await readFile(join(repo, "tracked"), "utf8"), "change");
});

test("concurrent claims check out a branch once and derive the other checkout", async () => {
  const { repo, names, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  const created = await Promise.all([
    createWorkspaceGitWorktree(repo, "topic", generateNames),
    createWorkspaceGitWorktree(repo, "topic", generateNames),
  ]);
  assert.equal(generateNames.mock.calls.length, 1);
  assert.deepEqual(created.map((tree) => tree.branchName).sort(), [names.branchName, "topic"]);
  assert.deepEqual((await listGitWorktrees(repo)).map((tree) => tree.branch).sort(), [
    "main",
    names.branchName,
    "topic",
  ]);
});

function beforeFirstWorktreeAdd(change: (target: string) => Promise<void>) {
  const run = gitRunner.runGit;
  const spy = vi.spyOn(gitRunner, "runGit").mockImplementation(async (cwd, args) => {
    if (args[0] === "worktree" && args[1] === "add") {
      spy.mockRestore();
      await change(args.at(-2)!);
    }
    return run(cwd, args);
  });
  onTestFinished(() => spy.mockRestore());
}

test("a concurrent checkout between the probe and add triggers a single derived checkout", async () => {
  const { repo, names, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  beforeFirstWorktreeAdd(() => runGit(repo, ["switch", "topic"]));
  const created = await createWorkspaceGitWorktree(repo, "topic", generateNames);
  assert.equal((await readWorktreeContext(repo)).branch, "topic");
  assert.equal((await readWorktreeContext(created.worktreePath)).branch, names.branchName);
  assert.equal(generateNames.mock.calls.length, 1);
  assert.equal((await listGitWorktrees(repo)).length, 2);
});

test("a failing post-checkout hook releases a clean direct claim for retry", async () => {
  const { repo, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  const hook = join(repo, ".git", "hooks", "post-checkout");
  await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(createWorkspaceGitWorktree(repo, "topic", generateNames));
  assert.deepEqual(
    (await listGitWorktrees(repo)).map((entry) => entry.branch),
    ["main"],
  );
  await rm(hook);
  const retry = await createWorkspaceGitWorktree(repo, "topic", generateNames);
  assert.equal(retry.branchName, "topic");
  assert.equal(generateNames.mock.calls.length, 0);
});

test("a failed claim preserves ignored hook output and reports the registered path", async () => {
  const { repo, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  await writeFile(join(repo, ".git", "info", "exclude"), "local-data\n");
  await writeFile(
    join(repo, ".git", "hooks", "post-checkout"),
    "#!/bin/sh\necho keep >local-data\nexit 1\n",
    {
      mode: 0o755,
    },
  );
  const error = await createWorkspaceGitWorktree(repo, "topic", generateNames).catch(
    (e: unknown) => e,
  );
  assert.ok(error instanceof Error);
  const retained = (await listGitWorktrees(repo)).find((entry) => entry.branch === "topic");
  assert.ok(retained);
  assert.ok(error.message.includes(retained.path));
  assert.match(error.message, /git worktree remove/u);
  assert.equal(await readFile(join(retained.path, "local-data"), "utf8"), "keep\n");
  assert.equal(generateNames.mock.calls.length, 0);
});

test("a concurrent worktree replacing the reserved directory is never removed", async () => {
  const { repo, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  beforeFirstWorktreeAdd(async (target) => {
    await rename(target, target + "-original");
    await runGit(repo, ["worktree", "add", target, "topic"]);
  });
  await assert.rejects(
    createWorkspaceGitWorktree(repo, "topic", generateNames),
    /git worktree remove/u,
  );
  assert.equal((await listGitWorktrees(repo))[1]?.branch, "topic");
  assert.equal(generateNames.mock.calls.length, 0);
});

test("a failed post-checkout hook that advances HEAD retains its clean worktree", async () => {
  const { repo, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  await writeFile(
    join(repo, ".git", "hooks", "post-checkout"),
    "#!/bin/sh\ngit commit --allow-empty -m Advance\nexit 1\n",
    { mode: 0o755 },
  );
  await assert.rejects(
    createWorkspaceGitWorktree(repo, "topic", generateNames),
    /git worktree remove/u,
  );
  const [main, retained] = await listGitWorktrees(repo);
  assert.equal(retained?.branch, "topic");
  assert.notEqual(retained?.head, main?.head);
});

test("a branch deleted just before add cannot leave a same-named tag checked out", async () => {
  const { repo, generateNames } = await worktreeFixture();
  await runGit(repo, ["branch", "topic"]);
  await runGit(repo, ["tag", "topic"]);
  beforeFirstWorktreeAdd(() => runGit(repo, ["branch", "-d", "topic"]));
  await assert.rejects(createWorkspaceGitWorktree(repo, "topic", generateNames));
  assert.equal(generateNames.mock.calls.length, 0);
  assert.equal((await listGitWorktrees(repo)).length, 1);
});

test("an occupied main branch forks from the local branch tip, not the tag", async () => {
  const { repo, names, generateNames } = await worktreeFixture();
  await runGit(repo, ["tag", "main"]);
  await writeFile(join(repo, "tracked"), "new tip");
  await commitWorkspaceChanges(repo, "Advance main");
  const created = await createWorkspaceGitWorktree(repo, "main", generateNames);
  assert.equal((await readWorktreeContext(created.worktreePath)).branch, names.branchName);
  assert.equal(await readFile(join(created.worktreePath, "tracked"), "utf8"), "new tip");
  assert.equal(generateNames.mock.calls.length, 1);
});

test("a branch released during naming is checked out directly", async () => {
  const { repo, names } = await worktreeFixture();
  const created = await createWorkspaceGitWorktree(repo, "main", async () => {
    await runGit(repo, ["switch", "-c", "other"]);
    return names;
  });
  assert.equal((await readWorktreeContext(created.worktreePath)).branch, "main");
  assert.equal((await readWorktreeContext(repo)).branch, "other");
});

test("a deleted branch cannot fall back to a tag or be interpreted as a Git option", async () => {
  const { repo, names, generateNames } = await worktreeFixture();
  await runGit(repo, ["tag", "main"]);
  await assert.rejects(
    createWorkspaceGitWorktree(repo, "main", async () => {
      await runGit(repo, ["switch", "-c", "other"]);
      await runGit(repo, ["branch", "-d", "main"]);
      return names;
    }),
  );
  await assert.rejects(createWorkspaceGitWorktree(repo, "main", generateNames));
  await assert.rejects(createWorkspaceGitWorktree(repo, "--force", generateNames));
  assert.equal(generateNames.mock.calls.length, 0);
  assert.equal((await listGitWorktrees(repo)).length, 1);
});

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
    const onWorkingTree = vi.fn();
    const untracked = await readWorkspaceGitSnapshot(repoRoot, { onWorkingTree });
    assert.deepEqual(onWorkingTree.mock.calls, [[{ isRepository: true, changes }]]);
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
