import type {
  ProviderAuthorizationStepDto,
  ProviderChangedNotification,
  ProviderInstanceSummaryDto,
} from "@spiritagent/api/types";
import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type {
  ExtensionSpiritConfigFile,
  ProviderInstanceConfigEntry,
  ProviderModelPreferencesPatch,
} from "@spiritagent/config/provider-config";
import { isJsonObject, type AuthorizationStep } from "@spiritagent/provider";
import {
  addManualModelsToInstance,
  connectProviderInstance,
  disconnectProviderInstance,
  removeManualModelFromInstance,
  updateModelPreferencesOnInstance,
  updateProviderInstance,
} from "@spiritagent/provider-host";
import {
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_CANCEL,
  PROVIDER_AUTH_POLL,
  PROVIDER_CONNECT,
  PROVIDER_DISCONNECT,
  PROVIDER_LIST_CATALOG,
  PROVIDER_LIST_INSTANCES,
  PROVIDER_MANUAL_MODELS_ADD,
  PROVIDER_MANUAL_MODELS_REMOVE,
  PROVIDER_MODELS_DESCRIBE,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
  PROVIDER_MODELS_UPDATE_PREFERENCES,
  PROVIDER_UPDATE_INSTANCE,
} from "./protocol/methods.js";
import {
  parseAddManualModelsRequest,
  parseConnectProviderInstanceRequest,
  parseDisconnectProviderInstanceRequest,
  parseUpdateProviderInstanceRequest,
} from "./daemon/rpc-validators.js";
import type { DaemonProviderRuntime } from "./provider-runtime.js";

export const PROVIDER_METHODS = new Set<string>([
  PROVIDER_LIST_CATALOG,
  PROVIDER_LIST_INSTANCES,
  PROVIDER_CONNECT,
  PROVIDER_UPDATE_INSTANCE,
  PROVIDER_DISCONNECT,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
  PROVIDER_MANUAL_MODELS_ADD,
  PROVIDER_MANUAL_MODELS_REMOVE,
  PROVIDER_MODELS_DESCRIBE,
  PROVIDER_MODELS_UPDATE_PREFERENCES,
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_POLL,
  PROVIDER_AUTH_CANCEL,
]);

export interface ProviderRpcContext {
  providerRuntime: DaemonProviderRuntime;
  /** Called whenever provider instances or credentials change so MCP gates, sessions, and clients refresh. */
  onProvidersChanged: (change?: ProviderChangedNotification) => Promise<void>;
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
  if (step.type === "failed") {
    const code = typeof step.code === "string" && step.code.trim() ? step.code.trim() : undefined;
    return {
      type: "failed",
      message: step.message,
      ...(code !== undefined ? { code } : {}),
    };
  }
  return structuredClone(step);
}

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
      const config: ExtensionSpiritConfigFile =
        read.kind === "extension"
          ? read.config
          : { schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION, providers: [] };
      const instances = await registry.inspectInstances(config, locale);
      providerRuntime.scheduleBackgroundCatalogRefreshIfNeeded(config, instances);
      return {
        instances,
        ...(config.activeModel ? { activeModel: config.activeModel } : {}),
      };
    }

    case PROVIDER_CONNECT: {
      const request = parseConnectProviderInstanceRequest(params);
      const result = await connectProviderInstance(registry, request);
      providerRuntime.clearBackgroundRefreshCooldown(result.instance.id);
      await onProvidersChanged({ reason: "config", instanceId: result.instance.id });
      return {
        instance: sanitizeInstanceSummary(result.instance),
        ...(result.suggestedModels ? { suggestedModels: result.suggestedModels } : {}),
        ...(result.config.activeModel ? { activeModel: result.config.activeModel } : {}),
      };
    }

    case PROVIDER_UPDATE_INSTANCE: {
      const request = parseUpdateProviderInstanceRequest(params);
      const result = await updateProviderInstance(registry, request);
      providerRuntime.clearBackgroundRefreshCooldown(result.instance.id);
      await onProvidersChanged({ reason: "config", instanceId: result.instance.id });
      return {
        instance: sanitizeInstanceSummary(result.instance),
        activeModelCleared: result.activeModelCleared,
      };
    }

    case PROVIDER_DISCONNECT: {
      const request = parseDisconnectProviderInstanceRequest(params);
      const result = await disconnectProviderInstance(registry, request);
      providerRuntime.clearBackgroundRefreshCooldown(request.instanceId);
      await onProvidersChanged({ reason: "config", instanceId: request.instanceId });
      return {
        removed: sanitizeInstanceSummary(result.removed),
        activeModelCleared: result.activeModelCleared,
        deletedCredentialSlots: result.deletedCredentialSlots,
      };
    }

    case PROVIDER_MODELS_LIST: {
      const instanceId = requiredString(params, "instanceId");
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const entry = config.providers.find((candidate) => candidate.id === instanceId);
      if (!entry) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      const instance = await registry.inspectInstance(config, instanceId);
      if (instance) {
        providerRuntime.scheduleBackgroundCatalogRefreshIfNeeded(config, [instance]);
      }
      return {
        instanceId,
        models: instance?.models ?? [],
        ...(instance?.catalog !== undefined ? { catalog: instance.catalog } : {}),
      };
    }

    case PROVIDER_MODELS_REFRESH: {
      const instanceId = requiredString(params, "instanceId");
      const force = params["force"] !== false;
      const config = await providerRuntime.readExtensionConfigOrEmpty();
      const entry = config.providers.find((candidate) => candidate.id === instanceId);
      if (!entry) {
        throw new Error(`Provider instance "${instanceId}" does not exist.`);
      }
      await registry.refreshCatalog(config, instanceId, {
        force,
        throwOnError: true,
      });
      const instance = await registry.inspectInstance(config, instanceId);
      return {
        instanceId,
        models: instance?.models ?? [],
        ...(instance?.catalog !== undefined ? { catalog: instance.catalog } : {}),
      };
    }

    case PROVIDER_MANUAL_MODELS_ADD: {
      const request = parseAddManualModelsRequest(params);
      const result = await addManualModelsToInstance(registry, request);
      await onProvidersChanged({ reason: "config", instanceId: request.instanceId });
      return {
        instance: sanitizeInstanceSummary(result.instance),
        added: result.added,
      };
    }

    case PROVIDER_MANUAL_MODELS_REMOVE: {
      const instanceId = requiredString(params, "instanceId");
      const modelName = requiredString(params, "modelName");
      const result = await removeManualModelFromInstance(registry, { instanceId, modelName });
      await onProvidersChanged({ reason: "config", instanceId });
      return {
        instance: sanitizeInstanceSummary(result.instance),
        removed: result.removed,
        activeModelCleared: result.activeModelCleared,
      };
    }

    case PROVIDER_MODELS_UPDATE_PREFERENCES: {
      const instanceId = requiredString(params, "instanceId");
      const modelName = requiredString(params, "modelName");
      const rawPatch = params["patch"];
      if (!isJsonObject(rawPatch)) {
        throw new Error("missing patch");
      }
      const result = await updateModelPreferencesOnInstance(registry, {
        instanceId,
        modelName,
        patch: rawPatch as ProviderModelPreferencesPatch,
      });
      await onProvidersChanged({ reason: "config", instanceId });
      return {
        instance: sanitizeInstanceSummary(result.instance),
        modelName: result.modelName,
        ...(result.preferences !== undefined ? { preferences: result.preferences } : {}),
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
      const explicitInstanceId = optionalString(params, "instanceId");
      const requestedSlug = optionalString(params, "requestedSlug");
      const loopbackAvailable = params["loopbackAvailable"] !== false;
      const rawConfig = isJsonObject(params["config"]) ? params["config"] : undefined;

      const begun = await auth.begin({
        extensionId,
        providerId,
        ...(explicitInstanceId !== undefined ? { instanceId: explicitInstanceId } : {}),
        ...(requestedSlug !== undefined ? { requestedSlug } : {}),
        ...(rawConfig !== undefined ? { config: rawConfig } : {}),
        loopbackAvailable,
      });
      const snapshot = auth.poll(begun.sessionId);
      if (snapshot?.status === "completed") {
        providerRuntime.clearBackgroundRefreshCooldown(begun.instanceId);
        await onProvidersChanged({ reason: "auth", instanceId: begun.instanceId });
      }
      return {
        sessionId: begun.sessionId,
        instanceId: begun.instanceId,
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
      const authorizationCode = params["authorizationCode"];
      if (authorizationCode !== undefined && (!advance || typeof authorizationCode !== "string")) {
        throw new Error("Authorization code requires an advancing poll and a string value.");
      }
      const confirmInstall = params["confirmInstall"];
      if (
        confirmInstall !== undefined &&
        (!advance || typeof confirmInstall !== "string" || authorizationCode !== undefined)
      ) {
        throw new Error(
          "Installation confirmation requires an advancing poll with only a request ID.",
        );
      }
      const reply =
        confirmInstall !== undefined
          ? { confirmInstall }
          : authorizationCode !== undefined
            ? { authorizationCode }
            : undefined;
      const existing = auth.poll(sessionId);
      if (!existing) {
        throw new Error(`Unknown provider authorization session: ${sessionId}`);
      }
      let step: AuthorizationStep | undefined = existing.lastStep;
      if (advance && (existing.status === "running" || reply !== undefined)) {
        step = await auth.nextStep(sessionId, reply);
      }
      const updated = auth.poll(sessionId) ?? existing;
      if (updated.status === "completed" && existing.status !== "completed") {
        providerRuntime.clearBackgroundRefreshCooldown(updated.instanceId);
        await onProvidersChanged({ reason: "auth", instanceId: updated.instanceId });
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

    default:
      throw new Error(`unknown provider method: ${method}`);
  }
}
