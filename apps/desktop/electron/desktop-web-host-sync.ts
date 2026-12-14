export interface DesktopWebHostSyncConfig {
  enabled: boolean;
  host: string;
  port: number;
}

export interface DesktopWebHostRuntimeStatusUpdate {
  state: "disabled" | "starting" | "running" | "error";
  host: string;
  port: number;
  url?: string;
  error?: string;
}

export interface DesktopWebHostSyncDeps<
  TConfig extends DesktopWebHostSyncConfig = DesktopWebHostSyncConfig,
> {
  setRuntimeStatus: (status: DesktopWebHostRuntimeStatusUpdate) => void;
  ensureWorkbenchProcess: (config: TConfig, isSuperseded: () => boolean) => Promise<void>;
  stopWorkbenchProcess: () => Promise<void>;
  disableRemoteControl: () => Promise<void>;
  onError?: (error: unknown) => void;
}

export interface DesktopWebHostSyncController<
  TConfig extends DesktopWebHostSyncConfig = DesktopWebHostSyncConfig,
> {
  sync(config: TConfig): Promise<void>;
  shutdown(): Promise<void>;
  getLastConfig(): TConfig | undefined;
}

/**
 * Serializes Desktop Web Host config transitions using a generation counter + promise queue so
 * overlapping bootstrap/updateConfig/remote-control events cannot race 15s startup polling
 * against disable or shutdown transitions.
 */
export function createDesktopWebHostSyncController<
  TConfig extends DesktopWebHostSyncConfig = DesktopWebHostSyncConfig,
>(deps: DesktopWebHostSyncDeps<TConfig>): DesktopWebHostSyncController<TConfig> {
  let generation = 0;
  let shuttingDown = false;
  let lastConfig: TConfig | undefined;
  let queue: Promise<void> = Promise.resolve();
  let shutdownPromise: Promise<void> | undefined;

  return {
    sync(config: TConfig): Promise<void> {
      if (shuttingDown) {
        return Promise.resolve();
      }
      const myGeneration = ++generation;
      const run = queue.then(async () => {
        if (shuttingDown || myGeneration !== generation) {
          return;
        }

        const wasEnabled = lastConfig?.enabled === true;
        lastConfig = config;

        if (!config.enabled) {
          await deps.stopWorkbenchProcess();
          if (shuttingDown || myGeneration !== generation) {
            return;
          }
          deps.setRuntimeStatus({
            state: "disabled",
            host: config.host,
            port: config.port,
          });
          return;
        }

        deps.setRuntimeStatus({
          state: "starting",
          host: config.host,
          port: config.port,
        });

        try {
          await deps.ensureWorkbenchProcess(
            config,
            () => shuttingDown || myGeneration !== generation,
          );
          if (shuttingDown || myGeneration !== generation) {
            return;
          }
          deps.setRuntimeStatus({
            state: "running",
            host: config.host,
            port: config.port,
            url: `http://${config.host}:${config.port}`,
          });
        } catch (error) {
          if (shuttingDown || myGeneration !== generation) {
            return;
          }
          if (!wasEnabled) {
            await deps.disableRemoteControl().catch(() => undefined);
          }
          const message = error instanceof Error ? error.message : String(error);
          deps.onError?.(error);
          deps.setRuntimeStatus({
            state: "error",
            host: config.host,
            port: config.port,
            error: message,
          });
        }
      });

      queue = run.catch(() => undefined);
      return run;
    },

    shutdown(): Promise<void> {
      shuttingDown = true;
      generation += 1;
      shutdownPromise ??= queue.finally(() => deps.stopWorkbenchProcess());
      return shutdownPromise;
    },

    getLastConfig(): TConfig | undefined {
      return lastConfig;
    },
  };
}
