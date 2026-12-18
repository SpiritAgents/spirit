import type {
  DesktopDreamCollectorSnapshot,
  DesktopDreamOverviewItem,
  DesktopResolveTaskForRunResult,
  DesktopTaskMenuItem,
} from "@spiritagent/api/types";
import type { WorkspaceCapabilityTrustDecision } from "@spiritagent/api/workspace-trust";
import { canonicalizeWorkspaceRoot } from "@spiritagent/config/workspace-trust";
import {
  createTaskRunResolver,
  evaluateAndFilterTaskFiles,
  listTaskMenuItemsCommand,
  resolveTaskFiles,
  resolveTaskMenuItems,
  tasksDebugEnabled,
  type TaskRunResolver,
} from "@spiritagent/sessions/host/host-tasks-commands";
import { listDreamsOverviewCommand } from "@spiritagent/sessions/host/host-workspace-git-commands";
import { sameDreamCollectorSnapshot } from "@spiritagent/sessions/host/service-utils";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";
import { TasksWatcher } from "@spiritagent/sessions/host/tasks-watcher";
import {
  computeWorkspaceTasksContentHash,
  loadTaskFiles,
  type LoadedTaskFile,
} from "@spiritagent/tasks";
import { applyWorkspaceTasksTrustDecision } from "@spiritagent/tasks/trust";

import {
  startDreamCollectorIfNeeded as startDreamCollectorIfNeededFromService,
  startDreamCollectorMonitorIfNeeded as startDreamCollectorMonitorIfNeededFromService,
  type DreamCollectorServiceContext,
} from "../dream-collector-service.js";
import { emptyDreamCollectorSnapshot } from "../dreams.js";
import type { WorkbenchServiceContext } from "./service-context.js";

export class TasksController {
  private dreamCollectorStatusState: DesktopDreamCollectorSnapshot =
    emptyDreamCollectorSnapshot("disabled");
  private dreamCollectorRunning = false;
  private dreamCollectorLastTickUnixMs = 0;
  private dreamCollectorMonitorTimer: ReturnType<typeof setInterval> | undefined;
  private readonly tasksUpdateListeners = new Set<(items: DesktopTaskMenuItem[]) => void>();
  private readonly taskRunResolver: TaskRunResolver = createTaskRunResolver();
  private pendingFolderOpenTaskKeys: string[] = [];
  private folderOpenTriggerRoot: string | undefined;
  private readonly tasksWatcher = new TasksWatcher(() => {
    void this.refreshTasksFromDisk();
  });

  constructor(private readonly ctx: WorkbenchServiceContext) {}

  dreamCollectorStatus(): DesktopDreamCollectorSnapshot {
    return this.dreamCollectorStatusState;
  }

  subscribeTasksUpdates(listener: (items: DesktopTaskMenuItem[]) => void): () => void {
    this.tasksUpdateListeners.add(listener);
    this.syncTasksWatcher();
    return () => {
      this.tasksUpdateListeners.delete(listener);
    };
  }

  async listDreamsOverview(): Promise<DesktopDreamOverviewItem[]> {
    return listDreamsOverviewCommand(this.ctx.gitWorkspace.workspaceGitCommandContext());
  }

  async listTaskMenuItems(): Promise<DesktopTaskMenuItem[]> {
    return listTaskMenuItemsCommand({ workspaceRoot: this.ctx.state()?.workspaceRoot });
  }

  async resolveTaskForRun(key: string): Promise<DesktopResolveTaskForRunResult> {
    return this.taskRunResolver.resolveTaskForRun({
      workspaceRoot: this.ctx.state()?.workspaceRoot,
      key,
    });
  }

  async resolveTaskByLabel(label: string): Promise<DesktopResolveTaskForRunResult> {
    return this.taskRunResolver.resolveTaskByLabel({
      workspaceRoot: this.ctx.state()?.workspaceRoot,
      label,
    });
  }

  private dreamCollectorContext(): DreamCollectorServiceContext {
    return {
      state: () => this.ctx.state(),
      initialized: () => this.ctx.initialized(),
      runtimeBusy: () => this.ctx.isActiveRuntimeBusy(),
      running: () => this.dreamCollectorRunning,
      setRunning: (running) => {
        this.dreamCollectorRunning = running;
      },
      lastTickUnixMs: () => this.dreamCollectorLastTickUnixMs,
      setLastTickUnixMs: (value) => {
        this.dreamCollectorLastTickUnixMs = value;
      },
      status: () => this.dreamCollectorStatusState,
      setStatus: (next) => this.setDreamCollectorStatus(next),
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      activeBundle: () => this.ctx.activeBundle(),
      refreshRuntime: () => this.ctx.runtime.refreshRuntime(),
      clearLastRuntimeError: () => {
        this.ctx.setLastRuntimeError("");
      },
    };
  }

  startDreamCollectorIfNeeded(): void {
    startDreamCollectorIfNeededFromService(this.dreamCollectorContext());
  }

  startDreamCollectorMonitorIfNeeded(): void {
    startDreamCollectorMonitorIfNeededFromService(
      this.dreamCollectorMonitorTimer,
      (timer) => {
        this.dreamCollectorMonitorTimer = timer;
      },
      this.dreamCollectorContext(),
    );
  }

  private setDreamCollectorStatus(next: DesktopDreamCollectorSnapshot): void {
    if (sameDreamCollectorSnapshot(this.dreamCollectorStatusState, next)) {
      return;
    }
    this.dreamCollectorStatusState = next;
    this.ctx.runtime.emitDreamUpdate();
  }

  syncTasksWatcher(): void {
    this.tasksWatcher.sync({
      workspaceRoot: this.ctx.state()?.workspaceRoot,
      spiritDataDir: spiritDataDir(),
    });
  }

  async evaluateWorkspaceTasksTrust(reason: string): Promise<void> {
    const workspaceRoot = this.ctx.state()?.workspaceRoot;
    if (workspaceRoot === undefined) {
      return;
    }
    const { files, gate } = await evaluateAndFilterTaskFiles({ workspaceRoot });
    if (tasksDebugEnabled()) {
      console.warn(`[desktop-host][tasks] trust gate ${gate.status} (${reason})`);
    }
    if (gate.status === "needsPrompt") {
      this.ctx.conversation.requestTasksCapabilityTrust(gate.tasks, workspaceRoot);
      return;
    }
    if (gate.status === "allow" || gate.status === "noWorkspaceFiles") {
      this.armFolderOpenTasks(workspaceRoot, files, false);
    }
  }

  private armFolderOpenTasks(
    workspaceRoot: string,
    files: LoadedTaskFile[],
    always: boolean,
  ): void {
    const canonical = canonicalizeWorkspaceRoot(workspaceRoot);
    if (!always && this.folderOpenTriggerRoot === canonical) {
      return;
    }
    const { tasks } = resolveTaskFiles({ workspaceRoot }, files);
    const armed = tasks.filter((task) => task.runOptions.runOn === "folderOpen");
    this.pendingFolderOpenTaskKeys = armed.map((task) => task.key);
    this.folderOpenTriggerRoot = canonical;
    if (tasksDebugEnabled()) {
      for (const task of armed) {
        console.warn(
          `[desktop-host][tasks] folder-open armed ${task.label} ${task.key} (${task.sourceFile})`,
        );
      }
    }
  }

  async consumeFolderOpenTaskTriggers(): Promise<string[]> {
    const keys = this.pendingFolderOpenTaskKeys;
    this.pendingFolderOpenTaskKeys = [];
    return keys;
  }

  async refreshTasksFromDisk(): Promise<void> {
    this.taskRunResolver.invalidate();
    const workspaceRoot = this.ctx.state()?.workspaceRoot;
    if (workspaceRoot === undefined) {
      const items = await listTaskMenuItemsCommand({ workspaceRoot });
      this.emitTasksUpdate(items);
      return;
    }
    const { files, gate } = await evaluateAndFilterTaskFiles({ workspaceRoot });
    if (tasksDebugEnabled()) {
      console.warn(`[desktop-host][tasks] trust gate ${gate.status} (watch)`);
    }
    if (gate.status === "needsPrompt") {
      this.ctx.conversation.requestTasksCapabilityTrust(gate.tasks, workspaceRoot);
    }
    this.emitTasksUpdate(resolveTaskMenuItems({ workspaceRoot }, files));
  }

  async applyTasksCapabilityTrustDecision(
    waiter: { workspaceRoot: string; contentHash: string },
    decision: WorkspaceCapabilityTrustDecision,
  ): Promise<void> {
    const files = await loadTaskFiles({
      workspaceRoot: waiter.workspaceRoot,
      spiritDataDir: spiritDataDir(),
    });
    if (computeWorkspaceTasksContentHash(files) !== waiter.contentHash) {
      return;
    }
    await applyWorkspaceTasksTrustDecision({
      spiritDataDir: spiritDataDir(),
      workspaceRoot: waiter.workspaceRoot,
      contentHash: waiter.contentHash,
      decision,
    });
    if (decision !== "deny") {
      this.armFolderOpenTasks(waiter.workspaceRoot, files, true);
      await this.refreshTasksFromDisk();
    }
  }

  private emitTasksUpdate(items: DesktopTaskMenuItem[]): void {
    for (const listener of this.tasksUpdateListeners) {
      listener(items);
    }
  }

  shutdown(): void {
    clearInterval(this.dreamCollectorMonitorTimer);
    this.tasksWatcher.close();
  }
}
