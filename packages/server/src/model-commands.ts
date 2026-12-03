import { readFile } from "node:fs/promises";
import path from "node:path";

import { listProviderPresets } from "@spiritagent/agent-core/provider-presets";
import { buildFormattedDisplayTitlesFromIds } from "@spiritagent/agent-core/model-catalog/id-display-title";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { hasStoredChatGptOAuthCredentials } from "@spiritagent/config/chatgpt-oauth";
import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import { resolveProviderApiKeyResolution } from "@spiritagent/config/credentials";
import {
  isLegacySpiritConfig,
  validateExtensionProviderConfigShell,
} from "@spiritagent/config/provider-config";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import {
  addModelCommand,
  addProviderModelsCommand,
  previewModelsCommand,
  removeModelCommand,
  disconnectProviderCommand,
  updateConfigCommand,
  type HostModelCommandContext,
} from "@spiritagent/sessions/host/host-model-commands";
import {
  loadConfig,
  loadHostMetadata,
  runWithSpiritDataDir,
} from "@spiritagent/sessions/host/storage";
import { buildModelCatalogHints } from "@spiritagent/sessions/host/model-config";
import {
  assertSpiritConfigSchemaVersion,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  validateSpiritConfig,
} from "@spiritagent/config";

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
    refreshModelKeyPresence: async () => {},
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
  const filePath = path.join(spiritDataDir, "config.json");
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
    if (
      raw &&
      !isLegacySpiritConfig(raw) &&
      Array.isArray(raw["providers"]) &&
      raw["providers"].length > 0
    ) {
      return validateExtensionProviderConfigShell(raw);
    }
    return loadConfig();
  }
  if (method === "host.validateConfig") {
    const config = params["config"];
    assertSpiritConfigSchemaVersion(config);
    if (
      typeof config === "object" &&
      config !== null &&
      !Array.isArray(config) &&
      !isLegacySpiritConfig(config) &&
      Array.isArray((config as Record<string, unknown>)["providers"]) &&
      ((config as Record<string, unknown>)["providers"] as unknown[]).length > 0
    ) {
      validateExtensionProviderConfigShell(config);
    } else {
      validateSpiritConfig(config);
    }
    return { ok: true };
  }
  if (method === "host.replaceConfig") {
    const incoming = params["config"];
    if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming)) {
      throw new Error("config must be a JSON object");
    }
    const filePath = path.join(spiritDataDir, "config.json");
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
      if (isLegacySpiritConfig(next)) {
        validateSpiritConfig(next);
      } else {
        validateExtensionProviderConfigShell(next);
      }
      await writeJsonAtomic(filePath, next);
      return next;
    });
    if (
      isLegacySpiritConfig(saved) ||
      (Array.isArray(saved["providers"]) && saved["providers"].length === 0)
    ) {
      return loadConfig();
    }
    return saved;
  }
  if (method === "host.listProviderPresets") {
    return listProviderPresets();
  }
  if (method === "host.buildModelDisplayTitles") {
    const profiles = (params["profiles"] as Array<Record<string, unknown>>) ?? [];
    const hints = buildModelCatalogHints(await loadConfig());
    const titles: Record<string, string> = {};
    const idsToFormat: string[] = [];
    for (const profile of profiles) {
      const providerId = String(profile["providerId"] ?? "");
      const apiBase = String(profile["apiBase"] ?? "");
      const name = String(profile["name"] ?? "");
      const catalog = hints.find(
        (hint) => hint.providerId === providerId && hint.apiBase === apiBase,
      )?.modelCatalog;
      const displayName = catalog?.find((entry) => entry.id === name)?.displayName?.trim();
      if (displayName && displayName !== name) {
        titles[name] = displayName;
      } else if (!name.includes("/")) {
        idsToFormat.push(name);
      }
    }
    return { ...titles, ...buildFormattedDisplayTitlesFromIds(idsToFormat) };
  }
  if (method === "host.hasProviderCredential") {
    const provider = params["provider"] as Record<string, unknown>;
    const providerId = String(provider["id"] ?? provider["providerId"] ?? "");
    const options = provider["options"] as { auth?: unknown } | undefined;
    if (options?.auth === "chatgpt-oauth") {
      return hasStoredChatGptOAuthCredentials(providerId);
    }
    return (
      resolveProviderApiKeyResolution({
        id: providerId,
        apiKey: (provider["apiKey"] ?? undefined) as never,
        apiKeyEnv: (provider["apiKeyEnv"] ?? undefined) as never,
        apiKeyKeyring: (provider["apiKeyKeyring"] ?? undefined) as never,
        credentials: (provider["credentials"] ?? undefined) as never,
      }).value !== undefined
    );
  }
  if (method === "host.previewModels") {
    return previewModelsCommand(params["request"] as never);
  }

  const workspaceRoot = String(params["workspaceRoot"] ?? "").trim();
  if (!workspaceRoot) {
    throw new Error("missing workspaceRoot");
  }
  const context = await createInitializedModelContext(workspaceRoot);
  const request = params["request"] as never;
  switch (method) {
    case "host.updateConfig":
      await updateConfigCommand(context, request);
      break;
    case "host.addModel":
      await addModelCommand(context, request);
      break;
    case "host.addProviderModels":
      await addProviderModelsCommand(context, request);
      break;
    case "host.removeModel":
      await removeModelCommand(context, request);
      break;
    case "host.disconnectProvider":
      await disconnectProviderCommand(context, request);
      break;
    default:
      throw new Error(`unknown model command: ${method}`);
  }
  return loadConfig();
}

async function createInitializedModelContext(
  workspaceRoot: string,
): Promise<HostModelCommandContext> {
  const [config, metadata] = await Promise.all([loadConfig(), loadHostMetadata(workspaceRoot)]);
  const context = modelContext();
  context.requireState = () => ({ workspaceRoot, workspaceBinding: "project", config, metadata });
  context.activeBundle = () => ({
    deferredRuntimeRefreshWhileBusy: false,
    activeModel: config.activeModel,
  });
  return context;
}
