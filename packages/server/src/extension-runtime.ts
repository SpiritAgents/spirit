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
function wrapStateStoreWithChangeNotification(
  store: ExtensionStateStore,
  notify: () => void,
): ExtensionStateStore {
  return {
    loadSettings: (extensionId) => store.loadSettings(extensionId),
    saveSettings: async (extensionId, values) => {
      await store.saveSettings(extensionId, values);
      notify();
    },
    ...(store.loadSecret ? { loadSecret: store.loadSecret.bind(store) } : {}),
    ...(store.hasSecret ? { hasSecret: store.hasSecret.bind(store) } : {}),
    ...(store.saveSecret
      ? {
          saveSecret: async (extensionId, key, value) => {
            await store.saveSecret!(extensionId, key, value);
            notify();
          },
        }
      : {}),
    ...(store.deleteSecret
      ? {
          deleteSecret: async (extensionId, key) => {
            await store.deleteSecret!(extensionId, key);
            notify();
          },
        }
      : {}),
    ...(store.updateSecret
      ? {
          updateSecret: async (extensionId, key, updater) => {
            const result = await store.updateSecret!(extensionId, key, updater);
            notify();
            return result;
          },
        }
      : {}),
  };
}

export class DaemonExtensionRuntime {
  readonly spiritDataDir: string;
  readonly stateStore: ExtensionStateStore;
  readonly manager: HostExtensionManager;
  private readonly builtInRegistryRoot: string | undefined;
  private readonly stateChangedListeners = new Set<() => void>();
  private seedPromise: Promise<void> | undefined;
  private seeded = false;
  private disposed = false;

  constructor(options: DaemonExtensionRuntimeOptions) {
    this.spiritDataDir = options.spiritDataDir;
    this.builtInRegistryRoot = options.builtInRegistryRoot;
    const handleSecretsChanged = (extensionId: string): void => {
      this.notifyStateChanged();
      options.onSecretsChanged?.(extensionId);
    };
    const baseStateStore =
      options.stateStore ??
      createKeyringExtensionStateStore({ spiritDataDir: this.spiritDataDir }, handleSecretsChanged);
    this.stateStore = options.stateStore
      ? wrapStateStoreWithChangeNotification(baseStateStore, () => this.notifyStateChanged())
      : baseStateStore;
    this.manager = createHostExtensionManager({
      spiritDataDir: this.spiritDataDir,
      stateStore: this.stateStore,
      locale: () => resolveDaemonUiLocale(this.spiritDataDir),
    });
  }

  /** Subscribes to extension secret changes, settings writes, and extension inventory reloads. */
  onStateChanged(listener: () => void): () => void {
    this.stateChangedListeners.add(listener);
    return () => {
      this.stateChangedListeners.delete(listener);
    };
  }

  /** Notifies subscribers (e.g. DaemonProviderRuntime) that extension state or secrets changed. */
  notifyStateChanged(): void {
    for (const listener of this.stateChangedListeners) {
      try {
        listener();
      } catch {
        // Keep sibling listeners isolated.
      }
    }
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
        this.notifyStateChanged();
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
    this.stateChangedListeners.clear();
    await this.seedPromise?.catch(() => undefined);
    await this.manager.dispose();
  }
}
