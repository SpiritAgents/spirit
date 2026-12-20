import {
  createHostExtensionManager,
  createKeyringExtensionStateStore,
  ensureBuiltInExtensions,
  ensureBuiltInSkills,
  ensurePersonalMarketplace,
  type ExtensionStateStore,
  type HostExtensionManager,
} from "@spiritagent/extensions";

import { resolveDaemonUiLocale } from "./daemon-locale.js";

export interface DaemonExtensionRuntimeOptions {
  spiritDataDir: string;
  stateStore?: ExtensionStateStore;
  onSecretsChanged?: (extensionId: string) => void;
  /** Test-only override for the built-in extension registry root. */
  builtInRegistryRoot?: string;
}

/**
 * Owns the Daemon's single persistent `HostExtensionManager` and `ExtensionStateStore`
 * for a `spiritDataDir`. Built-in extensions are seeded once per Daemon lifecycle
 * (with version/contentHash unchanged skip gating), and all active extensions are
 * cleanly deactivated when the Daemon shuts down.
 */
export class DaemonExtensionRuntime {
  readonly spiritDataDir: string;
  readonly stateStore: ExtensionStateStore;
  readonly manager: HostExtensionManager;
  private readonly builtInRegistryRoot: string | undefined;
  private seedPromise: Promise<void> | undefined;
  private seeded = false;
  private disposed = false;

  constructor(options: DaemonExtensionRuntimeOptions) {
    this.spiritDataDir = options.spiritDataDir;
    this.builtInRegistryRoot = options.builtInRegistryRoot;
    this.stateStore =
      options.stateStore ??
      createKeyringExtensionStateStore(
        { spiritDataDir: this.spiritDataDir },
        options.onSecretsChanged,
      );
    this.manager = createHostExtensionManager({
      spiritDataDir: this.spiritDataDir,
      stateStore: this.stateStore,
      locale: () => resolveDaemonUiLocale(this.spiritDataDir),
    });
  }

  /** Seeds built-in skills, personal marketplace, and built-in extensions once per Daemon. */
  async ensureSeeded(): Promise<void> {
    if (this.seeded || this.disposed) {
      return;
    }
    if (!this.seedPromise) {
      const pending = (async () => {
        await ensureBuiltInSkills(this.spiritDataDir);
        if (this.disposed) return;
        await ensurePersonalMarketplace(this.spiritDataDir);
        if (this.disposed) return;
        await ensureBuiltInExtensions({
          spiritDataDir: this.spiritDataDir,
          manager: this.manager,
          ...(this.builtInRegistryRoot ? { registryRoot: this.builtInRegistryRoot } : {}),
        });
        await this.manager.refreshContributionPoints();
        this.seeded = true;
      })();
      this.seedPromise = pending;
      pending.catch(() => {
        if (this.seedPromise === pending) {
          this.seedPromise = undefined;
        }
      });
    }
    await this.seedPromise;
  }

  /** Cleanly deactivates every active extension instance and disposes the state store; idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    await this.seedPromise?.catch(() => undefined);
    await this.manager.dispose();
  }
}
