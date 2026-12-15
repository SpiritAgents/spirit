import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  canonicalizeWorkspaceRoot,
  clearWorkspaceCapabilityTrustSessionForTests,
  loadWorkspaceCapabilityTrustStore,
} from "@spiritagent/config/workspace-trust";
import { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import { setSpiritDataDirOverride } from "@spiritagent/sessions/host/storage";
import { evaluateWorkspaceTasksTrustGate, loadTaskFiles } from "@spiritagent/tasks";

// The trust integration drives a real DesktopHostService with a hand-set workspaceRoot;
// the override must land before the service module is imported (its singleton captures
// spiritDataDir at construction), hence the dynamic import inside the helper.
async function withService(
  run: (ctx: { service: any; workspaceRoot: string; spiritDataDir: string }) => Promise<void>,
) {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-tasks-chain-ws-"));
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-tasks-chain-data-"));
  setSpiritDataDirOverride(spiritDataDir);
  clearWorkspaceCapabilityTrustSessionForTests();
  const { DesktopHostService } = await import("../src/host/service.js");
  const service = new DesktopHostService();
  (service as any).state = { workspaceRoot };
  try {
    await run({ service, workspaceRoot, spiritDataDir });
  } finally {
    setSpiritDataDirOverride(undefined);
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(spiritDataDir, { recursive: true, force: true });
  }
}

async function writeSpiritTasks(workspaceRoot: string, command: string) {
  const filePath = path.join(workspaceRoot, ".spirit", "tasks.json");
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(
    filePath,
    JSON.stringify({ schemaVersion: 1, tasks: [{ label: "ws-task", command }] }),
    "utf8",
  );
}

async function flushPromptQueue() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test("full chain: edit -> gate re-evaluates -> prompt enqueued -> allow -> menu push", async () => {
  await withService(async ({ service, workspaceRoot, spiritDataDir }) => {
    const pushed: any[] = [];
    service.subscribeTasksUpdates((items: any) => pushed.push(items));
    await writeSpiritTasks(workspaceRoot, "make");

    await service.refreshTasksFromDisk();
    await flushPromptQueue();
    // Gated: the pushed menu is empty and a prompt is pending with the task listed.
    assert.deepEqual(pushed.at(-1), []);
    const pending = service.controllers.conversation.pendingWorkspaceCapabilityTrustState;
    assert.ok(pending);
    assert.equal(pending.hooks.length, 0);
    assert.equal(pending.tasks.items.length, 1);
    assert.equal(pending.tasks.items[0].label, "ws-task");

    await service.controllers.automationsTasks.applyTasksCapabilityTrustDecision(
      { workspaceRoot, contentHash: pending.tasks.contentHash },
      "alwaysTrust",
    );
    assert.deepEqual(
      pushed.at(-1).map((item: any) => item.label),
      ["ws-task"],
    );

    const store = await loadWorkspaceCapabilityTrustStore(spiritDataDir);
    assert.deepEqual(
      store.tasks?.map((entry) => entry.contentHash),
      [pending.tasks.contentHash],
    );
  });
});

test("deny chain: no re-prompt for the same hash, re-prompt after edit, allow reveals", async () => {
  await withService(async ({ service, workspaceRoot, spiritDataDir }) => {
    const pushed: any[] = [];
    service.subscribeTasksUpdates((items: any) => pushed.push(items));
    await writeSpiritTasks(workspaceRoot, "make");

    await service.refreshTasksFromDisk();
    await flushPromptQueue();
    const pending = service.controllers.conversation.pendingWorkspaceCapabilityTrustState;
    assert.ok(pending);

    // Answer through the queue exactly like replyWorkspaceCapabilityTrust does, then drop
    // the pending request (that clearing lives in the reply command).
    await service.controllers.conversation.tasksTrustPromptQueue.handleReply(
      "deny",
      service.controllers.conversation.pendingWorkspaceCapabilityTrustState,
    );
    service.controllers.conversation.pendingWorkspaceCapabilityTrustState = undefined;
    assert.deepEqual(pushed.at(-1), []);
    assert.deepEqual((await loadWorkspaceCapabilityTrustStore(spiritDataDir)).tasks, []);

    // Same content: the deny hash is remembered and no new prompt is enqueued.
    await service.refreshTasksFromDisk();
    await flushPromptQueue();
    assert.equal(service.controllers.conversation.pendingWorkspaceCapabilityTrustState, undefined);

    // Content change: the gate re-prompts.
    await writeSpiritTasks(workspaceRoot, "make all");
    await service.refreshTasksFromDisk();
    await flushPromptQueue();
    const reprompt = service.controllers.conversation.pendingWorkspaceCapabilityTrustState;
    assert.ok(reprompt);
    assert.notEqual(reprompt.tasks.contentHash, pending.tasks.contentHash);

    await service.controllers.conversation.tasksTrustPromptQueue.handleReply(
      "allowOnce",
      service.controllers.conversation.pendingWorkspaceCapabilityTrustState,
    );
    service.controllers.conversation.pendingWorkspaceCapabilityTrustState = undefined;
    assert.deepEqual(
      pushed.at(-1).map((item: any) => item.label),
      ["ws-task"],
    );
    // allowOnce persists nothing.
    assert.deepEqual((await loadWorkspaceCapabilityTrustStore(spiritDataDir)).tasks, []);
  });
});

test("merged prompt: one reply applies the tasks decision while the hooks section stays", async () => {
  await withService(async ({ service, workspaceRoot, spiritDataDir }) => {
    await writeSpiritTasks(workspaceRoot, "make");
    const root = canonicalizeWorkspaceRoot(workspaceRoot);

    // A hooks prompt for the same root is already open.
    service.controllers.conversation.pendingWorkspaceCapabilityTrustState = {
      workspaceRoot: root,
      contentHash: "hooks-hash",
      hashChanged: false,
      hooks: [
        {
          event: "sessionStart",
          command: "hooks/x.sh",
          resolvedPath: path.join(workspaceRoot, ".spirit", "hooks", "x.sh"),
        },
      ],
    };

    await service.controllers.automationsTasks.evaluateWorkspaceTasksTrust("test");
    const pending = service.controllers.conversation.pendingWorkspaceCapabilityTrustState;
    assert.equal(pending.hooks.length, 1);
    assert.equal(pending.tasks.items.length, 1);
    assert.equal(pending.tasks.items[0].label, "ws-task");

    await service.controllers.conversation.tasksTrustPromptQueue.handleReply(
      "alwaysTrust",
      service.controllers.conversation.pendingWorkspaceCapabilityTrustState,
    );
    const store = await loadWorkspaceCapabilityTrustStore(spiritDataDir);
    assert.deepEqual(
      store.tasks?.map((entry) => entry.contentHash),
      [pending.tasks.contentHash],
    );
    // The hooks record is not desktop's to write here (the remote runtime owns it); the
    // store keeps it untouched and empty.
    assert.deepEqual(store.hooks, []);
  });
});

test("startup initialization evaluates tasks trust for the restored workspace", async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-tasks-init-ws-"));
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-tasks-init-data-"));
  setSpiritDataDirOverride(spiritDataDir);
  clearWorkspaceCapabilityTrustSessionForTests();
  await writeSpiritTasks(workspaceRoot, "make");
  try {
    const { ensureInitializedCommand } = await import("../src/host/host-initialization.js");
    const evaluations: string[] = [];
    let state: any;
    const ctx = {
      initialized: () => false,
      state: () => state,
      setState: (next: any) => {
        state = next;
      },
      setInitialized: () => {},
      setLastRuntimeError: () => {},
      setToolExecutor: () => {},
      sessionRegistry: () => new SessionRegistry(() => {}),
      resetStreamingPlacementState: () => {},
      seedBuiltInExtensions: async () => {},
      refreshExtensionsList: async () => {},
      refreshRuntime: async () => {},
      refreshLspSnapshot: async () => {},
      deactivateExtensions: async () => {},
      invalidateExtensionWarmup: () => {},
      scheduleExtensionWarmup: () => {},
      loadDesktopPlanSnapshot: async (planPath: string) => ({ path: planPath, exists: false }),
      evaluateWorkspaceTasksTrust: (reason: string) => {
        evaluations.push(reason);
      },
      listAvailableWorkspaces: async () => [],
      rememberWorkspaceInDaemon: async (root: string) => [
        { path: root, label: path.basename(root) },
      ],
    };
    await ensureInitializedCommand(ctx as any, workspaceRoot);
    assert.deepEqual(evaluations, ["startup"]);
    assert.equal(state.workspaceRoot, path.resolve(workspaceRoot));

    // And the restored content would indeed prompt (the chain test pins the enqueue path).
    const gate = await evaluateWorkspaceTasksTrustGate({
      spiritDataDir,
      workspaceRoot: state.workspaceRoot,
      files: await loadTaskFiles({ workspaceRoot: state.workspaceRoot, spiritDataDir }),
    });
    assert.equal(gate.status, "needsPrompt");
  } finally {
    setSpiritDataDirOverride(undefined);
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("reply consumes the pending request before applying, so a second reply finds nothing", async () => {
  await withService(async ({ service, workspaceRoot, spiritDataDir }) => {
    await writeSpiritTasks(workspaceRoot, "make");
    await service.refreshTasksFromDisk();
    await flushPromptQueue();
    assert.ok(service.controllers.conversation.pendingWorkspaceCapabilityTrustState);

    const first = service
      .replyWorkspaceCapabilityTrust({ decision: "alwaysTrust" })
      .catch((error: unknown) => error);
    // The pending request was consumed synchronously, before the apply path's file I/O.
    assert.equal(service.controllers.conversation.pendingWorkspaceCapabilityTrustState, undefined);
    const second = await service
      .replyWorkspaceCapabilityTrust({ decision: "deny" })
      .catch((error: unknown) => error);
    assert.match(String(second), /No pending workspace capability trust request/);
    await first;

    const store = await loadWorkspaceCapabilityTrustStore(spiritDataDir);
    assert.equal(store.tasks?.length, 1);
  });
});

test("a trust prompt never emits the launch's first live snapshot; it rides the natural one", async () => {
  await withService(async ({ service, workspaceRoot }) => {
    await writeSpiritTasks(workspaceRoot, "make");
    const runtimeController = service.controllers.runtime;
    const original = runtimeController.emitLiveSnapshotUpdate;
    let emitCalls = 0;
    runtimeController.emitLiveSnapshotUpdate = () => {
      emitCalls += 1;
      return original.call(runtimeController);
    };

    // Launch phase: no live snapshot has been emitted yet. The prompt is
    // registered in state but must not push one of its own.
    await service.controllers.automationsTasks.evaluateWorkspaceTasksTrust("startup");
    await flushPromptQueue();
    assert.equal(emitCalls, 0);
    assert.ok(service.controllers.conversation.pendingWorkspaceCapabilityTrustState);

    // The natural first emission happens (whatever produces it); the pending
    // request is part of that snapshot's state.
    runtimeController.emitLiveSnapshotUpdate();
    assert.equal(emitCalls, 1);

    // Afterwards the prompt path emits normally again: answer the first
    // prompt, change the content, and the next prompt pushes its own emit.
    await service.controllers.conversation.tasksTrustPromptQueue.handleReply(
      "deny",
      service.controllers.conversation.pendingWorkspaceCapabilityTrustState,
    );
    await writeSpiritTasks(workspaceRoot, "make all");
    await service.controllers.automationsTasks.evaluateWorkspaceTasksTrust("startup");
    await flushPromptQueue();
    assert.equal(emitCalls, 2);
  });
});
