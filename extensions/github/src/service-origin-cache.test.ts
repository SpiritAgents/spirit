import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { createGitHubService } from "./service.js";

const createdDirs: string[] = [];

function createTempRepoDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "spirit-github-origin-"));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("service caches git origin resolution by .git/config mtime and invalidates on remote changes", async () => {
  const repoDir = createTempRepoDir();
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/example/first-repo.git"], {
    cwd: repoDir,
    stdio: "ignore",
  });

  const service = createGitHubService({
    token: async () => "test-token",
    status: async () => ({ connected: true, login: "test-user" }),
    clear: async () => {},
  });

  const first = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: repoDir,
    branch: "",
  });
  assert.deepEqual(first.repository, { owner: "example", repo: "first-repo" });

  // Second call hits the mtime cache and returns the same repository.
  const cached = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: repoDir,
    branch: "",
  });
  assert.deepEqual(cached.repository, { owner: "example", repo: "first-repo" });

  // Mutating origin updates .git/config (size and/or mtime) and invalidates the cache.
  execFileSync(
    "git",
    ["remote", "set-url", "origin", "https://github.com/example/second-repo-renamed.git"],
    {
      cwd: repoDir,
      stdio: "ignore",
    },
  );

  const updated = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: repoDir,
    branch: "",
  });
  assert.deepEqual(updated.repository, { owner: "example", repo: "second-repo-renamed" });
});

test("service resolves and invalidates origin cache across git worktree .git files", async () => {
  const repoDir = createTempRepoDir();
  const worktreeDir = createTempRepoDir();
  rmSync(worktreeDir, { recursive: true, force: true });

  execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.invalid"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/example/wt-one.git"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  writeFileSync(path.join(repoDir, "README.md"), "hello\n");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["worktree", "add", "-b", "wt-branch", worktreeDir], {
    cwd: repoDir,
    stdio: "ignore",
  });
  createdDirs.push(worktreeDir);

  const service = createGitHubService({
    token: async () => "test-token",
    status: async () => ({ connected: true, login: "test-user" }),
    clear: async () => {},
  });

  const initial = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: worktreeDir,
    branch: "",
  });
  assert.deepEqual(initial.repository, { owner: "example", repo: "wt-one" });

  execFileSync(
    "git",
    ["remote", "set-url", "origin", "https://github.com/example/wt-two-updated.git"],
    {
      cwd: repoDir,
      stdio: "ignore",
    },
  );

  const updated = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: worktreeDir,
    branch: "",
  });
  assert.deepEqual(updated.repository, { owner: "example", repo: "wt-two-updated" });
});

test("service invalidates origin cache when an intermediate ancestor initializes a nested git repo", async () => {
  const outerRepo = createTempRepoDir();
  const intermediateDir = path.join(outerRepo, "packages");
  const nestedWorkspace = path.join(intermediateDir, "app");
  mkdirSync(nestedWorkspace, { recursive: true });

  execFileSync("git", ["init", "--initial-branch=main"], { cwd: outerRepo, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/example/outer-repo.git"], {
    cwd: outerRepo,
    stdio: "ignore",
  });

  const service = createGitHubService({
    token: async () => "test-token",
    status: async () => ({ connected: true, login: "test-user" }),
    clear: async () => {},
  });

  const initial = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: nestedWorkspace,
    branch: "",
  });
  assert.deepEqual(initial.repository, { owner: "example", repo: "outer-repo" });

  // Initialize a nested git repository in the intermediate ancestor `packages/`.
  execFileSync("git", ["init", "--initial-branch=main"], {
    cwd: intermediateDir,
    stdio: "ignore",
  });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/example/inner-repo.git"], {
    cwd: intermediateDir,
    stdio: "ignore",
  });

  const updated = await service.getGitHubPullRequestForCurrentBranch({
    workspaceRoot: nestedWorkspace,
    branch: "",
  });
  assert.deepEqual(updated.repository, { owner: "example", repo: "inner-repo" });
});
