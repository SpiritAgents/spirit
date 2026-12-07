import { readFile } from "node:fs/promises";
import path from "node:path";

import { buildSpiritCoreHostPrompt } from "@spiritagent/agent-core";
import type {
  ProviderAuthorizationStepDto,
  ProviderInstanceSummaryDto,
} from "@spiritagent/api/types";
import {
  buildCodeCompletionSystemSections,
  buildCodeCompletionUserPrompt,
  CODE_COMPLETION_JSON_SCHEMA,
  CODE_COMPLETION_SCHEMA_NAME,
  validateCodeCompletionOutput,
} from "@spiritagent/code-completion";
import { isEmptyModelRef, SPIRIT_CONFIG_SCHEMA_VERSION, type ModelRef } from "@spiritagent/config";
import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import {
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
  type ProviderInstanceConfigEntry,
  type ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import {
  isJsonObject,
  type AuthorizationStep,
  type JsonObject,
  type ProviderAssetRef,
} from "@spiritagent/provider";
import {
  allocateInstanceId,
  connectProviderInstance,
  disconnectProviderInstance,
  ProviderModelNotFoundError,
  removeModelFromInstance,
  updateProviderInstance,
  type ConnectProviderInstanceRequest,
  type DisconnectProviderInstanceRequest,
  type UpdateProviderInstanceRequest,
} from "@spiritagent/provider-host";
import {
  buildWorktreeNamingPrompt,
  normalizeGeneratedWorktreeNames,
  type GeneratedWorktreeNames,
} from "@spiritagent/workspace/worktree-naming";

import {
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_CANCEL,
  PROVIDER_AUTH_POLL,
  PROVIDER_CODE_COMPLETION_ABORT,
  PROVIDER_CODE_COMPLETION_REQUEST,
  PROVIDER_CONNECT,
  PROVIDER_DISCONNECT,
  PROVIDER_LIST_CATALOG,
  PROVIDER_LIST_INSTANCES,
  PROVIDER_MEDIA_GENERATE_IMAGE,
  PROVIDER_MEDIA_GENERATE_VIDEO,
  PROVIDER_MODELS_ADD,
  PROVIDER_MODELS_DESCRIBE,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
  PROVIDER_MODELS_REMOVE,
  PROVIDER_MODELS_UPDATE,
  PROVIDER_TEST_CONNECTION,
  PROVIDER_UPDATE_INSTANCE,
  PROVIDER_WORKTREE_GENERATE_NAMES,
} from "./protocol/methods.js";
import type { DaemonProviderRuntime } from "./provider-runtime.js";

const CONFIG_FILE_NAME = "config.json";

const WORKTREE_NAMES_JSON_SCHEMA: JsonObject = {
  type: "object",
  additionalProperties: false,
  properties: {
    worktreeName: { type: "string", minLength: 1 },
    branchName: { type: "string", minLength: 1 },
  },
  required: ["worktreeName", "branchName"],
};

export interface GenerateWorktreeNamesWithProviderRequest {
  task: string;
  baseBranch: string;
  repoRoot: string;
  systemContext?: readonly string[];
  instanceId?: string;
  model?: string;
  fallbackModelRef?: ModelRef;
  signal?: AbortSignal;
}

export async function generateWorktreeNamesWithProvider(
  providerRuntime: DaemonProviderRuntime,
  request: GenerateWorktreeNamesWithProviderRequest,
): Promise<GeneratedWorktreeNames> {
  const config = await providerRuntime.readExtensionConfigOrEmpty();
  const secondaryRef =
    config.secondaryLanguageModel && !isEmptyModelRef(config.secondaryLanguageModel)
      ? config.secondaryLanguageModel
      : undefined;
  const activeRef =
    config.activeModel && !isEmptyModelRef(config.activeModel) ? config.activeModel : undefined;
  const fallbackRef = secondaryRef ?? activeRef ?? request.fallbackModelRef;
  const { instanceId, modelName } = resolveTargetModelRef(
    {
      ...(request.instanceId !== undefined ? { instanceId: request.instanceId } : {}),
      ...(request.model !== undefined ? { model: request.model } : {}),
    },
    fallbackRef,
    "worktree naming",
  );
  const defaultDisplayName = await resolveDefaultDisplayName(providerRuntime, config, instanceId);
  const prompt = buildWorktreeNamingPrompt({
    userPrompt: request.task,
    baseBranch: request.baseBranch,
    repoRoot: request.repoRoot,
  });
  const extraSystem = (request.systemContext ?? []).filter(
    (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
  );
  const generated = await providerRuntime.registry.generateJsonSchema(config, {
    instanceId,
    modelName,
    purpose: "utility",
    system: [buildSpiritCoreHostPrompt(modelName, defaultDisplayName), ...extraSystem],
    messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    schemaName: "worktree_names",
    schema: WORKTREE_NAMES_JSON_SCHEMA,
    knobsOverride: {},
    ...(request.signal ? { signal: request.signal } : {}),
  });
  const output = isJsonObject(generated.value) ? generated.value : {};
  return normalizeGeneratedWorktreeNames({
    worktreeName: output["worktreeName"],
    branchName: output["branchName"],
  });
}

export const PROVIDER_METHODS = new Set<string>([
  PROVIDER_LIST_CATALOG,
  PROVIDER_LIST_INSTANCES,
  PROVIDER_CONNECT,
  PROVIDER_UPDATE_INSTANCE,
  PROVIDER_DISCONNECT,
  PROVIDER_TEST_CONNECTION,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
  PROVIDER_MODELS_ADD,
  PROVIDER_MODELS_DESCRIBE,
  PROVIDER_MODELS_REMOVE,
  PROVIDER_MODELS_UPDATE,
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_POLL,
  PROVIDER_AUTH_CANCEL,
  PROVIDER_MEDIA_GENERATE_IMAGE,
  PROVIDER_MEDIA_GENERATE_VIDEO,
  PROVIDER_CODE_COMPLETION_REQUEST,
  PROVIDER_CODE_COMPLETION_ABORT,
  PROVIDER_WORKTREE_GENERATE_NAMES,
]);

const codeCompletionControllersByRuntime = new WeakMap<
  DaemonProviderRuntime,
  Map<string, AbortController>
>();

function codeCompletionControllersFor(
  providerRuntime: DaemonProviderRuntime,
): Map<string, AbortController> {
  let map = codeCompletionControllersByRuntime.get(providerRuntime);
  if (!map) {
    map = new Map<string, AbortController>();
    codeCompletionControllersByRuntime.set(providerRuntime, map);
  }
  return map;
}

export interface ProviderRpcContext {
  providerRuntime: DaemonProviderRuntime;
  /** Called whenever provider instances or credentials change so MCP gates and sessions refresh. */
  onProvidersChanged: () => Promise<void>;
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = optionalString(params, key);
  if (!value) {
    throw new Error(`missing ${key}`);
  }
  return value;
}

function sanitizeInstanceSummary(entry: ProviderInstanceConfigEntry): ProviderInstanceSummaryDto {
  const { credentials, ...rest } = entry;
  const credentialSlots = credentials ? Object.keys(credentials) : undefined;
  return {
    ...structuredClone(rest),
    ...(credentialSlots && credentialSlots.length > 0 ? { credentialSlots } : {}),
  };
}

function sanitizeAuthorizationStep(
  step: AuthorizationStep | undefined,
): ProviderAuthorizationStepDto | undefined {
  if (!step) {
    return undefined;
  }
  if (step.type === "completed") {
    return {
      type: "completed",
      ...(step.accountLabel !== undefined ? { accountLabel: step.accountLabel } : {}),
      credentialSlots: Object.keys(step.credentials),
      ...(step.configPatch !== undefined ? { configPatch: structuredClone(step.configPatch) } : {}),
    };
  }
  return structuredClone(step);
}

function extractRoleRefs(config: ExtensionSpiritConfigFile): {
  activeModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
} {
  return {
    ...(config.activeModel ? { activeModel: config.activeModel } : {}),
    ...(config.secondaryLanguageModel
      ? { secondaryLanguageModel: config.secondaryLanguageModel }
      : {}),
    ...(config.imageGenerationModel ? { imageGenerationModel: config.imageGenerationModel } : {}),
    ...(config.videoGenerationModel ? { videoGenerationModel: config.videoGenerationModel } : {}),
  };
}

async function readExtensionConfigForWrite(
  spiritDataDir: string,
): Promise<ExtensionSpiritConfigFile> {
  const filePath = path.join(spiritDataDir, CONFIG_FILE_NAME);
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    return validateExtensionProviderConfigShell(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
      };
    }
    throw error;
  }
}

async function resolveDefaultDisplayName(
  providerRuntime: DaemonProviderRuntime,
  config: ExtensionSpiritConfigFile,
  instanceId: string,
): Promise<string> {
  const entry = config.providers.find((candidate) => candidate.id === instanceId);
  if (!entry) {
    return instanceId;
  }
  const contributions = await providerRuntime.registry.listContributions("en-US");
  const match = contributions.find(
    (item) => item.extensionId === entry.extensionId && item.providerId === entry.provider,
  );
  return match?.defaultDisplayName ?? instanceId;
}

function resolveTargetModelRef(
  params: Record<string, unknown>,
  fallback: ModelRef | undefined,
  roleLabel: string,
): { instanceId: string; modelName: string } {
  const explicitInstanceId = optionalString(params, "instanceId");
  const explicitModel = optionalString(params, "model");
  const instanceId = explicitInstanceId ?? fallback?.providerId?.trim();
  const modelName = explicitModel ?? fallback?.name?.trim();
  if (!instanceId || !modelName) {
    throw new Error(`No ${roleLabel} model configured.`);
  }
  return { instanceId, modelName };
}

function parseAssetRefs(raw: unknown): ProviderAssetRef[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const refs: ProviderAssetRef[] = [];
  for (const item of raw) {
    if (!isJsonObject(item) || typeof item["id"] !== "string" || !item["id"].trim()) {
      continue;
    }
    refs.push({
      id: item["id"].trim(),
      ...(typeof item["mimeType"] === "string" && item["mimeType"].trim()
        ? { mimeType: item["mimeType"].trim() }
        : {}),
      ...(typeof item["filename"] === "string" && item["filename"].trim()
        ? { filename: item["filename"].trim() }
        : {}),
    });
  }
  return refs.length > 0 ? refs : undefined;
}

/** Handles all Daemon `provider.*` JSON-RPC methods. */
export async function handleProviderRpc(
  method: string,
  rawParams: unknown,
  context: ProviderRpcContext,
): Promise<unknown> {
  const params = (rawParams ?? {}) as Record<string, unknown>;
  const { providerRuntime, onProvidersChanged } = context;
  const { registry, auth } = providerRuntime;

  switch (method) {
    case PROVIDER_LIST_CATALOG: {
      const locale = optionalString(params, "locale");
      const items = await registry.listContributions(locale);
      return { items };
    }

    case PROVIDER_LIST_INSTANCES: {
      const locale = optionalString(params, "locale");
      const read = await providerRuntime.readConfig();
      const config =
        read.kind === "extension"
          ? read.config
          : { schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION, providers: [] };
      const instances = await registry.inspectInstances(config, locale);
      return {
        instances,
        ...extractRoleRefs(config),
      };
    }

    case PROVIDER_CONNECT: {
      const request = params as unknown as ConnectProviderInstanceRequest;
      const result = await connectProviderInstance(registry, request);
      await onProvidersChanged();
      return {
        instance: sanitizeInstanceSummary(result.instance),
        ...extractRoleRefs(result.config),
      };
    }

    case PROVIDER_UPDATE_INSTANCE: {
      const request = params as unknown as UpdateProviderInstanceRequest;
      const result = await updateProviderInstance(registry, request);
      await onProvidersChanged();
      return {
        instance: sanitizeInstanceSummary(result.instance),
        clearedRoles: result.clearedRoles,
      };
    }

    case PROVIDER_DISCONNECT: {
      const request = params as unknown as DisconnectProviderInstanceRequest;
      const result = await disconnectProviderInstance(registry, request);
      await onProvidersChanged();
      return {
        removed: sanitizeInstanceSummary(result.removed),
        clearedRoles: result.clearedRoles,
        deletedCredentialSlots: result.deletedCredentialSlots,
      };
    }

    case PROVIDER_TEST_CONNECTION: {
      const instanceId = requiredString(params, "instanceId");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      await registry.testInstanceConnection(config, instanceId);
      return { ok: true as const };
    }

    case PROVIDER_MODELS_LIST: {
      const instanceId = requiredString(params, "instanceId");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const entry = config.providers.find((candidate) => candidate.id === instanceId);
      if (!entry) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      const inspected = await registry.inspectInstances(config);
      const instance = inspected.find((candidate) => candidate.id === instanceId);
      const ext = await registry.extensionManager.get(entry.extensionId);
      const contribution = ext?.manifest.contributes?.providers?.find(
        (candidate) => candidate.id === entry.provider,
      );
      const fingerprint = contribution
        ? registry.computeInstanceCredentialFingerprint(entry, contribution)
        : undefined;
      const archiveRecord = await registry.archive.read(instanceId, fingerprint);
      return {
        instanceId,
        models: instance?.models ?? [],
        catalogModels: archiveRecord?.models ?? [],
        ...(archiveRecord !== undefined
          ? {
              fetchedAtUnixMs: archiveRecord.fetchedAtUnixMs,
              stale: !registry.archive.isFresh(archiveRecord, registry.now()),
            }
          : {}),
      };
    }

    case PROVIDER_MODELS_REFRESH: {
      const instanceId = requiredString(params, "instanceId");
      const force = params["force"] !== false;
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const record = await registry.refreshCatalog(config, instanceId, {
        force,
        throwOnError: true,
      });
      return {
        instanceId,
        models: record?.models ?? [],
        ...(record !== undefined ? { fetchedAtUnixMs: record.fetchedAtUnixMs } : {}),
      };
    }

    case PROVIDER_MODELS_ADD: {
      const instanceId = requiredString(params, "instanceId");
      const rawModels = Array.isArray(params["models"])
        ? (params["models"] as ProviderModelIntentEntry[])
        : [];
      const setActiveModel = params["setActiveModel"] as ModelRef | boolean | undefined;

      const filePath = path.join(providerRuntime.spiritDataDir, CONFIG_FILE_NAME);
      const { instance, added } = await withSpiritConfigWriteLock(
        providerRuntime.spiritDataDir,
        async () => {
          const current = await readExtensionConfigForWrite(providerRuntime.spiritDataDir);
          const idx = current.providers.findIndex((candidate) => candidate.id === instanceId);
          if (idx < 0) {
            throw new Error(`Provider instance "${instanceId}" does not exist.`);
          }
          const prev = current.providers[idx]!;
          const existingNames = new Set(prev.models.map((m) => m.name));
          const addedNames: string[] = [];
          const nextModels = [...prev.models];
          for (const model of rawModels) {
            const name = typeof model?.name === "string" ? model.name.trim() : "";
            if (!name || existingNames.has(name)) {
              continue;
            }
            existingNames.add(name);
            nextModels.push({ ...structuredClone(model), name });
            addedNames.push(name);
          }

          const nextEntry: ProviderInstanceConfigEntry = {
            ...prev,
            models: nextModels,
          };
          const nextProviders = [...current.providers];
          nextProviders[idx] = nextEntry;
          const nextConfig: ExtensionSpiritConfigFile = {
            ...current,
            providers: nextProviders,
          };

          if (setActiveModel === true) {
            if (isEmptyModelRef(nextConfig.activeModel) && nextEntry.models[0]) {
              nextConfig.activeModel = { providerId: instanceId, name: nextEntry.models[0].name };
            }
          } else if (setActiveModel && typeof setActiveModel === "object") {
            nextConfig.activeModel = setActiveModel;
          }

          const validated = validateExtensionProviderConfigShell(nextConfig);
          await writeJsonAtomic(filePath, validated);
          return { instance: nextEntry, added: addedNames };
        },
      );

      await onProvidersChanged?.();
      return {
        instance: sanitizeInstanceSummary(instance),
        added,
      };
    }

    case PROVIDER_MODELS_REMOVE: {
      const instanceId = requiredString(params, "instanceId");
      const modelName = requiredString(params, "modelName");
      const result = await removeModelFromInstance(registry, { instanceId, modelName });
      await onProvidersChanged?.();
      return {
        instance: sanitizeInstanceSummary(result.instance),
        removed: result.removed,
        clearedRoles: result.clearedRoles,
      };
    }

    case PROVIDER_MODELS_UPDATE: {
      const instanceId = requiredString(params, "instanceId");
      const rawModel = params["model"] as ProviderModelIntentEntry | undefined;
      if (!rawModel || typeof rawModel !== "object" || typeof rawModel.name !== "string") {
        throw new Error("missing model");
      }
      const modelName = rawModel.name.trim();
      if (!modelName) {
        throw new Error("missing model.name");
      }

      const filePath = path.join(providerRuntime.spiritDataDir, CONFIG_FILE_NAME);
      const { instance, model } = await withSpiritConfigWriteLock(
        providerRuntime.spiritDataDir,
        async () => {
          const current = await readExtensionConfigForWrite(providerRuntime.spiritDataDir);
          const idx = current.providers.findIndex((candidate) => candidate.id === instanceId);
          if (idx < 0) {
            throw new Error(`Provider instance "${instanceId}" does not exist.`);
          }
          const prev = current.providers[idx]!;
          const modelIdx = prev.models.findIndex((candidate) => candidate.name === modelName);
          if (modelIdx < 0) {
            throw new ProviderModelNotFoundError(instanceId, modelName);
          }
          const updatedModel: ProviderModelIntentEntry = {
            ...structuredClone(rawModel),
            name: modelName,
          };
          const nextModels = [...prev.models];
          nextModels[modelIdx] = updatedModel;
          const nextEntry: ProviderInstanceConfigEntry = {
            ...prev,
            models: nextModels,
          };
          const nextProviders = [...current.providers];
          nextProviders[idx] = nextEntry;
          const validated = validateExtensionProviderConfigShell({
            ...current,
            providers: nextProviders,
          });
          await writeJsonAtomic(filePath, validated);
          return { instance: nextEntry, model: updatedModel };
        },
      );

      await onProvidersChanged?.();
      return {
        instance: sanitizeInstanceSummary(instance),
        model,
      };
    }

    case PROVIDER_MODELS_DESCRIBE: {
      const instanceId = requiredString(params, "instanceId");
      const modelName = requiredString(params, "modelName");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const handle = await registry.getInstance(config, instanceId);
      const profile = handle.instance.describeModel?.(modelName);
      return profile !== undefined ? { profile } : {};
    }

    case PROVIDER_AUTH_BEGIN: {
      const extensionId = requiredString(params, "extensionId");
      const providerId = requiredString(params, "providerId");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const requestedSlug = optionalString(params, "requestedSlug");
      const instanceId =
        optionalString(params, "instanceId") ??
        allocateInstanceId(
          config.providers.map((entry) => entry.id),
          providerId,
          requestedSlug,
        );
      const loopbackAvailable = params["loopbackAvailable"] !== false;
      const rawConfig = isJsonObject(params["config"]) ? params["config"] : undefined;

      const begun = await auth.begin({
        extensionId,
        providerId,
        instanceId,
        ...(rawConfig !== undefined ? { config: rawConfig } : {}),
        loopbackAvailable,
      });
      const snapshot = auth.poll(begun.sessionId);
      if (snapshot?.status === "completed") {
        await onProvidersChanged();
      }
      return {
        sessionId: begun.sessionId,
        instanceId,
        status: snapshot?.status ?? "running",
        ...(begun.step !== undefined ? { step: sanitizeAuthorizationStep(begun.step) } : {}),
        ...(snapshot?.configPatch !== undefined
          ? { configPatch: structuredClone(snapshot.configPatch) }
          : {}),
      };
    }

    case PROVIDER_AUTH_POLL: {
      const sessionId = requiredString(params, "sessionId");
      const advance = params["advance"] !== false;
      const existing = auth.poll(sessionId);
      if (!existing) {
        throw new Error(`Unknown provider authorization session: ${sessionId}`);
      }
      let step: AuthorizationStep | undefined = existing.lastStep;
      if (advance && existing.status === "running") {
        step = await auth.nextStep(sessionId);
      }
      const updated = auth.poll(sessionId) ?? existing;
      if (updated.status === "completed" && existing.status !== "completed") {
        await onProvidersChanged();
      }
      const effectiveStep = step ?? updated.lastStep;
      return {
        sessionId: updated.sessionId,
        extensionId: updated.extensionId,
        providerId: updated.providerId,
        instanceId: updated.instanceId,
        status: updated.status,
        ...(effectiveStep !== undefined ? { step: sanitizeAuthorizationStep(effectiveStep) } : {}),
        ...(updated.configPatch !== undefined
          ? { configPatch: structuredClone(updated.configPatch) }
          : {}),
      };
    }

    case PROVIDER_AUTH_CANCEL: {
      const sessionId = requiredString(params, "sessionId");
      await auth.cancel(sessionId);
      return { ok: true as const };
    }

    case PROVIDER_MEDIA_GENERATE_IMAGE: {
      const prompt = requiredString(params, "prompt");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const { instanceId, modelName } = resolveTargetModelRef(
        params,
        config.imageGenerationModel,
        "image generation",
      );
      const size = optionalString(params, "size");
      const aspectRatio = optionalString(params, "aspectRatio");
      const outputFormat = optionalString(params, "outputFormat");
      const count =
        typeof params["count"] === "number" && Number.isFinite(params["count"])
          ? params["count"]
          : undefined;
      const referenceImages = parseAssetRefs(params["referenceImages"]);
      if (referenceImages) {
        for (const ref of referenceImages) {
          await providerRuntime.assets.validateRpcAssetRef(ref.id);
        }
      }

      return registry.generateImage(config, {
        instanceId,
        model: modelName,
        prompt,
        ...(size !== undefined ? { size } : {}),
        ...(aspectRatio !== undefined ? { aspectRatio } : {}),
        ...(count !== undefined ? { count } : {}),
        ...(outputFormat !== undefined ? { outputFormat } : {}),
        ...(referenceImages !== undefined ? { referenceImages } : {}),
      });
    }

    case PROVIDER_MEDIA_GENERATE_VIDEO: {
      const prompt = requiredString(params, "prompt");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const { instanceId, modelName } = resolveTargetModelRef(
        params,
        config.videoGenerationModel,
        "video generation",
      );
      const durationSeconds =
        typeof params["durationSeconds"] === "number" && Number.isFinite(params["durationSeconds"])
          ? params["durationSeconds"]
          : undefined;
      const aspectRatio = optionalString(params, "aspectRatio");
      const resolution = optionalString(params, "resolution");
      const referenceImages = parseAssetRefs(params["referenceImages"]);
      if (referenceImages) {
        for (const ref of referenceImages) {
          await providerRuntime.assets.validateRpcAssetRef(ref.id);
        }
      }

      return registry.generateVideo(config, {
        instanceId,
        model: modelName,
        prompt,
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(aspectRatio !== undefined ? { aspectRatio } : {}),
        ...(resolution !== undefined ? { resolution } : {}),
        ...(referenceImages !== undefined ? { referenceImages } : {}),
      });
    }

    case PROVIDER_CODE_COMPLETION_REQUEST: {
      const workspaceRoot = requiredString(params, "workspaceRoot");
      const relativePath = requiredString(params, "relativePath");
      const documentText = typeof params["documentText"] === "string" ? params["documentText"] : "";
      const cursorLine =
        typeof params["cursorLine"] === "number" && Number.isFinite(params["cursorLine"])
          ? params["cursorLine"]
          : 1;
      const cursorColumn =
        typeof params["cursorColumn"] === "number" && Number.isFinite(params["cursorColumn"])
          ? params["cursorColumn"]
          : 1;
      const languageId = optionalString(params, "languageId");
      const recentEditsText =
        typeof params["recentEditsText"] === "string" ? params["recentEditsText"] : "";
      const recentEditsTruncated = params["recentEditsTruncated"] === true;
      const requestId = optionalString(params, "requestId");

      const controllers = codeCompletionControllersFor(providerRuntime);
      const controller = new AbortController();
      if (requestId) {
        controllers.get(requestId)?.abort();
        controllers.set(requestId, controller);
      }

      try {
        const config = await providerRuntime.readExtensionConfigOrEmpty();
        const fallbackRef = config.secondaryLanguageModel ?? config.activeModel;
        const { instanceId, modelName } = resolveTargetModelRef(
          params,
          fallbackRef,
          "code completion",
        );
        const defaultDisplayName = await resolveDefaultDisplayName(
          providerRuntime,
          config,
          instanceId,
        );
        const userPrompt = buildCodeCompletionUserPrompt({
          context: {
            workspaceRoot,
            relativePath,
            languageId: languageId ?? "plaintext",
            documentText,
            cursorLine,
            cursorColumn,
          },
          recentEditsText,
          recentEditsTruncated,
        });
        const system = buildCodeCompletionSystemSections(modelName, defaultDisplayName);
        const generated = await registry.generateJsonSchema(config, {
          instanceId,
          modelName,
          purpose: "code-completion",
          system,
          messages: [{ role: "user", content: [{ type: "text", text: userPrompt }] }],
          schemaName: CODE_COMPLETION_SCHEMA_NAME,
          schema: CODE_COMPLETION_JSON_SCHEMA,
          knobsOverride: {},
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          return { operations: [] };
        }
        const validated = validateCodeCompletionOutput(generated.value);
        return validated ?? { operations: [] };
      } catch (error) {
        if (controller.signal.aborted) {
          return { operations: [] };
        }
        throw error;
      } finally {
        if (requestId && controllers.get(requestId) === controller) {
          controllers.delete(requestId);
        }
      }
    }

    case PROVIDER_CODE_COMPLETION_ABORT: {
      const requestId = optionalString(params, "requestId");
      const controllers = codeCompletionControllersFor(providerRuntime);
      if (requestId) {
        const active = controllers.get(requestId);
        if (active) {
          controllers.delete(requestId);
          active.abort();
          return { aborted: true };
        }
        return { aborted: false };
      }
      return { aborted: false };
    }

    case PROVIDER_WORKTREE_GENERATE_NAMES: {
      const task = typeof params["task"] === "string" ? params["task"] : "";
      const baseBranch = requiredString(params, "baseBranch");
      const repoRoot = requiredString(params, "repoRoot");
      const extraSystem = Array.isArray(params["systemContext"])
        ? params["systemContext"].filter(
            (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
          )
        : [];
      const explicitInstanceId = optionalString(params, "instanceId");
      const explicitModel = optionalString(params, "model");
      return generateWorktreeNamesWithProvider(providerRuntime, {
        task,
        baseBranch,
        repoRoot,
        systemContext: extraSystem,
        ...(explicitInstanceId !== undefined ? { instanceId: explicitInstanceId } : {}),
        ...(explicitModel !== undefined ? { model: explicitModel } : {}),
      });
    }

    default:
      throw new Error(`unknown provider method: ${method}`);
  }
}
