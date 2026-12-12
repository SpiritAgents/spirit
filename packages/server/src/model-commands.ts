import { readFile } from "node:fs/promises";

import type { DesktopSnapshot, ProviderChangedNotification } from "@spiritagent/api/types";
import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import {
  applyProviderModelPreferencesPatch,
  getProviderModelPreferences,
  validateExtensionProviderConfigShell,
  withProviderModelPreferences,
  type ProviderInstanceConfigEntry,
} from "@spiritagent/config/provider-config";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import {
  updateConfigCommand,
  type HostModelCommandContext,
} from "@spiritagent/sessions/host/host-model-commands";
import {
  loadConfig,
  loadHostMetadata,
  runWithSpiritDataDir,
} from "@spiritagent/sessions/host/storage";
import {
  assertSpiritConfigSchemaVersion,
  configFilePath,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  validateSpiritConfig,
} from "@spiritagent/config";

import { parseUpdateConfigRequest } from "./daemon/rpc-validators.js";
import type { DaemonProviderRuntime } from "./provider-runtime.js";

export interface HostModelCommandOptions {
  providerRuntime?: Pick<DaemonProviderRuntime, "registry">;
  onProvidersChanged?: (change?: ProviderChangedNotification) => Promise<void>;
}

function modelContext(): HostModelCommandContext {
  return {
    runSerialized: (work) => work(),
    ensureInitialized: async () => {},
    requireState: () => {
      throw new Error("Model command state has not been initialized.");
    },
    activeBundle: () => ({}),
    isRuntimeBusy: () => false,
    refreshRuntime: async () => {},
    refreshActiveModelTransportConfig: async () => {},
    flushDeferredRuntimeRefreshIfIdle: async () => {},
    persistCurrentSessionIfNeeded: async () => {},
    clearActiveContextUsage: () => {},
    setLastRuntimeError: () => {},
    buildSnapshot: () => ({}) as DesktopSnapshot,
    disposeAllLspServices: async () => {},
    invalidateToolExecutors: () => {},
    applyWebToolExposureToRuntimes: async () => {},
    refreshLspSnapshot: async () => {},
  };
}

export async function executeHostModelCommand(
  method: string,
  params: Record<string, unknown>,
  spiritDataDir: string,
  options?: HostModelCommandOptions,
): Promise<unknown> {
  return runWithSpiritDataDir(spiritDataDir, () =>
    executeHostModelCommandInScope(method, params, spiritDataDir, options),
  );
}

async function readRawConfigRecord(
  spiritDataDir: string,
): Promise<Record<string, unknown> | undefined> {
  const filePath = configFilePath(spiritDataDir);
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    return typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function executeHostModelCommandInScope(
  method: string,
  params: Record<string, unknown>,
  spiritDataDir: string,
  options?: HostModelCommandOptions,
): Promise<unknown> {
  if (method === "host.getConfig") {
    const raw = await readRawConfigRecord(spiritDataDir);
    if (raw && Array.isArray(raw["providers"]) && raw["providers"].length > 0) {
      return validateExtensionProviderConfigShell(raw);
    }
    return loadConfig();
  }
  if (method === "host.validateConfig") {
    const config = params["config"];
    assertSpiritConfigSchemaVersion(config);
    validateSpiritConfig(config);
    return { ok: true };
  }
  if (method === "host.replaceConfig") {
    const incoming = params["config"];
    if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming)) {
      throw new Error("config must be a JSON object");
    }
    const filePath = configFilePath(spiritDataDir);
    const saved = await withSpiritConfigWriteLock(spiritDataDir, async () => {
      const current = (await readRawConfigRecord(spiritDataDir)) ?? {
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
      };
      // Never allow host.replaceConfig to overwrite `providers[]`; mutations to providers
      // must go through targeted `provider.*` RPCs.
      const preservedProviders = Array.isArray(current["providers"])
        ? structuredClone(current["providers"])
        : [];
      const next: Record<string, unknown> = {
        ...(incoming as Record<string, unknown>),
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: preservedProviders,
      };
      if (current["webHost"] !== undefined) {
        next["webHost"] = structuredClone(current["webHost"]);
      }
      validateExtensionProviderConfigShell(next);
      await writeJsonAtomic(filePath, next);
      return next;
    });
    if (Array.isArray(saved["providers"]) && saved["providers"].length === 0) {
      return loadConfig();
    }
    return saved;
  }

  const workspaceRoot = String(params["workspaceRoot"] ?? "").trim();
  if (!workspaceRoot) {
    throw new Error("missing workspaceRoot");
  }
  const mutatedProviderInstanceIds = new Set<string>();
  const context = await createInitializedModelContext(
    workspaceRoot,
    spiritDataDir,
    options,
    mutatedProviderInstanceIds,
  );
  try {
    switch (method) {
      case "host.updateConfig":
        await updateConfigCommand(context, parseUpdateConfigRequest(params["request"]));
        break;
      default:
        throw new Error(`unknown model command: ${method}`);
    }
  } finally {
    if (options?.onProvidersChanged) {
      for (const instanceId of mutatedProviderInstanceIds) {
        await options.onProvidersChanged({ reason: "config", instanceId });
      }
    }
  }
  return loadConfig();
}

async function createInitializedModelContext(
  workspaceRoot: string,
  spiritDataDir: string,
  options?: HostModelCommandOptions,
  mutatedProviderInstanceIds?: Set<string>,
): Promise<HostModelCommandContext> {
  const [config, metadata] = await Promise.all([loadConfig(), loadHostMetadata(workspaceRoot)]);
  const context = modelContext();
  context.requireState = () => ({ workspaceRoot, workspaceBinding: "project", config, metadata });
  context.activeBundle = () => ({
    activeModel: config.activeModel,
  });
  if (options?.providerRuntime) {
    const providerRuntime = options.providerRuntime;
    let inspectedPromise: ReturnType<typeof providerRuntime.registry.inspectInstances> | undefined;
    context.resolveInspectedModel = async (ref) => {
      inspectedPromise ??= providerRuntime.registry.inspectInstances(config);
      const instances = await inspectedPromise;
      const instance = instances.find(
        (item) => item.id === ref.providerId && item.enabled && item.status === "ready",
      );
      return instance?.models.find((entry) => entry.name === ref.name);
    };
  }
  context.updateProviderModelPreferences = async (instanceId, modelName, patch) => {
    const filePath = configFilePath(spiritDataDir);
    const nextPrefs = await withSpiritConfigWriteLock(spiritDataDir, async () => {
      const current = await readRawConfigRecord(spiritDataDir);
      if (!current || !Array.isArray(current["providers"])) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      const providers = current["providers"] as ProviderInstanceConfigEntry[];
      const idx = providers.findIndex((entry) => entry.id === instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      const prev = providers[idx]!;
      const nextPrefs = applyProviderModelPreferencesPatch(
        getProviderModelPreferences(prev, modelName),
        patch,
        "host.updateConfig.modelPatch",
      );
      const nextMap = withProviderModelPreferences(prev.modelPreferences, modelName, nextPrefs);
      const nextEntry: ProviderInstanceConfigEntry = { ...prev };
      if (nextMap !== undefined) {
        nextEntry.modelPreferences = nextMap;
      } else {
        delete nextEntry.modelPreferences;
      }
      const nextProviders = [...providers];
      nextProviders[idx] = nextEntry;
      const validated = validateExtensionProviderConfigShell({
        ...current,
        providers: nextProviders,
      });
      await writeJsonAtomic(filePath, validated);
      return nextPrefs;
    });
    mutatedProviderInstanceIds?.add(instanceId);
    return nextPrefs;
  };
  return context;
}
