import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, onTestFinished, test, vi } from "vitest";

import { createSkillFile } from "@spiritagent/sessions/host/skills";
import { startDaemonHost } from "./daemon-host-harness.js";

const git = vi.hoisted(() => ({
  readPrimaryRepoRoot: vi.fn(),
  readWorkspaceGitSnapshot: vi.fn(),
  createWorkspaceGitWorktree: vi.fn(),
}));

vi.mock("@spiritagent/workspace/git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@spiritagent/workspace/git")>()),
  ...git,
}));

const foregroundGit = {
  isRepository: false,
  branches: [],
  hasChanges: false,
  aheadCount: 0,
  behindCount: 0,
  needsPush: false,
};

beforeEach(() => {
  git.readPrimaryRepoRoot.mockImplementation(async (root: string) => root);
  git.readWorkspaceGitSnapshot.mockResolvedValue(foregroundGit);
});

test("a background turn resolves relative files and skill chips in the target project", async () => {
  const host = await startDaemonHost();
  onTestFinished(() => host.close());
  const otherRoot = path.join(host.root, "other");
  await mkdir(otherRoot);
  const skill = { name: "inspect", rootKind: "workspaceAgents", summary: "Inspect files" } as const;
  await host.service.createSkill({ ...skill, content: "Foreground instructions" });
  await createSkillFile(otherRoot, { ...skill, content: "Background instructions" });
  await writeFile(path.join(host.workspaceRoot, "notes.txt"), "Foreground notes");
  await writeFile(path.join(otherRoot, "notes.txt"), "Background notes");

  const { sessionId } = await host.service.beginSplitPaneSession({ paneId: "remote" });
  await host.service.switchPaneWorkspace({
    sessionId,
    workspaceBinding: "project",
    workspaceRoot: otherRoot,
  });
  const request = {
    text: "Read the notes",
    referencedWorkspaceFilePaths: ["notes.txt"],
    skillChipAliases: ["/inspect"],
  };
  await host.service.submitUserTurn({ ...request, sessionId });
  await host.settle(sessionId);
  await host.service.submitUserTurn(request);
  await host.settle();

  const [background, foreground] = host.rpc("session.submitUserTurn");
  assert.equal(background.params.sessionId, sessionId);
  assert.equal(background.params.explicitWorkspaceFiles[0].content, "Background notes");
  assert.equal(background.params.activeSkills[0].content, "Background instructions");
  assert.equal(foreground.params.sessionId, host.snapshot.activeSession?.sessionId);
  assert.equal(foreground.params.explicitWorkspaceFiles[0].content, "Foreground notes");
  assert.equal(foreground.params.activeSkills[0].content, "Foreground instructions");
});

test("an unbound pane uses user skills even when the foreground opens home as a project", async () => {
  const host = await startDaemonHost();
  onTestFinished(() => host.close());
  vi.stubEnv("HOME", host.workspaceRoot);
  vi.stubEnv("USERPROFILE", host.workspaceRoot);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const skill = { name: "inspect", summary: "Inspect files" };
  await createSkillFile(host.workspaceRoot, { ...skill, rootKind: "user", content: "User skill" });
  await host.service.createSkill({
    ...skill,
    rootKind: "workspaceSpirit",
    content: "Project skill",
  });

  const { sessionId } = await host.service.beginSplitPaneSession({ paneId: "unbound" });
  await host.service.switchPaneWorkspace({ sessionId, workspaceBinding: "none" });
  await host.service.submitUserTurn({ sessionId, text: "Inspect", skillChipAliases: ["/inspect"] });
  await host.settle(sessionId);

  const [turn] = host.rpc("session.submitUserTurn");
  assert.equal(turn.params.activeSkills[0].content, "User skill");
  const projected = await host.page().open(sessionId);
  assert.equal(projected.workspaceRoot, host.workspaceRoot);
  assert.equal(projected.workspaceBinding, "none");
  assert.equal((await host.service.poll()).workspaceBinding, "project");
});

test("worktree naming and first submission stay on the requested pane across a runtime change", async () => {
  const names = { worktreeName: "spirit-task", branchName: "spirit/task" };
  const repo = {
    ...foregroundGit,
    isRepository: true,
    branch: "topic",
    branches: ["topic"],
  };
  const host = await startDaemonHost({
    model: (_request, index) => ({ text: index === 0 ? JSON.stringify(names) : "Done" }),
  });
  onTestFinished(() => host.close());
  const { instance } = await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    requestedSlug: "worktree",
    config: { protocol: "chat-completions", baseUrl: "https://worktree.invalid/v1" },
    credentialChannels: { apiKey: { value: "fixture-key" } },
    manualModels: [{ name: "next-model" }],
    setActiveModel: false,
    skipTestConnection: true,
    primeCatalog: false,
  });
  assert.notEqual(instance.id, host.snapshot.config.activeModel.providerId);
  const source = path.join(host.root, "source");
  const worktree = path.join(host.root, "worktree");
  await Promise.all([mkdir(source), mkdir(worktree)]);
  git.readWorkspaceGitSnapshot.mockImplementation(async (root: string) =>
    root === source
      ? repo
      : root === worktree
        ? { ...repo, isWorktreeSession: true, branch: names.branchName }
        : foregroundGit,
  );
  git.createWorkspaceGitWorktree.mockImplementationOnce(
    async (repoRoot, baseBranch, generateNames) => {
      assert.equal(repoRoot, source);
      assert.equal(baseBranch, repo.branch);
      assert.deepEqual(await generateNames(), names);
      return { worktreePath: worktree, branchName: names.branchName };
    },
  );

  const { sessionId } = await host.service.beginSplitPaneSession({ paneId: "remote" });
  await host.service.switchPaneWorkspace({
    sessionId,
    workspaceBinding: "project",
    workspaceRoot: source,
  });
  const modelRef = { providerId: instance.id, name: "next-model" };
  await host.service.switchPaneModel({ sessionId, modelRef });
  await host.service.setPaneWorkLocation({ sessionId, workLocation: "worktree" });
  host.bundle(sessionId).scopedGit = { ...repo, revision: 1 };
  const since = host.rpcCalls.length;
  await host.turn("Use a worktree", sessionId);

  assert.deepEqual(
    host.rpc("session.generateWorktreeNames", since).map(({ params }) => params),
    [{ sessionId, repoRoot: source, baseBranch: repo.branch, task: "Use a worktree" }],
  );
  assert.deepEqual(
    host.rpc("session.submitUserTurn", since).map(({ params }) => params.sessionId),
    [sessionId],
  );
  assert.deepEqual(
    host.modelRequests.map((request) => request.model),
    [modelRef.name, modelRef.name],
  );
  assert.deepEqual(
    host.modelRequestUrls.map((url) => new URL(url).hostname),
    ["worktree.invalid", "worktree.invalid"],
  );
  git.readWorkspaceGitSnapshot.mockResolvedValueOnce({
    ...repo,
    branch: "main",
    branches: ["main"],
    hasChanges: true,
  });
  await host.service.refreshGitSnapshot();
  const target = await host.page().open(sessionId);
  assert.equal(target.activeSession?.sessionId, sessionId);
  assert.equal(target.workspaceRoot, worktree);
  assert.equal(target.workspaceBinding, "project");
  assert.equal(target.git.branch, names.branchName);
  assert.equal(target.git.isWorktreeSession, true);
  assert.equal(target.workspaceContentInvalidation, undefined);

  const snapshot = await host.service.poll();
  assert.equal(snapshot.workspaceRoot, host.workspaceRoot);
  assert.equal(snapshot.workspaceBinding, host.snapshot.workspaceBinding);
  assert.equal(snapshot.git.branch, "main");
  assert.equal(snapshot.workspaceContentInvalidation?.reason, "git-working-tree");
  assert.equal(snapshot.activeSession?.sessionId, host.snapshot.activeSession?.sessionId);
  assert.deepEqual(snapshot.config.activeModel, host.snapshot.config.activeModel);
  assert.equal(snapshot.conversation.messages.length, 0);
  assert.equal(snapshot.paneSessions?.[sessionId]?.workspaceRoot, worktree);
  assert.equal(snapshot.paneSessions?.[sessionId]?.conversation.messages.at(-1)?.content, "Done");
});
