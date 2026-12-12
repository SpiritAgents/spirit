import { readFile } from "node:fs/promises";

import type { DesktopSnapshot } from "@spiritagent/api/types";
import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import {
  applyProviderModelIntentPatch,
  validateExtensionProviderConfigShell,
  type ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import { ProviderModelNotFoundError } from "@spiritagent/provider-host";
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

function modelContext(): HostModelCommandContext {
  return {
    runSerialized: (work) => work(),
    ensureInitialized: async () => {},
    requireState: () => {
      throw new Error("Model command state has not been initialized.");
    },
    activeBundle: () => ({ deferredRuntimeRefreshWhileBusy: false }),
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
): Promise<unknown> {
  return runWithSpiritDataDir(spiritDataDir, () =>
    executeHostModelCommandInScope(method, params, spiritDataDir),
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
  const context = await createInitializedModelContext(workspaceRoot, spiritDataDir);
  switch (method) {
    case "host.updateConfig":
      await updateConfigCommand(context, parseUpdateConfigRequest(params["request"]));
      break;
    default:
      throw new Error(`unknown model command: ${method}`);
  }
  return loadConfig();
}

async function createInitializedModelContext(
  workspaceRoot: string,
  spiritDataDir: string,
): Promise<HostModelCommandContext> {
  const [config, metadata] = await Promise.all([loadConfig(), loadHostMetadata(workspaceRoot)]);
  const context = modelContext();
  context.requireState = () => ({ workspaceRoot, workspaceBinding: "project", config, metadata });
  context.activeBundle = () => ({
    deferredRuntimeRefreshWhileBusy: false,
    activeModel: config.activeModel,
  });
  context.updateProviderModel = async (instanceId, modelName, patch) => {
    const filePath = configFilePath(spiritDataDir);
    return withSpiritConfigWriteLock(spiritDataDir, async () => {
      const current = await readRawConfigRecord(spiritDataDir);
      if (!current || !Array.isArray(current["providers"])) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      const providers = current["providers"] as Array<Record<string, unknown>>;
      const idx = providers.findIndex((entry) => entry["id"] === instanceId);
      if (idx < 0) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      const prev = providers[idx]!;
      const prevModels = Array.isArray(prev["models"])
        ? (prev["models"] as ProviderModelIntentEntry[])
        : [];
      const modelIdx = prevModels.findIndex((candidate) => candidate.name === modelName);
      if (modelIdx < 0) {
        throw new ProviderModelNotFoundError(instanceId, modelName);
      }
      const updatedModel = applyProviderModelIntentPatch(
        prevModels[modelIdx]!,
        patch,
        "host.updateConfig.modelPatch",
      );
      const nextModels = [...prevModels];
      nextModels[modelIdx] = updatedModel;
      const nextProviders = [...providers];
      nextProviders[idx] = { ...prev, models: nextModels };
      const validated = validateExtensionProviderConfigShell({
        ...current,
        providers: nextProviders,
      });
      await writeJsonAtomic(filePath, validated);
      return updatedModel;
    });
  };
  return context;
}
