import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { createLlmMessageContentFromText } from "@spiritagent/agent-core";
import { createHostAutomationStore } from "@spiritagent/automations";
import { createSessionId } from "@spiritagent/sessions/session-id";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { BackgroundSessions } from "../src/background-sessions.js";
import { ExtensionHostBridge } from "../src/extension-host-bridge.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";
import { HostService } from "../src/host-service.js";
import type {
  SessionLifecycleEvent,
  SessionLifecycleListener,
  SessionManager,
} from "../src/session-manager.js";

const tempDirs: string[] = [];

function freshDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const runtimes: DaemonExtensionRuntime[] = [];

function automationHost(dataDir: string, manager: SessionManager) {
  const extensionRuntime = new DaemonExtensionRuntime({ spiritDataDir: dataDir });
  runtimes.push(extensionRuntime);
  const extensionHostBridge = new ExtensionHostBridge();
  extensionHostBridge.setDomainHost({
    storage: { getDataDirectory: () => dataDir },
    background: new BackgroundSessions({
      sessions: manager,
      exists: () => false,
      release: (id) => manager.closeSession(id),
      keepAlive: () => () => {},
      changed: () => {},
    }),
  });
  return new HostService(dataDir, manager, undefined, { extensionRuntime, extensionHostBridge });
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface StubSessionHarness {
  manager: SessionManager;
  closedSessions: string[];
  approvalReplies: Array<{ sessionId: string; decision: unknown; requestId?: string }>;
  questionReplies: Array<{ sessionId: string; result: unknown; requestId?: string }>;
  emitLifecycle: (sessionId: string, event: SessionLifecycleEvent) => void;
}

function createStubSessionHarness(overrides?: Partial<SessionManager>): StubSessionHarness {
  const listenersBySession = new Map<string, Set<SessionLifecycleListener>>();
  const closedSessions: string[] = [];
  const approvalReplies: Array<{ sessionId: string; decision: unknown; requestId?: string }> = [];
  const questionReplies: Array<{ sessionId: string; result: unknown; requestId?: string }> = [];

  const emitLifecycle = (sessionId: string, event: SessionLifecycleEvent): void => {
    const listeners = listenersBySession.get(sessionId);
    if (!listeners) {
      return;
    }
    for (const listener of Array.from(listeners)) {
      listener(event);
    }
  };

  const manager = {
    createSession: async (params: { sessionId?: string }) => ({
      sessionId: params.sessionId ?? "sess_test",
    }),
    runSessionStart: async () => {},
    abort: async () => {},
    submitUserTurn: async () => ({ accepted: true }),
    closeSession: async (sessionId: string) => {
      closedSessions.push(sessionId);
      emitLifecycle(sessionId, { kind: "closed" });
      listenersBySession.delete(sessionId);
    },
    replyPendingApproval: async (sessionId: string, decision: unknown, requestId?: string) => {
      approvalReplies.push({
        sessionId,
        decision,
        ...(requestId !== undefined ? { requestId } : {}),
      });
    },
    replyPendingQuestions: async (sessionId: string, result: unknown, requestId?: string) => {
      questionReplies.push({
        sessionId,
        result,
        ...(requestId !== undefined ? { requestId } : {}),
      });
    },
    watchSessionLifecycle: (sessionId: string, listener: SessionLifecycleListener) => {
      let set = listenersBySession.get(sessionId);
      if (!set) {
        set = new Set();
        listenersBySession.set(sessionId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    ...overrides,
  } as unknown as SessionManager;

  return { manager, closedSessions, approvalReplies, questionReplies, emitLifecycle };
}

function createStubSessionManager(overrides?: Partial<SessionManager>): SessionManager {
  return createStubSessionHarness(overrides).manager;
}

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for condition.");
}

describe("HostService parity RPCs", () => {
  it("lists, toggles, and runs automations through SessionManager", async () => {
    const dataDir = freshDir("spirit-auto-data-");
    const workspaceRoot = freshDir("spirit-auto-ws-");
    const store = createHostAutomationStore(dataDir);
    const created = await store.create({
      title: "Morning Digest",
      overview: "Summarize open pull requests",
      trigger: { kind: "time", schedule: { kind: "daily", hour: 9, minute: 0 } },
      workspaceRoot,
      modelRef: { providerId: "openai", name: "gpt-4o-mini" },
      approvalLevel: "default",
      enabled: true,
    });

    const submitted: Array<{ sessionId: string; text: string }> = [];
    const createdSessions: Array<{ sessionKind?: string; origin?: unknown }> = [];
    const harness = createStubSessionHarness({
      createSession: (async (params: {
        sessionId?: string;
        sessionKind?: string;
        origin?: unknown;
      }) => {
        createdSessions.push({
          ...(params.sessionKind !== undefined ? { sessionKind: params.sessionKind } : {}),
          ...(params.origin !== undefined ? { origin: params.origin } : {}),
        });
        return { sessionId: params.sessionId ?? "sess_auto" };
      }) as unknown as SessionManager["createSession"],
      submitUserTurn: (async (sessionId: string, params: { text: string }) => {
        submitted.push({ sessionId, text: params.text });
        return { accepted: true };
      }) as unknown as SessionManager["submitUserTurn"],
    });
    const host = automationHost(dataDir, harness.manager);

    const listed = (await host.handle("host.listAutomations", {})) as {
      items: Array<{ id: string; title: string; enabled: boolean }>;
    };
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.id, created.id);
    assert.equal(listed.items[0]?.enabled, true);

    // Toggle by unambiguous title (case-insensitive)
    const toggled = (await host.handle("host.toggleAutomation", {
      id: "morning digest",
    })) as { id: string; enabled: boolean };
    assert.equal(toggled.id, created.id);
    assert.equal(toggled.enabled, false);

    // Run by ID prefix
    const runResult = (await host.handle("host.runAutomation", {
      id: created.id.slice(0, 8),
    })) as { automationId: string; runId: string; sessionId: string; status: string };
    assert.equal(runResult.automationId, created.id);
    assert.equal(runResult.status, "running");
    assert.equal(createdSessions.length, 1);
    assert.equal(createdSessions[0]?.sessionKind, "automation");
    assert.equal(submitted.length, 1);
    assert.ok(submitted[0]?.text.includes("Summarize open pull requests"));

    // Manual runs must not shift scheduled cron baseline (lastFiredAtUnixMs)
    const midState = await store.get(created.id);
    assert.equal(midState?.definition.lastFiredAtUnixMs, undefined);

    // Concurrent second run is rejected while active
    await assert.rejects(
      () => host.handle("host.runAutomation", { id: created.id }),
      /already has an active run/,
    );

    // Settling the turn marks the run completed, closes the temporary session, and allows re-running
    harness.emitLifecycle(runResult.sessionId, {
      kind: "turn-finished",
      stopReason: "completed",
      result: { kind: "completed", assistantText: "Digest ready", toolExecutions: [] },
    });
    await waitForCondition(async () => {
      const file = await store.get(created.id);
      return file?.runs.find((run) => run.id === runResult.runId)?.status === "completed";
    });
    const completedFile = await store.get(created.id);
    const completedRun = completedFile?.runs.find((run) => run.id === runResult.runId);
    assert.equal(completedRun?.status, "completed");
    assert.ok(typeof completedRun?.completedAtUnixMs === "number");
    assert.deepEqual(harness.closedSessions, [runResult.sessionId]);

    // Subsequent run now succeeds
    const secondRun = (await host.handle("host.runAutomation", {
      id: created.id,
    })) as { runId: string; sessionId: string; status: string };
    assert.equal(secondRun.status, "running");
    assert.notEqual(secondRun.runId, runResult.runId);

    // Non-bypass approval blocks the run and closes the session
    harness.emitLifecycle(secondRun.sessionId, {
      kind: "approval-requested",
      requestId: "req-1",
    });
    await waitForCondition(async () => {
      const file = await store.get(created.id);
      return file?.runs.find((run) => run.id === secondRun.runId)?.status === "blocked";
    });
    assert.equal(harness.closedSessions.includes(secondRun.sessionId), true);
  });

  it("closes automation session and marks run failed when submitUserTurn throws", async () => {
    const dataDir = freshDir("spirit-auto-fail-data-");
    const workspaceRoot = freshDir("spirit-auto-fail-ws-");
    const store = createHostAutomationStore(dataDir);
    const created = await store.create({
      title: "Nightly Audit",
      overview: "Inspect build health",
      trigger: { kind: "time", schedule: { kind: "daily", hour: 2, minute: 0 } },
      workspaceRoot,
      modelRef: { providerId: "local", name: "model-a" },
      approvalLevel: "default",
      enabled: true,
    });

    const harness = createStubSessionHarness({
      submitUserTurn: (async () => {
        throw new Error("provider unavailable");
      }) as unknown as SessionManager["submitUserTurn"],
    });
    const host = automationHost(dataDir, harness.manager);

    await assert.rejects(
      () => host.handle("host.runAutomation", { id: created.id }),
      /provider unavailable/,
    );

    assert.equal(harness.closedSessions.length, 1);
    const file = await store.get(created.id);
    assert.equal(file?.runs.length, 1);
    assert.equal(file?.runs[0]?.status, "failed");
    assert.equal(file?.runs[0]?.error, "provider unavailable");
    assert.ok(typeof file?.runs[0]?.completedAtUnixMs === "number");
  });

  it("auto-continues approvals and questions for bypass-approval automations", async () => {
    const dataDir = freshDir("spirit-auto-bypass-data-");
    const workspaceRoot = freshDir("spirit-auto-bypass-ws-");
    const store = createHostAutomationStore(dataDir);
    const created = await store.create({
      title: "Bypass Job",
      overview: "Run unattended check",
      trigger: { kind: "time", schedule: { kind: "daily", hour: 3, minute: 0 } },
      workspaceRoot,
      modelRef: { providerId: "local", name: "model-b" },
      approvalLevel: "bypass-approval",
      enabled: true,
    });

    const harness = createStubSessionHarness();
    const host = automationHost(dataDir, harness.manager);
    const run = (await host.handle("host.runAutomation", { id: created.id })) as {
      runId: string;
      sessionId: string;
    };

    harness.emitLifecycle(run.sessionId, { kind: "approval-requested", requestId: "app-1" });
    harness.emitLifecycle(run.sessionId, { kind: "questions-requested", requestId: "q-1" });
    assert.equal(harness.approvalReplies.length, 1);
    assert.deepEqual(harness.approvalReplies[0], {
      sessionId: run.sessionId,
      decision: { kind: "allow" },
      requestId: "app-1",
    });
    assert.equal(harness.questionReplies.length, 1);
    assert.deepEqual(harness.questionReplies[0], {
      sessionId: run.sessionId,
      result: { status: "skipped" },
      requestId: "q-1",
    });
    assert.equal(harness.closedSessions.length, 0);

    harness.emitLifecycle(run.sessionId, {
      kind: "turn-finished",
      stopReason: "completed",
      result: { kind: "completed", assistantText: "ok", toolExecutions: [] },
    });
    await waitForCondition(async () => {
      const file = await store.get(created.id);
      return file?.runs[0]?.status === "completed";
    });
    assert.deepEqual(harness.closedSessions, [run.sessionId]);
  });

  it("rejects path traversal selectors in automation lookup", async () => {
    const dataDir = freshDir("spirit-auto-traversal-data-");
    const workspaceRoot = freshDir("spirit-auto-traversal-ws-");
    // Place a JSON file outside automations/ that looks like an automation file
    writeFileSync(
      path.join(dataDir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        definition: {
          id: "../config",
          title: "Escaped Config",
          overview: "Should never load",
          trigger: { kind: "time", schedule: { kind: "daily", hour: 1, minute: 0 } },
          workspaceRoot,
          modelRef: { providerId: "local", name: "model-a" },
          approvalLevel: "default",
          enabled: true,
          createdAtUnixMs: 1,
          updatedAtUnixMs: 1,
        },
        state: {},
        runs: [],
      }),
    );

    const host = automationHost(dataDir, createStubSessionManager());
    await assert.rejects(
      () => host.handle("host.toggleAutomation", { id: "../config" }),
      /Automation not found/,
    );
    await assert.rejects(
      () => host.handle("host.runAutomation", { id: "../config" }),
      /Automation not found/,
    );
  });

  it("lists and executes user-scoped workspace tasks via host RPCs", async () => {
    const dataDir = freshDir("spirit-task-data-");
    const workspaceRoot = freshDir("spirit-task-ws-");
    writeFileSync(
      path.join(dataDir, "tasks.json"),
      JSON.stringify({
        schemaVersion: 1,
        tasks: [
          {
            label: "Echo Greeting",
            type: "shell",
            command: "echo spirit-task-ok",
            detail: "Print a verification token",
          },
        ],
      }),
    );

    const host = new HostService(dataDir, createStubSessionManager());
    const listed = (await host.handle("host.listWorkspaceTasks", { workspaceRoot })) as {
      trustStatus: string;
      items: Array<{ key: string; label: string; commandPreview: string }>;
    };
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.label, "Echo Greeting");
    assert.ok(listed.items[0]?.commandPreview.includes("spirit-task-ok"));

    const result = (await host.handle("host.runWorkspaceTask", {
      workspaceRoot,
      task: "Echo Greeting",
    })) as { exitCode: number | null; stdout: string; timedOut: boolean };
    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.ok(result.stdout.includes("spirit-task-ok"));
  });

  it("reports git status and worktrees for repositories and non-repositories", async () => {
    const dataDir = freshDir("spirit-git-data-");
    const nonRepo = freshDir("spirit-non-repo-");
    const repoRoot = freshDir("spirit-git-repo-");
    const host = new HostService(dataDir, createStubSessionManager());

    const notARepo = (await host.handle("host.gitStatus", {
      workspaceRoot: nonRepo,
    })) as { isRepository: boolean };
    assert.equal(notARepo.isRepository, false);

    const notARepoWorktrees = (await host.handle("host.gitWorktrees", {
      workspaceRoot: nonRepo,
    })) as { isRepository: boolean; worktrees: unknown[] };
    assert.equal(notARepoWorktrees.isRepository, false);
    assert.deepEqual(notARepoWorktrees.worktrees, []);

    execFileSync("git", ["init", "-b", "main"], { cwd: repoRoot, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@spirit.local"], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "user.name", "Spirit Test"], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    writeFileSync(path.join(repoRoot, "README.md"), "# test\n");
    execFileSync("git", ["add", "README.md"], { cwd: repoRoot, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repoRoot, stdio: "ignore" });
    mkdirSync(path.join(repoRoot, "src"), { recursive: true });
    writeFileSync(path.join(repoRoot, "src", "note.txt"), "dirty\n");

    const status = (await host.handle("host.gitStatus", {
      workspaceRoot: repoRoot,
    })) as {
      isRepository: boolean;
      branch?: string;
      hasChanges: boolean;
      changes: Array<{ path: string; code: string }>;
    };
    assert.equal(status.isRepository, true);
    assert.equal(status.branch, "main");
    assert.equal(status.hasChanges, true);
    const noteChange = status.changes.find((c) => c.path.includes("note.txt"));
    assert.ok(noteChange);
    assert.equal(noteChange.code, "??");

    const linkedDir = path.join(freshDir("spirit-git-linked-"), "wt");
    execFileSync("git", ["worktree", "add", "-b", "feat-wt", linkedDir], {
      cwd: repoRoot,
      stdio: "ignore",
    });

    const worktrees = (await host.handle("host.gitWorktrees", {
      workspaceRoot: repoRoot,
    })) as {
      isRepository: boolean;
      worktrees: Array<{ path: string; branch?: string; isMain: boolean; isBare: boolean }>;
    };
    assert.equal(worktrees.isRepository, true);
    assert.equal(worktrees.worktrees.length, 2);
    const mainWt = worktrees.worktrees.find((wt) => wt.branch === "main");
    const linkedWt = worktrees.worktrees.find((wt) => wt.branch === "feat-wt");
    assert.ok(mainWt);
    assert.equal(mainWt.isMain, true);
    assert.equal(mainWt.isBare, false);
    assert.ok(linkedWt);
    assert.equal(linkedWt.isMain, false);
    assert.equal(linkedWt.isBare, false);

    // Verify linked worktree gitStatus reports worktree metadata and line delta accurately.
    writeFileSync(path.join(linkedDir, "README.md"), "# test\nupdated\n");
    const linkedStatus = (await host.handle("host.gitStatus", {
      workspaceRoot: linkedDir,
    })) as {
      isRepository: boolean;
      branch?: string;
      hasChanges: boolean;
      isWorktree: boolean;
      worktreeName?: string;
      primaryRepoRoot?: string;
      workingTreeLineDelta?: { added: number; removed: number };
      changes: Array<{ path: string; code: string }>;
    };
    assert.equal(linkedStatus.isRepository, true);
    assert.equal(linkedStatus.branch, "feat-wt");
    assert.equal(linkedStatus.hasChanges, true);
    assert.equal(linkedStatus.isWorktree, true);
    assert.equal(linkedStatus.worktreeName, "wt");
    assert.ok(linkedStatus.primaryRepoRoot);
    assert.deepEqual(linkedStatus.workingTreeLineDelta, { added: 1, removed: 0 });
    assert.ok(linkedStatus.changes.some((c) => c.path === "README.md" && c.code === "M"));

    // Inside .git directory must report as non-repository for both status and worktrees.
    const dotGitStatus = (await host.handle("host.gitStatus", {
      workspaceRoot: path.join(repoRoot, ".git"),
    })) as { isRepository: boolean };
    const dotGitWorktrees = (await host.handle("host.gitWorktrees", {
      workspaceRoot: path.join(repoRoot, ".git"),
    })) as { isRepository: boolean; worktrees: unknown[] };
    assert.equal(dotGitStatus.isRepository, false);
    assert.equal(dotGitWorktrees.isRepository, false);
    assert.deepEqual(dotGitWorktrees.worktrees, []);

    // Bare repository must report as non-repository for both status and worktrees.
    const bareRepo = freshDir("spirit-git-bare-");
    execFileSync("git", ["init", "--bare"], { cwd: bareRepo, stdio: "ignore" });
    const bareStatus = (await host.handle("host.gitStatus", {
      workspaceRoot: bareRepo,
    })) as { isRepository: boolean };
    const bareWorktrees = (await host.handle("host.gitWorktrees", {
      workspaceRoot: bareRepo,
    })) as { isRepository: boolean; worktrees: unknown[] };
    assert.equal(bareStatus.isRepository, false);
    assert.equal(bareWorktrees.isRepository, false);
    assert.deepEqual(bareWorktrees.worktrees, []);
  });

  it("projects backgroundTaskNotifications in session.loadStored when timeline is empty", async () => {
    const dataDir = freshDir("spirit-stored-bg-data-");
    const workspaceRoot = freshDir("spirit-stored-bg-ws-");
    const sessionStore = openSessionStore(dataDir);
    const sessionId = createSessionId();
    const noticeContent = "Background task completed.\ntask_id: bg-stored-1";

    sessionStore.createSession({
      id: sessionId,
      workspaceRoot,
      title: "Stored BG Test",
    });
    sessionStore.saveArchive(sessionId, {
      messages: [],
      assistantAux: [],
      llmHistory: [{ role: "user", content: createLlmMessageContentFromText(noticeContent) }],
      backgroundTaskNotifications: [
        {
          task: {
            version: 1,
            id: "bg-stored-1",
            runtimeId: "main",
            toolCallId: "exec-stored-1",
            kind: "execute",
            input: "console.log('done')",
            argumentsJson: JSON.stringify({ code: "console.log('done')" }),
            owner: { id: "owner-1", pid: 1 },
            ownerSessionId: sessionId,
            status: "completed",
            background: true,
            outputPath: path.join(workspaceRoot, "bg.log"),
            startedAtUnixMs: 1000,
            updatedAtUnixMs: 2000,
            elapsedMs: 1000,
            terminalEventId: "evt-stored-1",
          },
          content: noticeContent,
          restored: false,
          output: { text: "done", truncated: false },
        },
      ],
    });
    sessionStore.updateSession(sessionId, { initialized: true });

    const host = new HostService(dataDir, createStubSessionManager());
    const doc = (await host.handle("session.loadStored", { sessionId })) as {
      projectedMessages: Array<{
        role: string;
        tool?: { toolCallId?: string; toolName?: string; phase?: string };
      }>;
    };

    assert.equal(doc.projectedMessages.length, 1);
    assert.equal(doc.projectedMessages[0]?.role, "assistant");
    assert.equal(doc.projectedMessages[0]?.tool?.toolCallId, "task-notice:evt-stored-1");
    assert.equal(doc.projectedMessages[0]?.tool?.toolName, "execute");
    assert.equal(doc.projectedMessages[0]?.tool?.phase, "succeeded");
  });
});
