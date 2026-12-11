import type { DesktopAutomationTrigger } from "@spiritagent/api/automations";
import type {
  CancelAutomationTriggerMenuRequest,
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopAutomationTriggerMenuPage,
  DesktopCreateAutomationRequest,
  DesktopDreamCollectorSnapshot,
  DesktopDreamOverviewItem,
  DesktopExtensionDesktopTabRuntimeIcon,
  DesktopExtensionListItem,
  DesktopResolveTaskForRunResult,
  DesktopSnapshot,
  DesktopTaskMenuItem,
  DesktopUpdateAutomationRequest,
  ResolveAutomationTriggerMenuRequest,
  ValidateAutomationTriggerRequest,
} from "@spiritagent/api/types";
import type { WorkspaceCapabilityTrustDecision } from "@spiritagent/api/workspace-trust";
import type {
  AutomationTriggerMenuPage,
  AutomationTriggerPollOutput,
  AutomationTriggerValidation,
} from "@spiritagent/automations/trigger-provider";
import {
  assertHostExtensionJsonValue,
  collectAutomationTriggerContributions,
  parseHostExtensionTabRuntimeIcon,
} from "@spiritagent/extensions";
import { canonicalizeWorkspaceRoot } from "@spiritagent/config/workspace-trust";
import i18n from "@spiritagent/i18n/host";
import { getDesktopExtensionHostAdapter } from "@spiritagent/sessions/host/extension-host-adapter";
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

import { assertAutomationMenuConfig } from "../automation-menu-values.js";
import {
  startAutomationSchedulerMonitorIfNeeded as startAutomationSchedulerMonitorIfNeededFromService,
  type AutomationSchedulerServiceContext,
} from "../automation-scheduler-service.js";
import {
  notifyAutomationRunFinished,
  notifyAutomationTriggerError,
} from "../desktop-notifications.js";
import {
  startDreamCollectorIfNeeded as startDreamCollectorIfNeededFromService,
  startDreamCollectorMonitorIfNeeded as startDreamCollectorMonitorIfNeededFromService,
  type DreamCollectorServiceContext,
} from "../dream-collector-service.js";
import { emptyDreamCollectorSnapshot } from "../dreams.js";
import {
  createAutomationCommand,
  deleteAutomationCommand,
  getAutomationCommand,
  listAutomationsCommand,
  setAutomationEnabledCommand,
  updateAutomationCommand,
} from "../host-automation-commands.js";
import type { WorkbenchServiceContext } from "./service-context.js";

export class AutomationsTasksController {
  private dreamCollectorStatusState: DesktopDreamCollectorSnapshot =
    emptyDreamCollectorSnapshot("disabled");
  private dreamCollectorRunning = false;
  private dreamCollectorLastTickUnixMs = 0;
  private dreamCollectorMonitorTimer: ReturnType<typeof setInterval> | undefined;
  private automationMonitorTimer: ReturnType<typeof setInterval> | undefined;
  private readonly runningAutomationIds = new Set<string>();
  private readonly automationTriggerPollControllers = new Map<string, Set<AbortController>>();
  private readonly automationTriggerMenuSessions = new Map<
    string,
    { kind: string; controllers: Set<AbortController> }
  >();
  private readonly automationTriggerOverrides = new Map<
    string,
    { name?: string; icon?: DesktopExtensionDesktopTabRuntimeIcon }
  >();
  private automationsListCacheState: DesktopAutomationListItem[] = [];
  private readonly automationUpdateListeners = new Set<(snapshot: DesktopSnapshot) => void>();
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

  automationsListCache(): DesktopAutomationListItem[] {
    return this.automationsListCacheState;
  }

  subscribeAutomationsUpdates(listener: (snapshot: DesktopSnapshot) => void): () => void {
    this.automationUpdateListeners.add(listener);
    this.startAutomationSchedulerMonitorIfNeeded();
    return () => {
      this.automationUpdateListeners.delete(listener);
    };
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

  async listAutomations(): Promise<DesktopAutomationListItem[]> {
    return listAutomationsCommand();
  }

  async getAutomation(automationId: string): Promise<DesktopAutomationDetail | undefined> {
    return getAutomationCommand(automationId);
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

  async createAutomation(request: DesktopCreateAutomationRequest): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await createAutomationCommand(request);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async updateAutomation(
    automationId: string,
    patch: DesktopUpdateAutomationRequest,
  ): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await updateAutomationCommand(automationId, patch);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async deleteAutomation(automationId: string): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await deleteAutomationCommand(automationId);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.ctx.runtime.buildSnapshot();
    });
  }

  async setAutomationEnabled(automationId: string, enabled: boolean): Promise<DesktopSnapshot> {
    return this.ctx.runSerialized(async () => {
      await setAutomationEnabledCommand(automationId, enabled);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.ctx.runtime.buildSnapshot();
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

  startAutomationSchedulerMonitorIfNeeded(): void {
    startAutomationSchedulerMonitorIfNeededFromService(
      this.automationMonitorTimer,
      (timer) => {
        this.automationMonitorTimer = timer;
      },
      this.automationSchedulerContext(),
    );
  }

  private setDreamCollectorStatus(next: DesktopDreamCollectorSnapshot): void {
    if (sameDreamCollectorSnapshot(this.dreamCollectorStatusState, next)) {
      return;
    }
    this.dreamCollectorStatusState = next;
    this.ctx.runtime.emitDreamUpdate();
  }

  async resolveAutomationTriggerMenu(
    request: ResolveAutomationTriggerMenuRequest,
  ): Promise<DesktopAutomationTriggerMenuPage> {
    const kind = request.kind.trim();
    const sessionId = request.sessionId.trim();
    if (!kind || !sessionId || !Number.isInteger(request.page) || request.page < 1) {
      throw new Error("Invalid Automation trigger menu request.");
    }
    if (request.path.some((entry) => !entry.trim())) {
      throw new Error("Automation trigger menu path ids must not be empty.");
    }
    const existing = this.automationTriggerMenuSessions.get(sessionId);
    if (existing && existing.kind !== kind) {
      throw new Error("Automation trigger menu session provider cannot change.");
    }
    if (existing) {
      for (const controller of existing.controllers) {
        controller.abort();
      }
      existing.controllers.clear();
    }
    const controller = new AbortController();
    const session = existing ?? { kind, controllers: new Set<AbortController>() };
    session.controllers.add(controller);
    this.automationTriggerMenuSessions.set(sessionId, session);
    try {
      const page = await this.resolveExtensionAutomationTriggerMenu(
        kind,
        request,
        controller.signal,
      );
      if (controller.signal.aborted) {
        throw new Error("Automation trigger menu request was cancelled.");
      }
      return page;
    } finally {
      session.controllers.delete(controller);
    }
  }

  private async resolveExtensionAutomationTriggerMenu(
    kind: string,
    request: ResolveAutomationTriggerMenuRequest,
    signal: AbortSignal,
  ): Promise<DesktopAutomationTriggerMenuPage> {
    const contribution = collectAutomationTriggerContributions(
      await this.ctx.extensions.listInstalledExtensionsMetadata(),
    ).find((entry) => entry.kind === kind);
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${kind}`);
    }
    if (contribution.configuration !== "menu") {
      throw new Error(`Automation trigger does not have a configuration menu: ${kind}`);
    }
    if (signal.aborted) {
      throw new Error("Automation trigger menu request was cancelled.");
    }
    const page = await this.ctx.extensions.callDaemonExtensionRpc<AutomationTriggerMenuPage>(
      "host.invokeExtensionAutomationTriggerMenu",
      {
        locale: i18n.language,
        extensionId: contribution.extensionId,
        contributionId: contribution.contributionId,
        path: request.path,
        ...(request.query === undefined ? {} : { query: request.query }),
        page: request.page,
      },
    );
    return {
      items: page.items.map((item) => ({
        ...item,
        ...(item.icon ? { icon: parseHostExtensionTabRuntimeIcon(item.icon) } : {}),
        ...(item.action === "select" ? { config: assertAutomationMenuConfig(item.config) } : {}),
      })),
      ...(page.searchPlaceholder ? { searchPlaceholder: page.searchPlaceholder } : {}),
      ...(page.hasMore !== undefined ? { hasMore: page.hasMore } : {}),
    };
  }

  async cancelAutomationTriggerMenu(request: CancelAutomationTriggerMenuRequest): Promise<void> {
    const session = this.automationTriggerMenuSessions.get(request.sessionId);
    if (!session) {
      return;
    }
    for (const controller of session.controllers) {
      controller.abort();
    }
    this.automationTriggerMenuSessions.delete(request.sessionId);
  }

  async validateAutomationTrigger(
    request: ValidateAutomationTriggerRequest,
  ): Promise<DesktopAutomationTrigger> {
    assertHostExtensionJsonValue(request.config, "Automation trigger config");

    const contribution = collectAutomationTriggerContributions(
      await this.ctx.extensions.listInstalledExtensionsMetadata(),
    ).find((entry) => entry.kind === request.kind);
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${request.kind}`);
    }
    const validation =
      await this.ctx.extensions.callDaemonExtensionRpc<AutomationTriggerValidation>(
        "host.validateExtensionAutomationTrigger",
        {
          locale: i18n.language,
          extensionId: contribution.extensionId,
          contributionId: contribution.contributionId,
          config: request.config,
        },
      );
    return {
      kind: contribution.kind as `extension:${string}`,
      config: validation.config,
      label: validation.label,
    };
  }

  async updateAutomationTriggerContribution(request: {
    extensionId: string;
    contributionId: string;
    patch: {
      name?: string;
      icon?: DesktopExtensionDesktopTabRuntimeIcon;
    };
  }): Promise<void> {
    const contribution = collectAutomationTriggerContributions(
      await this.ctx.extensions.listInstalledExtensionsMetadata(),
    ).find(
      (entry) =>
        entry.extensionId === request.extensionId &&
        entry.contributionId === request.contributionId,
    );
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${request.contributionId}`);
    }
    const name = request.patch.name?.trim();
    this.automationTriggerOverrides.set(contribution.kind, {
      ...(name ? { name } : {}),
      ...(request.patch.icon ? { icon: parseHostExtensionTabRuntimeIcon(request.patch.icon) } : {}),
    });
    this.applyAutomationTriggerOverrides();
    this.ctx.runtime.emitLiveSnapshotUpdate();
  }

  withAutomationTriggerOverrides(
    items: readonly DesktopExtensionListItem[],
  ): DesktopExtensionListItem[] {
    return items.map((extension) => ({
      ...extension,
      ...(extension.automationTriggers
        ? {
            automationTriggers: extension.automationTriggers.map((trigger) => ({
              ...trigger,
              ...this.automationTriggerOverrides.get(trigger.kind),
            })),
          }
        : {}),
    }));
  }

  applyAutomationTriggerOverrides(): void {
    const state = this.ctx.requireState();
    state.extensionsList = this.withAutomationTriggerOverrides(state.extensionsList);
  }

  private automationSchedulerContext(): AutomationSchedulerServiceContext {
    return {
      initialized: () => this.ctx.initialized(),
      config: () => this.ctx.state()?.config,
      runningAutomationIds: () => this.runningAutomationIds,
      markAutomationRunning: (automationId, running) => {
        if (running) {
          this.runningAutomationIds.add(automationId);
        } else {
          this.runningAutomationIds.delete(automationId);
        }
      },
      listAutomationTriggerContributions: async () => {
        if (!getDesktopExtensionHostAdapter()) {
          return [];
        }
        return collectAutomationTriggerContributions(
          await this.ctx.extensions.listInstalledExtensionsMetadata(),
        );
      },
      pollAutomationTrigger: (request) =>
        this.ctx.extensions.callDaemonExtensionRpc<AutomationTriggerPollOutput>(
          "host.invokeExtensionAutomationTriggerPoll",
          {
            extensionId: request.extensionId,
            contributionId: request.contributionId,
            triggers: request.triggers,
            locale: i18n.language,
          },
        ),
      trackAutomationTriggerPoll: (ownerId, controller) =>
        this.trackAutomationTriggerPoll(ownerId, controller),
      onAutomationRunFinished: (definition, run, finalReply) => {
        void notifyAutomationRunFinished(definition, run, finalReply);
      },
      onAutomationTriggerError: (definition, error) => {
        void notifyAutomationTriggerError(definition, error);
      },
      onAutomationUpdated: (automationId) => {
        void this.ctx.runSerialized(async () => {
          await this.refreshAutomationsListCache();
          this.emitAutomationUpdate();
          void automationId;
        });
      },
      notifySessionListUpdated: () => {
        this.ctx.runtime.notifySessionListUpdated();
      },
      reloadSession: (sessionId) => this.ctx.sessions.reloadAutomationSession(sessionId),
    };
  }

  private trackAutomationTriggerPoll(ownerId: string, controller: AbortController): () => void {
    const controllers = this.automationTriggerPollControllers.get(ownerId) ?? new Set();
    controllers.add(controller);
    this.automationTriggerPollControllers.set(ownerId, controllers);
    return () => {
      controllers.delete(controller);
      if (controllers.size === 0) {
        this.automationTriggerPollControllers.delete(ownerId);
      }
    };
  }

  abortAutomationTriggerPolls(ownerId?: string): void {
    const groups = ownerId
      ? [this.automationTriggerPollControllers.get(ownerId)]
      : [...this.automationTriggerPollControllers.values()];
    for (const controllers of groups) {
      for (const controller of controllers ?? []) {
        controller.abort();
      }
    }
    for (const [sessionId, session] of this.automationTriggerMenuSessions) {
      if (ownerId && !session.kind.startsWith(`extension:${ownerId}/`)) {
        continue;
      }
      for (const controller of session.controllers) {
        controller.abort();
      }
      this.automationTriggerMenuSessions.delete(sessionId);
    }
    for (const kind of this.automationTriggerOverrides.keys()) {
      if (!ownerId || kind.startsWith(`extension:${ownerId}/`)) {
        this.automationTriggerOverrides.delete(kind);
      }
    }
    if (ownerId) {
      this.automationTriggerPollControllers.delete(ownerId);
    } else {
      this.automationTriggerPollControllers.clear();
    }
  }

  async refreshAutomationsListCache(): Promise<void> {
    this.automationsListCacheState = await listAutomationsCommand();
  }

  emitAutomationUpdate(): void {
    if (!this.ctx.state() || this.automationUpdateListeners.size === 0) {
      return;
    }
    const snapshot = this.ctx.runtime.buildSnapshot();
    for (const listener of this.automationUpdateListeners) {
      listener(snapshot);
    }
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
    this.abortAutomationTriggerPolls();
    this.tasksWatcher.close();
  }
}
