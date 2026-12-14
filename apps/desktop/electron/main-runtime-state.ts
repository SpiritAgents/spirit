import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { DesktopWebHostConfigFile } from "@spiritagent/sessions/host/storage";

import { stopWorkbenchChild, type WorkbenchChildState } from "./workbench-child.js";

export type DesktopHostServiceModule = typeof import("@spiritagent/workbench/host/service");

export interface MainRuntimeState {
  desktopWebHostConfig: DesktopWebHostConfigFile | undefined;
  readonly desktopWorkbenchProcess: WorkbenchChildState;
  /** Last snapshot pushed to each webContents; basis for incremental (delta) live updates. Reset on renderer reload. */
  readonly lastLivePushByWebContents: WeakMap<Electron.WebContents, DesktopSnapshot>;
  osPrefersDark: boolean;

  loadDesktopHostService(): Promise<DesktopHostServiceModule>;
  requireDesktopHostService(): DesktopHostServiceModule;
  getLoadedDesktopHostService(): DesktopHostServiceModule | undefined;

  registerSubscription(unsubscribe: () => void): void;
  disposeSubscriptions(): void;

  scheduleWindowsJumpListRefresh(delayMs: number, task: () => void): void;
  scheduleStatusTrayRefresh(delayMs: number, task: () => void): void;
  scheduleMacOSDockMenuRefresh(delayMs: number, task: () => void): void;
  clearRefreshTimers(): void;

  /**
   * Begins async host-service and owned workbench-child shutdown if needed.
   * Returns `true` when the caller should prevent immediate quit and wait for shutdown to finish.
   */
  beginShutdown(
    onComplete: () => void,
    options?: { beforeHostShutdown?: () => Promise<void> },
  ): boolean;
}

export function createMainRuntimeState(): MainRuntimeState {
  let desktopHostServiceModule: DesktopHostServiceModule | undefined;
  let desktopHostServiceModulePromise: Promise<DesktopHostServiceModule> | undefined;
  const subscriptions: Array<() => void> = [];
  let windowsJumpListRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTrayRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let macOSDockMenuRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let quittingAfterDesktopWebHostStop = false;
  let desktopHostShutdownComplete = false;
  let desktopHostShutdownPromise: Promise<void> | undefined;

  const state: MainRuntimeState = {
    desktopWebHostConfig: undefined,
    desktopWorkbenchProcess: {},
    lastLivePushByWebContents: new WeakMap<Electron.WebContents, DesktopSnapshot>(),
    osPrefersDark: false,

    async loadDesktopHostService(): Promise<DesktopHostServiceModule> {
      if (desktopHostServiceModule) {
        return desktopHostServiceModule;
      }
      desktopHostServiceModulePromise ??= import("@spiritagent/workbench/host/service").then(
        (loaded) => {
          desktopHostServiceModule = loaded;
          return loaded;
        },
      );
      return desktopHostServiceModulePromise;
    },

    requireDesktopHostService(): DesktopHostServiceModule {
      if (!desktopHostServiceModule) {
        throw new Error("DesktopHostService has not been loaded yet.");
      }
      return desktopHostServiceModule;
    },

    getLoadedDesktopHostService(): DesktopHostServiceModule | undefined {
      return desktopHostServiceModule;
    },

    registerSubscription(unsubscribe: () => void): void {
      subscriptions.push(unsubscribe);
    },

    disposeSubscriptions(): void {
      while (subscriptions.length > 0) {
        const unsubscribe = subscriptions.pop();
        unsubscribe?.();
      }
    },

    scheduleWindowsJumpListRefresh(delayMs: number, task: () => void): void {
      if (windowsJumpListRefreshTimer !== undefined) {
        return;
      }
      windowsJumpListRefreshTimer = setTimeout(() => {
        windowsJumpListRefreshTimer = undefined;
        task();
      }, delayMs);
    },

    scheduleStatusTrayRefresh(delayMs: number, task: () => void): void {
      if (statusTrayRefreshTimer !== undefined) {
        clearTimeout(statusTrayRefreshTimer);
      }
      statusTrayRefreshTimer = setTimeout(() => {
        statusTrayRefreshTimer = undefined;
        task();
      }, delayMs);
    },

    scheduleMacOSDockMenuRefresh(delayMs: number, task: () => void): void {
      if (macOSDockMenuRefreshTimer !== undefined) {
        clearTimeout(macOSDockMenuRefreshTimer);
      }
      macOSDockMenuRefreshTimer = setTimeout(() => {
        macOSDockMenuRefreshTimer = undefined;
        task();
      }, delayMs);
    },

    clearRefreshTimers(): void {
      if (windowsJumpListRefreshTimer !== undefined) {
        clearTimeout(windowsJumpListRefreshTimer);
        windowsJumpListRefreshTimer = undefined;
      }
      if (statusTrayRefreshTimer !== undefined) {
        clearTimeout(statusTrayRefreshTimer);
        statusTrayRefreshTimer = undefined;
      }
      if (macOSDockMenuRefreshTimer !== undefined) {
        clearTimeout(macOSDockMenuRefreshTimer);
        macOSDockMenuRefreshTimer = undefined;
      }
    },

    beginShutdown(
      onComplete: () => void,
      options?: { beforeHostShutdown?: () => Promise<void> },
    ): boolean {
      const hasOwnedWorkbenchChild = Boolean(state.desktopWorkbenchProcess.child);
      if (
        (!desktopHostServiceModule && !hasOwnedWorkbenchChild) ||
        (quittingAfterDesktopWebHostStop && desktopHostShutdownComplete)
      ) {
        return false;
      }
      quittingAfterDesktopWebHostStop = true;
      const hostService = desktopHostServiceModule;
      desktopHostShutdownPromise ??= (async () => {
        try {
          await options?.beforeHostShutdown?.();
        } finally {
          await stopWorkbenchChild(state.desktopWorkbenchProcess);
          if (hostService) {
            await hostService.shutdownDesktopHostService();
          }
        }
      })().finally(() => {
        desktopHostShutdownComplete = true;
      });
      void Promise.resolve(desktopHostShutdownPromise).finally(() => {
        onComplete();
      });
      return true;
    },
  };

  return state;
}
