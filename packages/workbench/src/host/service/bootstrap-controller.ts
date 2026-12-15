import type { BootstrapRequest, DesktopSnapshot } from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";
import { basicInfoHostFromClientHost } from "@spiritagent/sessions/host/service-utils";

import {
  ensureInitializedCommand,
  type HostInitializationContext,
} from "../host-initialization.js";
import {
  loadDesktopPlanSnapshot,
  type EnsureInitializedOptions,
  type WorkbenchServiceContext,
} from "./service-context.js";

export interface BootstrapExtensionsPort {
  lastRelocalizedExtensionsLocale(): string | undefined;
}

export class BootstrapController {
  constructor(
    private readonly ctx: WorkbenchServiceContext,
    private readonly extensionsPort: BootstrapExtensionsPort,
  ) {}

  private hostInitializationContext(): HostInitializationContext {
    return {
      initialized: () => this.ctx.initialized(),
      state: () => this.ctx.state(),
      setState: (state) => {
        this.ctx.setState(state);
      },
      setInitialized: (initialized) => {
        this.ctx.setInitialized(initialized);
      },
      setLastRuntimeError: (error) => {
        this.ctx.setLastRuntimeError(error);
      },
      setToolExecutor: (executor) => {
        this.ctx.setToolExecutor(executor);
      },
      sessionRegistry: () => this.ctx.sessionRegistry,
      resetStreamingPlacementState: (full) => this.ctx.runtime.resetStreamingPlacementState(full),
      refreshExtensionsList: (options) => this.ctx.extensions.refreshExtensionsList(options),
      seedBuiltInExtensions: async () => {
        await this.ctx.extensions.callDaemonExtensionRpc("host.ensureBuiltInExtensions", {});
      },
      refreshRuntime: (options) => this.ctx.runtime.refreshRuntime(options),
      refreshLspSnapshot: () => this.ctx.runtime.refreshLspSnapshot(),
      deactivateExtensions: async () => {},
      invalidateExtensionWarmup: () => this.ctx.extensions.invalidateExtensionWarmup(),
      scheduleExtensionWarmup: (trigger) => this.ctx.extensions.scheduleExtensionWarmup(trigger),
      notifyWorkspaceStartup: (workspaceRoot) =>
        this.ctx.extensions.notifyWorkspaceStartup(workspaceRoot),
      loadDesktopPlanSnapshot,
      evaluateWorkspaceTasksTrust: (reason) => {
        void this.ctx.automationsTasks.evaluateWorkspaceTasksTrust(reason);
        void this.ctx.conversation.evaluateWorkspaceMcpTrust();
      },
      clearCodeCompletionState: (workspaceRoot) =>
        this.ctx.providers.clearCodeCompletionState(workspaceRoot),
      listAvailableWorkspaces: () => this.ctx.gitWorkspace.listAvailableWorkspaces(),
      rememberWorkspaceInDaemon: (workspaceRoot) =>
        this.ctx.gitWorkspace.rememberWorkspaceInDaemon(workspaceRoot),
    };
  }

  async ensureInitialized(
    workspaceRootOverride?: string,
    options: EnsureInitializedOptions = {},
  ): Promise<void> {
    return ensureInitializedCommand(
      this.hostInitializationContext(),
      workspaceRootOverride,
      options,
    );
  }

  async bootstrap(request?: BootstrapRequest): Promise<DesktopSnapshot> {
    const requestedLocale = request?.locale?.trim() || undefined;
    let wasInitialized = false;
    const snapshot = await this.ctx.runSerialized(async () => {
      wasInitialized = Boolean(this.ctx.state());
      const allowLocaleChange = !wasInitialized || !request?.isolateSession;
      if (allowLocaleChange && requestedLocale && i18n.language !== requestedLocale) {
        await i18n.changeLanguage(requestedLocale);
      }
      await this.ensureInitialized(request?.workspaceRoot, {
        workspaceBinding: request?.workspaceBinding,
        deferExtensionWarmup: true,
        ...(request?.workspaceBinding === "none" ? { preserveRecentWorkspaces: true } : {}),
      });
      if (
        wasInitialized &&
        this.extensionsPort.lastRelocalizedExtensionsLocale() !== i18n.language
      ) {
        await this.ctx.extensions.relocalizeExtensionsForLocale();
        this.ctx.runtime.emitLiveSnapshotUpdate();
      }
      this.ctx.automationsTasks.startDreamCollectorMonitorIfNeeded();
      this.ctx.automationsTasks.startAutomationSchedulerMonitorIfNeeded();
      if (!wasInitialized) {
        await this.ctx.automationsTasks.refreshAutomationsListCache();
      }
      if (request?.isolateSession) {
        this.ctx.runtime.clearSubagentViewerTarget();
        const state = this.ctx.requireState();
        const bundle = this.ctx.sessionRegistry.beginNewBackground(state.workspaceRoot);
        const basicInfoHost = basicInfoHostFromClientHost(request.clientHost);
        if (basicInfoHost) bundle.basicInfoHost = basicInfoHost;
        await this.ctx.runtime.prepareNewSessionBundle(bundle);
        this.ctx.setLastRuntimeError("");
        const projected = this.ctx.runtime.buildSnapshotProjectedForBundle(bundle);
        if (wasInitialized && requestedLocale && requestedLocale !== i18n.language) {
          const localized = await this.ctx.extensions.projectExtensionsForLocale(requestedLocale);
          return { ...projected, ...localized };
        }
        return projected;
      }
      const active = this.ctx.activeBundle();
      const basicInfoHost = basicInfoHostFromClientHost(request?.clientHost);
      if (basicInfoHost) active.basicInfoHost = basicInfoHost;
      return this.ctx.runtime.buildSnapshot();
    }, "bootstrap");
    await this.ctx.extensions.prepareWorkspaceToolTabsRestore();
    if (wasInitialized) {
      this.ctx.extensions.notifyWorkspaceStartup(snapshot.workspaceRoot);
    } else {
      this.ctx.extensions.scheduleExtensionWarmup({
        type: "startup",
        workspaceRoot: snapshot.workspaceRoot,
      });
    }
    return snapshot;
  }
}
