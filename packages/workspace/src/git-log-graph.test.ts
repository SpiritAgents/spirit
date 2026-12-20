import { test } from "vitest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  type GitCommitRecord,
  layoutGitCommitGraph,
  mergeGitLogCommitPages,
  orderCommitsForGraph,
  readGitCommitHistory,
} from "./git-log-graph.js";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd, windowsHide: true });
}

function commit(oid: string, ...parents: string[]): GitCommitRecord {
  return { oid, parents, subject: "", author: "", authoredAt: "", refs: [] };
}

test("layoutGitCommitGraph omits lanes for parents outside the loaded commit window", () => {
  const rows = layoutGitCommitGraph([
    commit("merge", "main-tip", "feature-missing"),
    commit("main-tip", "base"),
    commit("base"),
  ]);
  assert.deepEqual(rows[0]?.mergeLanes, []);
  assert.deepEqual(rows[0]?.passingLanes, []);
});

test("layoutGitCommitGraph prunes stale passing lanes after interleaved walk", () => {
  const rows = layoutGitCommitGraph([
    commit("merge", "main-tip", "feat-tip"),
    commit("feat-tip", "base"),
    commit("stray-main", "base"),
    commit("main-tip", "base"),
    commit("base"),
  ]);
  assert.ok(rows.every((row) => row.passingLanes.length <= 2));
  assert.deepEqual(rows.at(-1)?.passingLanes, []);
});

test("history follows HEAD through merges and deduplicates overlapping pages", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "spirit-domain-git-graph-"));
  try {
    await runGit(repoRoot, ["init", "-b", "main"]);
    await runGit(repoRoot, ["config", "user.email", "test@example.com"]);
    await runGit(repoRoot, ["config", "user.name", "Spirit Test"]);
    await writeFile(join(repoRoot, "README.md"), "base\n");
    await runGit(repoRoot, ["add", "README.md"]);
    await runGit(repoRoot, ["commit", "-m", "init"]);

    await runGit(repoRoot, ["checkout", "-b", "feature"]);
    await writeFile(join(repoRoot, "feature.txt"), "feature\n");
    await runGit(repoRoot, ["add", "feature.txt"]);
    await runGit(repoRoot, ["commit", "-m", "feature commit"]);

    await runGit(repoRoot, ["checkout", "main"]);
    await writeFile(join(repoRoot, "main.txt"), "main\n");
    await runGit(repoRoot, ["add", "main.txt"]);
    await runGit(repoRoot, ["commit", "-m", "main commit"]);

    await runGit(repoRoot, ["merge", "feature", "-m", "merge feature"]);

    const { stdout: auxiliaryCommitOutput } = await execFileAsync(
      "git",
      ["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "tool checkpoint"],
      {
        cwd: repoRoot,
        windowsHide: true,
      },
    );
    const auxiliaryCommit = auxiliaryCommitOutput.trim();
    await runGit(repoRoot, ["update-ref", "refs/tooling/checkpoints/example", auxiliaryCommit]);

    const history = await readGitCommitHistory(repoRoot, { maxCount: 50 });
    assert.equal(history.isRepository, true);
    assert.equal(history.hasMore, false);
    const subjects = history.rows.map((row) => row.commit.subject);
    assert.equal(subjects.length, 4);
    assert.deepEqual(
      subjects.filter((subject) => subject !== "init"),
      ["merge feature", "feature commit", "main commit"],
    );
    assert.ok(!history.logCommits.some((commit) => commit.oid === auxiliaryCommit));
    const page = await readGitCommitHistory(repoRoot, { maxCount: 2, skip: 0 });
    assert.equal(page.logCommits.length, 2);
    assert.equal(page.hasMore, true);
    const page2 = await readGitCommitHistory(repoRoot, { maxCount: 3, skip: 1 });
    assert.deepEqual(mergeGitLogCommitPages(page.logCommits, page2.logCommits), history.logCommits);

    // Reject .git metadata directories as non-working-tree paths.
    const dotGitHistory = await readGitCommitHistory(join(repoRoot, ".git"), { maxCount: 10 });
    assert.equal(dotGitHistory.isRepository, false);

    // Reject a nested bare repo and its subdirectories, while allowing normal dirs with HEAD + objects/.
    const nestedBare = join(repoRoot, "nested.git");
    await mkdir(nestedBare, { recursive: true });
    await runGit(nestedBare, ["init", "--bare"]);
    assert.equal((await readGitCommitHistory(nestedBare, { maxCount: 10 })).isRepository, false);
    assert.equal(
      (await readGitCommitHistory(join(nestedBare, "refs"), { maxCount: 10 })).isRepository,
      false,
    );

    const normalSubdir = join(repoRoot, "app");
    await mkdir(join(normalSubdir, "objects"), { recursive: true });
    await writeFile(join(normalSubdir, "HEAD"), "not a git head\n");
    assert.equal((await readGitCommitHistory(normalSubdir, { maxCount: 10 })).isRepository, true);
  } finally {
    await rm(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("readGitCommitHistory returns non-repository for bare repos and non-git directories", async () => {
  const bareRoot = await mkdtemp(join(tmpdir(), "spirit-domain-git-bare-"));
  const plainDir = await mkdtemp(join(tmpdir(), "spirit-domain-git-plain-"));
  try {
    await runGit(bareRoot, ["init", "--bare"]);
    const bareHistory = await readGitCommitHistory(bareRoot, { maxCount: 10 });
    assert.equal(bareHistory.isRepository, false);

    const plainHistory = await readGitCommitHistory(plainDir, { maxCount: 10 });
    assert.equal(plainHistory.isRepository, false);
  } finally {
    await rm(bareRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await rm(plainDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("orderCommitsForGraph visits merged side branches once and preserves topological order", () => {
  // Two feature branches forked from the same base and merged sequentially into main.
  const commits: GitCommitRecord[] = [
    commit("merge2", "merge1", "feat2"),
    commit("feat2", "base"),
    commit("merge1", "main1", "feat1"),
    commit("feat1", "base"),
    commit("main1", "base"),
    commit("base", "root"),
    commit("root"),
  ];
  const ordered = orderCommitsForGraph(commits);
  assert.deepEqual(
    ordered.map((entry) => entry.oid),
    ["merge2", "feat2", "base", "root", "merge1", "feat1", "main1"],
  );
});
