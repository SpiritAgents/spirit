import { inlineContributionIcon } from "./extension-tab-values.js";
import type {
  HostExtensionContributionPointEntry,
  HostExtensionContributionPointRegistryDefinition,
  HostExtensionContributionPointsRegistry,
  HostExtensionDesktopTabIcon,
  HostExtensionDesktopTabRuntimeIcon,
  HostInstalledExtension,
} from "./manifest/types.js";

export interface ContributionPointRegistryLogger {
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
  log?(...args: unknown[]): void;
}

export interface HostExtensionContributionPointStore extends HostExtensionContributionPointsRegistry {
  readonly initialized: boolean;
  sync(extensions: readonly HostInstalledExtension[]): void;
}

type ContributionPointListener = (
  entries: readonly HostExtensionContributionPointEntry<unknown>[],
) => void;

function cloneContributionValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneContributionValue(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    const cloned: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      Object.defineProperty(cloned, key, {
        value: cloneContributionValue(entry),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return cloned as T;
  }
  return value;
}

function cloneEntry<T>(
  entry: HostExtensionContributionPointEntry<T>,
): HostExtensionContributionPointEntry<T> {
  return Object.freeze({
    extensionId: entry.extensionId,
    extensionName: entry.extensionName,
    value: cloneContributionValue(entry.value),
  });
}

function cloneDefinition(
  definition: HostExtensionContributionPointRegistryDefinition,
): HostExtensionContributionPointRegistryDefinition {
  return Object.freeze({
    ...definition,
    ...(definition.icon ? { icon: { ...definition.icon } } : {}),
  });
}

function serializeEntriesSnapshot(
  entries: readonly HostExtensionContributionPointEntry<unknown>[] | undefined,
): string {
  if (!entries || entries.length === 0) {
    return "[]";
  }
  return JSON.stringify(entries);
}

function logWarning(logger: ContributionPointRegistryLogger | undefined, message: string): void {
  if (logger?.warn) {
    logger.warn(message);
    return;
  }
  if (logger?.error) {
    logger.error(message);
    return;
  }
  console.warn(message);
}

const EMPTY_ENTRIES: readonly HostExtensionContributionPointEntry<unknown>[] = Object.freeze([]);

interface ExtensionIconRoot {
  directoryPath: string;
  installedAtUnixMs: number;
}

type ResolvedImageIcon = Extract<HostExtensionDesktopTabRuntimeIcon, { type: "image" }>;

/**
 * In-memory registry of self-registered extension contribution points and
 * enabled contributors' payloads, with deterministic collision handling and
 * change notifications.
 */
export function createHostExtensionContributionPointStore(
  logger?: ContributionPointRegistryLogger,
): HostExtensionContributionPointStore {
  let initialized = false;
  let lastSyncedExtensions: readonly HostInstalledExtension[] | undefined;
  let definitions = new Map<string, HostExtensionContributionPointRegistryDefinition>();
  let extensionIconRoots = new Map<string, ExtensionIconRoot>();
  let entriesByPointId = new Map<string, readonly HostExtensionContributionPointEntry<unknown>[]>();
  let serializedByPointId = new Map<string, string>();
  let reportedCollisions = new Set<string>();
  let reportedMismatches = new Set<string>();
  const listenersByPointId = new Map<string, Set<ContributionPointListener>>();
  const iconCache = new Map<
    string,
    {
      extensionId: string;
      directoryPath: string;
      installedAtUnixMs: number;
      icon: ResolvedImageIcon | ReturnType<typeof inlineContributionIcon>;
    }
  >();

  function sync(extensions: readonly HostInstalledExtension[]): void {
    if (initialized && extensions === lastSyncedExtensions) {
      return;
    }

    const enabled = [...extensions]
      .filter((extension) => extension.enabled)
      .sort((left, right) => left.id.localeCompare(right.id, "en"));

    const nextDefinitions = new Map<string, HostExtensionContributionPointRegistryDefinition>();
    const nextCollisions = new Set<string>();
    for (const extension of enabled) {
      for (const point of extension.manifest.contributionPoints ?? []) {
        const existing = nextDefinitions.get(point.id);
        if (existing) {
          const collisionKey = `${point.id}:${existing.ownerExtensionId}:${extension.id}`;
          nextCollisions.add(collisionKey);
          if (!reportedCollisions.has(collisionKey)) {
            logWarning(
              logger,
              `[extensions][contribution-points] Duplicate contribution point "${point.id}" declared by "${extension.id}"; keeping "${existing.ownerExtensionId}".`,
            );
          }
          continue;
        }
        nextDefinitions.set(
          point.id,
          Object.freeze({
            id: point.id,
            mode: point.mode,
            displayName: point.displayName,
            ...(point.description ? { description: point.description } : {}),
            ...(point.icon ? { icon: { ...point.icon } } : {}),
            ownerExtensionId: extension.id,
            ownerExtensionName: extension.manifest.displayName,
          }),
        );
      }
    }

    const nextEntriesByPointId = new Map<string, HostExtensionContributionPointEntry<unknown>[]>();
    const nextMismatches = new Set<string>();

    const pushEntry = (
      pointId: string,
      extension: HostInstalledExtension,
      value: unknown,
    ): void => {
      let bucket = nextEntriesByPointId.get(pointId);
      if (!bucket) {
        bucket = [];
        nextEntriesByPointId.set(pointId, bucket);
      }
      bucket.push(
        Object.freeze({
          extensionId: extension.id,
          extensionName: extension.manifest.displayName,
          value: cloneContributionValue(value),
        }),
      );
    };

    for (const extension of enabled) {
      const custom = extension.manifest.contributes?.custom;
      if (!custom) {
        continue;
      }
      for (const [pointId, rawValue] of Object.entries(custom)) {
        const definition = nextDefinitions.get(pointId);
        if (definition?.mode === "list") {
          if (Array.isArray(rawValue)) {
            for (const item of rawValue) {
              pushEntry(pointId, extension, item);
            }
          } else {
            const mismatchKey = `${pointId}:${extension.id}:expected-list`;
            nextMismatches.add(mismatchKey);
            if (!reportedMismatches.has(mismatchKey)) {
              logWarning(
                logger,
                `[extensions][contribution-points] Contribution "${pointId}" from "${extension.id}" must be an array for list-mode point declared by "${definition.ownerExtensionId}".`,
              );
            }
          }
        } else if (definition?.mode === "declarative") {
          if (!Array.isArray(rawValue)) {
            pushEntry(pointId, extension, rawValue);
          } else {
            const mismatchKey = `${pointId}:${extension.id}:expected-declarative`;
            nextMismatches.add(mismatchKey);
            if (!reportedMismatches.has(mismatchKey)) {
              logWarning(
                logger,
                `[extensions][contribution-points] Contribution "${pointId}" from "${extension.id}" must be true or an object for declarative-mode point declared by "${definition.ownerExtensionId}".`,
              );
            }
          }
        } else if (Array.isArray(rawValue)) {
          for (const item of rawValue) {
            pushEntry(pointId, extension, item);
          }
        } else {
          pushEntry(pointId, extension, rawValue);
        }
      }
    }

    const frozenEntriesByPointId = new Map<
      string,
      readonly HostExtensionContributionPointEntry<unknown>[]
    >();
    for (const [pointId, entries] of nextEntriesByPointId) {
      frozenEntriesByPointId.set(pointId, Object.freeze(entries));
    }

    const changedListeners: Array<{
      pointId: string;
      listeners: ContributionPointListener[];
      entries: readonly HostExtensionContributionPointEntry<unknown>[];
    }> = [];
    const nextSerializedByPointId = new Map<string, string>();
    for (const [pointId, listeners] of listenersByPointId) {
      const previousSerialized =
        serializedByPointId.get(pointId) ?? serializeEntriesSnapshot(entriesByPointId.get(pointId));
      const nextEntries = frozenEntriesByPointId.get(pointId) ?? EMPTY_ENTRIES;
      const nextSerialized = serializeEntriesSnapshot(nextEntries);
      nextSerializedByPointId.set(pointId, nextSerialized);
      if (previousSerialized !== nextSerialized) {
        changedListeners.push({
          pointId,
          listeners: [...listeners],
          entries: nextEntries,
        });
      }
    }

    const nextExtensionIconRoots = new Map<string, ExtensionIconRoot>(
      enabled.map((item) => [
        item.id,
        { directoryPath: item.directoryPath, installedAtUnixMs: item.installedAtUnixMs },
      ]),
    );
    for (const [cacheKey, cached] of iconCache) {
      const current = nextExtensionIconRoots.get(cached.extensionId);
      if (
        !current ||
        current.directoryPath !== cached.directoryPath ||
        current.installedAtUnixMs !== cached.installedAtUnixMs
      ) {
        iconCache.delete(cacheKey);
      }
    }

    extensionIconRoots = nextExtensionIconRoots;
    definitions = nextDefinitions;
    entriesByPointId = frozenEntriesByPointId;
    serializedByPointId = nextSerializedByPointId;
    reportedCollisions = nextCollisions;
    reportedMismatches = nextMismatches;
    lastSyncedExtensions = extensions;
    initialized = true;

    for (const change of changedListeners) {
      for (const listener of change.listeners) {
        if (!listenersByPointId.get(change.pointId)?.has(listener)) {
          continue;
        }
        try {
          listener(Object.freeze(change.entries.map((entry) => cloneEntry(entry))));
        } catch (error) {
          logWarning(
            logger,
            `[extensions][contribution-points] onDidChange listener threw: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }

  return {
    get initialized() {
      return initialized;
    },
    sync,
    async resolveIcon(pointId, extensionId, iconPath) {
      const root = extensionIconRoots.get(extensionId);
      if (!root) return undefined;
      // Only top-level icons parsed by the manifest reader are public assets.
      // Never use an arbitrary filename supplied by the caller.
      for (const entry of entriesByPointId.get(pointId) ?? []) {
        if (entry.extensionId !== extensionId) continue;
        const icon = (entry.value as { icon?: HostExtensionDesktopTabIcon }).icon;
        if (icon?.type !== "file" || icon.path !== iconPath) continue;
        const cacheKey = `${extensionId}\0${root.directoryPath}\0${icon.path}\0${root.installedAtUnixMs}\0${icon.monochrome === true ? "1" : "0"}`;
        let cached = iconCache.get(cacheKey);
        if (!cached) {
          cached = { extensionId, ...root, icon: inlineContributionIcon(icon, root.directoryPath) };
          iconCache.set(cacheKey, cached);
        }
        const pending = cached.icon;
        if ("type" in pending) return { ...pending };
        // A sync can evict a pending read. Update only its own entry so a
        // late result cannot replace a newer installation or undo a disable.
        try {
          const resolved = await pending;
          if (resolved?.type !== "image") return undefined;
          cached.icon = resolved;
          return { ...resolved };
        } finally {
          if (cached.icon === pending && iconCache.get(cacheKey) === cached) {
            iconCache.delete(cacheKey);
          }
        }
      }
      return undefined;
    },
    list<T = unknown>(pointId: string): readonly HostExtensionContributionPointEntry<T>[] {
      const entries = entriesByPointId.get(pointId);
      if (!entries || entries.length === 0) {
        return EMPTY_ENTRIES as readonly HostExtensionContributionPointEntry<T>[];
      }
      return Object.freeze(
        entries.map((entry) => cloneEntry(entry as HostExtensionContributionPointEntry<T>)),
      );
    },
    onDidChange<T = unknown>(
      pointId: string,
      listener: (entries: readonly HostExtensionContributionPointEntry<T>[]) => void,
    ): () => void {
      let bucket = listenersByPointId.get(pointId);
      if (!bucket) {
        bucket = new Set();
        listenersByPointId.set(pointId, bucket);
      }
      // Wrap in a fresh closure so registering the same callback twice yields independent subscriptions.
      const wrapped: ContributionPointListener = (entries) => {
        listener(entries as readonly HostExtensionContributionPointEntry<T>[]);
      };
      bucket.add(wrapped);
      let active = true;
      return () => {
        if (!active) {
          return;
        }
        active = false;
        const current = listenersByPointId.get(pointId);
        if (!current) {
          return;
        }
        current.delete(wrapped);
        if (current.size === 0) {
          listenersByPointId.delete(pointId);
        }
      };
    },
    getDefinition(pointId: string): HostExtensionContributionPointRegistryDefinition | undefined {
      const definition = definitions.get(pointId);
      return definition ? cloneDefinition(definition) : undefined;
    },
    listDefinitions(): readonly HostExtensionContributionPointRegistryDefinition[] {
      return Object.freeze(
        [...definitions.values()]
          .sort((left, right) => left.id.localeCompare(right.id, "en"))
          .map((definition) => cloneDefinition(definition)),
      );
    },
  };
}

/**
 * Wrap a registry with an AbortSignal so subscriptions created by an activated
 * extension are automatically cleaned up when the extension is deactivated.
 */
export function createScopedContributionPointsRegistry(
  registry: HostExtensionContributionPointsRegistry,
  signal: AbortSignal,
): HostExtensionContributionPointsRegistry {
  return {
    list: <T = unknown>(pointId: string) => registry.list<T>(pointId),
    resolveIcon: async (pointId, extensionId, path) => {
      signal.throwIfAborted();
      const icon = await registry.resolveIcon(pointId, extensionId, path);
      signal.throwIfAborted();
      return icon;
    },
    getDefinition: (pointId: string) => registry.getDefinition(pointId),
    listDefinitions: () => registry.listDefinitions(),
    onDidChange<T = unknown>(
      pointId: string,
      listener: (entries: readonly HostExtensionContributionPointEntry<T>[]) => void,
    ): () => void {
      if (signal.aborted) {
        return () => {};
      }
      const unsubscribe = registry.onDidChange(pointId, listener);
      const cleanup = () => {
        unsubscribe();
        signal.removeEventListener("abort", cleanup);
      };
      signal.addEventListener("abort", cleanup, { once: true });
      return cleanup;
    },
  };
}
