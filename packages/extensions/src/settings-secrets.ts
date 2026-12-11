import type {
  HostExtensionManifest,
  HostExtensionSecretsAccessor,
  HostExtensionSettingDefinition,
  HostExtensionSettingsAccessor,
  HostExtensionSettingsValues,
  HostInstalledExtension,
  UpdateExtensionSettingsRequest,
} from "./manifest/types.js";
import {
  createFileExtensionStateStore,
  type ExtensionManagementContext,
  type ExtensionSettingValue,
  type ExtensionStateStore,
} from "./storage.js";

export async function loadExtensionSettingsValues(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
): Promise<HostExtensionSettingsValues> {
  return loadSettingsValuesForExtension(extension, stateStore);
}

export async function saveExtensionSettingsValues(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
  request: Pick<UpdateExtensionSettingsRequest, "values">,
): Promise<HostExtensionSettingsValues> {
  return saveSettingsValuesForExtension(extension, stateStore, request.values);
}

export async function loadExtensionAuthorizationConfigurations(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  for (const authorization of extension.manifest.contributes?.authorizations ?? []) {
    if (authorization.secretSlots.length === 0) {
      result[authorization.id] = false;
      continue;
    }
    const configured = await Promise.all(
      authorization.secretSlots.map((key) => hasExtensionSecret(stateStore, extension.id, key)),
    );
    result[authorization.id] = configured.every(Boolean);
  }
  return result;
}

export function createSettingsAccessor(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
): HostExtensionSettingsAccessor {
  return {
    async get(key) {
      const values = await loadSettingsValuesForExtension(extension, stateStore);
      return values[key];
    },
    async getAll() {
      return loadSettingsValuesForExtension(extension, stateStore);
    },
    async set(key, value) {
      await saveSettingsValuesForExtension(extension, stateStore, { [key]: value });
    },
    async setAll(values) {
      return saveSettingsValuesForExtension(extension, stateStore, values);
    },
  };
}

export function createSecretsAccessor(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
  signal?: AbortSignal,
): HostExtensionSecretsAccessor {
  return {
    async get(key) {
      assertSecretSlot(extension.manifest, key);
      return stateStore.loadSecret?.(extension.id, key);
    },
    async has(key) {
      assertSecretSlot(extension.manifest, key);
      return hasExtensionSecret(stateStore, extension.id, key);
    },
    async set(key, value) {
      signal?.throwIfAborted();
      assertSecretSlot(extension.manifest, key);
      if (value.length === 0) {
        throw new Error(`Extension secret values must not be empty: ${key}`);
      }
      if (!stateStore.saveSecret) {
        throw new Error(
          `The current host does not implement extension secret storage: ${extension.id}`,
        );
      }
      await stateStore.saveSecret(extension.id, key, value);
    },
    async update(key, updater) {
      signal?.throwIfAborted();
      assertSecretSlot(extension.manifest, key);
      if (!stateStore.updateSecret) {
        throw new Error(
          `The current host does not implement extension secret storage: ${extension.id}`,
        );
      }
      const result = await stateStore.updateSecret(extension.id, key, async (current) => {
        signal?.throwIfAborted();
        const next = await updater(current);
        if (next?.length === 0) {
          throw new Error(`Extension secret values must not be empty: ${key}`);
        }
        return next;
      });
      signal?.throwIfAborted();
      return result;
    },
    async delete(key) {
      signal?.throwIfAborted();
      assertSecretSlot(extension.manifest, key);
      await stateStore.deleteSecret?.(extension.id, key);
    },
  };
}

export async function deleteExtensionSecretSlots(
  context: ExtensionManagementContext,
  extensionId: string,
  keys: readonly string[],
): Promise<void> {
  const stateStore = context.stateStore ?? createFileExtensionStateStore(context);
  if (!stateStore.deleteSecret) {
    return;
  }
  for (const key of new Set(keys)) {
    await stateStore.deleteSecret(extensionId, key);
  }
}

async function hasExtensionSecret(
  stateStore: ExtensionStateStore,
  extensionId: string,
  key: string,
): Promise<boolean> {
  if (stateStore.hasSecret) {
    return stateStore.hasSecret(extensionId, key);
  }
  if (stateStore.loadSecret) {
    return Boolean(await stateStore.loadSecret(extensionId, key));
  }
  return false;
}

function assertSecretSlot(manifest: HostExtensionManifest, key: string): void {
  if (!manifest.secretSlots?.includes(key)) {
    throw new Error(`The extension does not declare the secret slot: ${key}`);
  }
}

function normalizeSettingsValues(
  manifest: HostExtensionManifest,
  storedValues: HostExtensionSettingsValues,
): HostExtensionSettingsValues {
  const normalized: HostExtensionSettingsValues = {};

  for (const definition of manifest.settingsSchema ?? []) {
    const candidate = storedValues[definition.key];
    if (candidate !== undefined) {
      normalized[definition.key] = validateSettingValue(definition, candidate, false);
      continue;
    }

    if (definition.defaultValue !== undefined) {
      normalized[definition.key] = definition.defaultValue;
    }
  }

  return normalized;
}

async function loadSettingsValuesForExtension(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
): Promise<HostExtensionSettingsValues> {
  return normalizeSettingsValues(extension.manifest, await stateStore.loadSettings(extension.id));
}

async function saveSettingsValuesForExtension(
  extension: HostInstalledExtension,
  stateStore: ExtensionStateStore,
  incomingValues: HostExtensionSettingsValues,
): Promise<HostExtensionSettingsValues> {
  const currentValues = await stateStore.loadSettings(extension.id);
  const nextValues = mergeSettingsValues(extension.manifest, currentValues, incomingValues);
  await stateStore.saveSettings(extension.id, nextValues);
  return normalizeSettingsValues(extension.manifest, nextValues);
}

function mergeSettingsValues(
  manifest: HostExtensionManifest,
  currentValues: HostExtensionSettingsValues,
  incomingValues: HostExtensionSettingsValues,
): HostExtensionSettingsValues {
  const merged: HostExtensionSettingsValues = { ...currentValues };
  const definitions = new Map((manifest.settingsSchema ?? []).map((item) => [item.key, item]));

  for (const [key, rawValue] of Object.entries(incomingValues)) {
    const definition = definitions.get(key);
    if (!definition) {
      throw new Error(`The extension does not declare the setting: ${key}`);
    }

    if (rawValue === null) {
      if (definition.required && definition.defaultValue === undefined) {
        throw new Error(`Extension setting ${key} is required and cannot be cleared.`);
      }
      delete merged[key];
      continue;
    }

    merged[key] = validateSettingValue(definition, rawValue, true);
  }

  return merged;
}

function validateSettingValue(
  definition: HostExtensionSettingDefinition,
  value: ExtensionSettingValue,
  allowNull: boolean,
): ExtensionSettingValue {
  if (value === null) {
    if (allowNull) {
      return value;
    }
    throw new Error(`Extension setting ${definition.key} must not be empty.`);
  }

  if (definition.type === "string") {
    if (typeof value !== "string") {
      throw new Error(`Extension setting ${definition.key} must be a string.`);
    }
    if (definition.required && value.trim().length === 0) {
      throw new Error(`Extension setting ${definition.key} must not be empty.`);
    }
    return value;
  }

  if (definition.type === "boolean") {
    if (typeof value !== "boolean") {
      throw new Error(`Extension setting ${definition.key} must be a boolean.`);
    }
    return value;
  }

  if (definition.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Extension setting ${definition.key} must be a number.`);
    }
    return value;
  }

  if (typeof value !== "string") {
    throw new Error(`Extension setting ${definition.key} must be a string.`);
  }

  const options = definition.options?.map((option) => option.value) ?? [];
  if (options.length > 0 && !options.includes(value)) {
    throw new Error(`Extension setting ${definition.key} has an invalid value: ${value}`);
  }
  return value;
}
