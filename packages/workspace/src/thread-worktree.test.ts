import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { prepareThreadWorktree } from "./thread-worktree.js";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "worktree-"));
  directories.push(directory);
  const repo = path.join(directory, "repo");
  await mkdir(repo);
  await git(repo, "init", "-b", "main");
  await writeFile(path.join(repo, "tracked.txt"), "base\n");
  await git(repo, "add", "tracked.txt");
  await git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "initial",
  );
  return { repo, input: { task: "Inspect", parentWorkspaceRoot: repo } };
}

it("starts from the parent's exact HEAD without copying dirty files or switching the parent branch", async () => {
  const { repo, input } = await fixture();
  await writeFile(path.join(repo, "tracked.txt"), "dirty\n");
  await writeFile(path.join(repo, "untracked.txt"), "local\n");
  const before = await git(repo, "status", "--porcelain");
  const result = await prepareThreadWorktree(input);
  expect(await git(result.worktreePath, "rev-parse", "HEAD")).toBe(
    await git(repo, "rev-parse", "HEAD"),
  );
  expect(await readFile(path.join(result.worktreePath, "tracked.txt"), "utf8")).toBe("base\n");
  await expect(readFile(path.join(result.worktreePath, "untracked.txt"))).rejects.toThrow();
  expect(await git(repo, "status", "--porcelain")).toBe(before);
  expect(await git(repo, "branch", "--show-current")).toBe("main");
  await result.rollback();
  expect(await git(repo, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe(
    "refs/heads/main",
  );
});

it("supports a linked worktree parent and retains a started workspace", async () => {
  const { repo, input } = await fixture();
  const first = await prepareThreadWorktree(input);
  await git(first.worktreePath, "checkout", "--detach");
  const second = await prepareThreadWorktree({
    ...input,
    parentWorkspaceRoot: first.worktreePath,
  });
  expect(second.worktreePath).not.toBe(first.worktreePath);
  expect(await git(second.worktreePath, "rev-parse", "HEAD")).toBe(
    await git(repo, "rev-parse", "HEAD"),
  );
  second.markStarted();
  await expect(second.rollback()).rejects.toThrow("already in use");
  expect(await readFile(path.join(second.worktreePath, "tracked.txt"), "utf8")).toBe("base\n");
});

it("retains a concurrently modified checkout if preparation is rolled back", async () => {
  const { input } = await fixture();
  const checkout = await prepareThreadWorktree(input);
  const file = path.join(checkout.worktreePath, "untracked.txt");
  await writeFile(file, "keep\n");
  await expect(checkout.rollback()).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("keep\n");
});

it("uses model-generated worktree and branch names and disambiguates collisions", async () => {
  const { repo } = await fixture();
  const calls: Array<{ task: string; baseBranch: string; repoRoot: string }> = [];
  const options = {
    parentWorkspaceRoot: repo,
    generateWorktreeNames: async ({
      task,
      baseBranch,
      repoRoot,
    }: import("./thread-worktree.js").ThreadWorktreeNamingInput) => {
      calls.push({ task, baseBranch, repoRoot });
      return {
        worktreeName: "spirit-audit-auth",
        branchName: "spirit/audit-auth",
      };
    },
  };

  const first = await prepareThreadWorktree({
    task: "Audit authentication flow",
    ...options,
  });
  expect(calls).toEqual([
    {
      task: "Audit authentication flow",
      baseBranch: "main",
      repoRoot: await git(repo, "rev-parse", "--show-toplevel"),
    },
  ]);
  expect(path.basename(first.worktreePath)).toBe("spirit-audit-auth");
  expect(first.branchName).toBe("spirit/audit-auth");

  const second = await prepareThreadWorktree({
    task: "Audit authentication flow again",
    ...options,
  });
  expect(path.basename(second.worktreePath)).toMatch(/^spirit-audit-auth-[a-f0-9]{6}$/);
  expect(second.branchName).toMatch(/^spirit\/audit-auth-[a-f0-9]{6}$/);
  expect(second.worktreePath).not.toBe(first.worktreePath);
});
