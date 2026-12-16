import type { ResolvedTask } from "@spiritagent/tasks";
import {
  TaskRunCoordinator,
  type ActiveTaskInstance,
  type TaskInvocation,
  type TaskLaunchIntent,
  type TaskProcessHandle,
  type TaskRunHost,
  type TaskTerminalClaim,
} from "@spiritagent/tasks/runtime";

import {
  focusTaskTerminal,
  getTaskTerminal,
  setTaskTerminalSessionDisposedHandler,
  updateTaskTerminal,
  waitForTaskTerminal,
} from "@/lib/task-terminal-registry";
import type {
  WorkspaceTaskTerminalSession,
  WorkspaceTaskTerminalStartOptions,
} from "@/lib/workspace-task-terminal";
import {
  addWorkspaceTaskTab,
  closeWorkspaceToolTab,
  type WorkspaceToolTab,
} from "@/lib/workspace-tool-tabs";
import type { DesktopResolveTaskForRunResult } from "@spiritagent/api/types";

export type TaskRunServiceDeps = {
  resolveTaskForRun: (key: string) => Promise<DesktopResolveTaskForRunResult>;
  resolveTaskByLabel: (label: string) => Promise<DesktopResolveTaskForRunResult>;
  getTabs: () => readonly WorkspaceToolTab[];
  setTabs: (tabs: WorkspaceToolTab[]) => void;
  getActiveTabId: () => string;
  setActiveTabId: (tabId: string) => void;
  setToolsOpen: (open: boolean) => void;
  getWorkspaceRoot: () => string;
};

type TaskShellPair = { executable: string; args: string[] };

export type TaskInstanceLimitChoice = { kind: "replace"; instanceKey: string } | { kind: "cancel" };

export interface TaskInstanceLimitPromptInstance {
  instanceKey: string;
  /** 1 for the first concurrent instance (base key), 2, 3, … for parallel ones. */
  instance: number;
  /** ISO timestamp for display timers. */
  startedAt: string;
}

export type TaskInstanceLimitPrompt = {
  task: ResolvedTask;
  activeInstances: TaskInstanceLimitPromptInstance[];
  resolve: (choice: TaskInstanceLimitChoice) => void;
};

let deps: TaskRunServiceDeps | undefined;
let coordinator: TaskRunCoordinator | undefined;
const resolvedByLabel = new Map<string, ResolvedTask>();
let pendingInstanceLimitPrompt: TaskInstanceLimitPrompt | undefined;
const instanceLimitPromptListeners = new Set<() => void>();

export function initTaskRunService(nextDeps: TaskRunServiceDeps): () => void {
  deps = nextDeps;
  const disposeHandler = setTaskTerminalSessionDisposedHandler((tabId) => {
    coordinator?.onTerminalClosed(tabId);
  });
  return () => {
    if (deps === nextDeps) {
      deps = undefined;
    }
    disposeHandler();
  };
}

/** Test-only escape hatch. */
export function resetTaskRunService(): void {
  deps = undefined;
  coordinator = undefined;
  resolvedByLabel.clear();
  pendingInstanceLimitPrompt = undefined;
  instanceLimitPromptListeners.clear();
}

export function subscribeTaskInstanceLimitPrompt(listener: () => void): () => void {
  instanceLimitPromptListeners.add(listener);
  return () => {
    instanceLimitPromptListeners.delete(listener);
  };
}

export function getTaskInstanceLimitPrompt(): TaskInstanceLimitPrompt | undefined {
  return pendingInstanceLimitPrompt;
}

export function resolveTaskInstanceLimitPrompt(choice: TaskInstanceLimitChoice): void {
  const pending = pendingInstanceLimitPrompt;
  if (pending === undefined) {
    return;
  }
  pendingInstanceLimitPrompt = undefined;
  notifyInstanceLimitPromptListeners();
  pending.resolve(choice);
}

export async function terminateTaskTerminalInstance(tabId: string): Promise<void> {
  const instanceKey = getTaskTerminal(tabId)?.instanceKey;
  if (instanceKey === undefined || coordinator === undefined) {
    return;
  }
  await coordinator.terminateInstance(instanceKey);
}

function notifyInstanceLimitPromptListeners(): void {
  for (const listener of instanceLimitPromptListeners) {
    listener();
  }
}

export async function runTaskByKey(
  key: string,
  options?: { trigger?: "folderOpen" },
): Promise<void> {
  const currentDeps = deps;
  if (currentDeps === undefined) {
    return;
  }
  const resolved = await currentDeps.resolveTaskForRun(key);
  if (resolved.status !== "ok") {
    // The menu refreshes live, so a stale key (edited/removed file) is a silent no-op.
    return;
  }
  await prewarmDependencies(currentDeps, resolved.task);
  const outcome = await ensureCoordinator(resolved.defaultShell).run(
    resolved.task,
    options?.trigger === "folderOpen" ? { overLimit: "skip" } : undefined,
  );
  if (outcome.status === "skipped") {
    console.warn(
      `[tasks] skipped folder-open run of "${resolved.task.label}" (${resolved.task.key}): instance limit reached`,
    );
    return;
  }
  if (outcome.status !== "completed") {
    return;
  }
  if (outcome.exitIntent.closeTab) {
    const next = closeWorkspaceToolTab(
      currentDeps.getTabs(),
      currentDeps.getActiveTabId(),
      outcome.terminalId,
    );
    currentDeps.setTabs(next.tabs);
    currentDeps.setActiveTabId(next.activeId);
    return;
  }
  if (outcome.exitIntent.reveal === "expand") {
    currentDeps.setToolsOpen(true);
    currentDeps.setActiveTabId(outcome.terminalId);
  }
}

// The coordinator resolves dependency labels synchronously, so the transitive label set
// is fetched over IPC up front into the map that resolveByLabel reads.
async function prewarmDependencies(
  currentDeps: TaskRunServiceDeps,
  rootTask: ResolvedTask,
): Promise<void> {
  const pending = [...rootTask.dependsOn];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const label = pending.pop()!;
    if (seen.has(label)) {
      continue;
    }
    seen.add(label);
    const resolved = await currentDeps.resolveTaskByLabel(label);
    if (resolved.status === "ok") {
      resolvedByLabel.set(label, resolved.task);
      pending.push(...resolved.task.dependsOn);
    }
  }
}

/** Display command line for the echo presentation: shell invocations carry it as the trailing arg. */
export function formatTaskDisplayCommandLine(
  task: ResolvedTask,
  invocation: TaskInvocation,
): string {
  if (task.type === "shell") {
    return invocation.args[invocation.args.length - 1] ?? invocation.file;
  }
  return [invocation.file, ...invocation.args].join(" ");
}

function ensureCoordinator(defaultShell: TaskShellPair): TaskRunCoordinator {
  if (coordinator === undefined) {
    coordinator = new TaskRunCoordinator({
      host: new DesktopTaskRunHost(),
      defaultShell,
      resolveByLabel: (label) => resolvedByLabel.get(label),
    });
  }
  return coordinator;
}

function requireDeps(): TaskRunServiceDeps {
  if (deps === undefined) {
    throw new Error("task run service is not initialized");
  }
  return deps;
}

function createTaskTab(currentDeps: TaskRunServiceDeps, task: ResolvedTask): string {
  const next = addWorkspaceTaskTab(currentDeps.getTabs(), {
    taskKey: task.key,
    label: task.label,
    pinnedTitle: task.presentation.preserveTerminalName === true,
  });
  currentDeps.setTabs(next.tabs);
  currentDeps.setActiveTabId(next.activeId);
  return next.activeId;
}

class DesktopTaskRunHost implements TaskRunHost {
  private readonly exitByTerminal = new Map<string, Promise<number>>();

  async startProcess(request: {
    task: ResolvedTask;
    instanceKey: string;
    invocation: TaskInvocation;
    launchIntent: TaskLaunchIntent;
    terminal: TaskTerminalClaim;
  }): Promise<TaskProcessHandle> {
    const currentDeps = requireDeps();
    const { task, instanceKey, invocation, launchIntent, terminal } = request;
    let tabId: string;
    let reused = false;
    if ("reuse" in terminal && getTaskTerminal(terminal.reuse) !== undefined) {
      tabId = terminal.reuse;
      reused = true;
    } else {
      // Covers {create} as well as a pool entry that outlived its tab.
      tabId = createTaskTab(currentDeps, task);
    }

    const registration = await waitForTaskTerminal(tabId);
    if (registration === undefined) {
      // The tab never mounted a session (closed instantly, or no pty bridge): settle
      // immediately so the coordinator's bookkeeping still runs.
      this.exitByTerminal.set(tabId, Promise.resolve(1));
      return { terminalId: tabId };
    }

    updateTaskTerminal(tabId, {
      running: true,
      instanceKey,
      promptOnClose: task.promptOnClose,
    });

    const startOptions: WorkspaceTaskTerminalStartOptions = {
      cwd: task.options.cwd ?? currentDeps.getWorkspaceRoot(),
      ...(task.options.env !== undefined ? { env: task.options.env } : {}),
      ...(task.presentation.echo
        ? { echoLine: formatTaskDisplayCommandLine(task, invocation) }
        : {}),
    };

    const exitPromise = reused
      ? respawnOnSession(registration.session, task, invocation, startOptions)
      : registration.session.start(invocation, startOptions);
    this.exitByTerminal.set(tabId, exitPromise);

    if (launchIntent.reveal === "expand") {
      currentDeps.setToolsOpen(true);
      currentDeps.setActiveTabId(tabId);
    }
    if (launchIntent.focus) {
      focusTaskTerminal(tabId);
    }
    return { terminalId: tabId };
  }

  async waitForExit(handle: TaskProcessHandle): Promise<number> {
    const exitPromise = this.exitByTerminal.get(handle.terminalId);
    if (exitPromise === undefined) {
      return 1;
    }
    try {
      return await exitPromise;
    } catch (err) {
      const registration = getTaskTerminal(handle.terminalId);
      if (registration !== undefined) {
        const message = err instanceof Error ? err.message : String(err);
        registration.session.terminal.write(`\r\n\x1b[31m[${message}]\x1b[0m\r\n`);
        return 1;
      }
      // The tab was already closed/disposed before start settled; match dispose()'s neutral 0
      // exit code so silent-reveal tasks do not reopen the panel or re-select the closed tab.
      return 0;
    } finally {
      this.exitByTerminal.delete(handle.terminalId);
      updateTaskTerminal(handle.terminalId, { running: false, promptOnClose: false });
    }
  }

  async terminate(handle: TaskProcessHandle): Promise<void> {
    getTaskTerminal(handle.terminalId)?.session.kill();
  }

  async promptInstanceLimit(
    task: ResolvedTask,
    activeInstances: ActiveTaskInstance[],
  ): Promise<TaskInstanceLimitChoice> {
    // One prompt at a time: a second limit hit while the dialog is open cancels the new
    // run immediately rather than queueing behind the open dialog.
    if (pendingInstanceLimitPrompt !== undefined) {
      return { kind: "cancel" };
    }
    return new Promise<TaskInstanceLimitChoice>((resolve) => {
      pendingInstanceLimitPrompt = {
        task,
        activeInstances: activeInstances.map((entry) => ({
          instanceKey: entry.instanceKey,
          instance: entry.instance,
          startedAt: new Date(entry.startedAt).toISOString(),
        })),
        resolve,
      };
      notifyInstanceLimitPromptListeners();
    });
  }
}

function respawnOnSession(
  session: WorkspaceTaskTerminalSession,
  task: ResolvedTask,
  invocation: TaskInvocation,
  startOptions: WorkspaceTaskTerminalStartOptions,
): Promise<number> {
  if (task.presentation.clear) {
    session.clear();
  }
  return session.respawn(invocation, startOptions);
}
