import type { BootstrapRequest, DesktopSnapshot } from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";
import { basicInfoHostFromClientHost } from "@spiritagent/sessions/host/service-utils";

import {
  ensureInitializedCommand,
  type HostInitializationContext,
} from "../host-initialization.js";
import { type EnsureInitializedOptions, type WorkbenchServiceContext } from "./service-context.js";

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
        this.ctx.runtime.keepWorkspaceForSessions();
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
    return this.start(request, async (wasInitialized) => {
      const requestedLocale = request?.locale?.trim();
      if (wasInitialized && requestedLocale && i18n.language !== requestedLocale) {
        await i18n.changeLanguage(requestedLocale);
      }
      await this.initialize(request);
      const basicInfoHost = basicInfoHostFromClientHost(request?.clientHost);
      if (basicInfoHost) this.ctx.activeBundle().basicInfoHost = basicInfoHost;
      return () => this.ctx.runtime.buildSnapshot();
    });
  }

  /**
   * Starts a browser page. The host is initialized once; afterwards its workspace and language
   * stay as they are, because other pages may be using them.
   */
  async bootstrapPage(
    request: BootstrapRequest | undefined,
    showPage: () => Promise<() => DesktopSnapshot>,
  ): Promise<DesktopSnapshot> {
    return this.start(request, async (wasInitialized) => {
      if (wasInitialized) {
        const state = this.ctx.requireState();
        [state.availableWorkspaces] = await Promise.all([
          this.ctx.gitWorkspace.listAvailableWorkspaces(),
          this.ctx.runtime.reloadConfig(),
        ]);
      } else {
        await this.initialize(request);
      }
      const buildSnapshot = await showPage();
      const requestedLocale = request?.locale?.trim();
      const localized =
        requestedLocale && requestedLocale !== i18n.language
          ? await this.ctx.extensions.projectExtensionsForLocale(requestedLocale)
          : undefined;
      return () => ({ ...buildSnapshot(), ...localized });
    });
  }

  private async initialize(request: BootstrapRequest | undefined): Promise<void> {
    await this.ensureInitialized(request?.workspaceRoot, {
      workspaceBinding: request?.workspaceBinding,
      deferExtensionWarmup: true,
      ...(request?.workspaceBinding === "none" ? { preserveRecentWorkspaces: true } : {}),
    });
  }

  private async start(
    request: BootstrapRequest | undefined,
    prepare: (wasInitialized: boolean) => Promise<() => DesktopSnapshot>,
  ): Promise<DesktopSnapshot> {
    let wasInitialized = false;
    const snapshot = await this.ctx.runSerialized(async () => {
      wasInitialized = Boolean(this.ctx.state());
      const requestedLocale = request?.locale?.trim();
      if (!wasInitialized && requestedLocale && i18n.language !== requestedLocale) {
        await i18n.changeLanguage(requestedLocale);
      }
      const buildSnapshot = await prepare(wasInitialized);
      if (
        wasInitialized &&
        this.extensionsPort.lastRelocalizedExtensionsLocale() !== i18n.language
      ) {
        await this.ctx.extensions.relocalizeExtensionsForLocale();
        this.ctx.runtime.emitLiveSnapshotUpdate();
      }
      this.ctx.dreams.startDreamCollectorMonitorIfNeeded();
      return buildSnapshot();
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
