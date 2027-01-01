import { modelRefKey, type ModelRef } from "@spiritagent/config";
import type { ExtensionSpiritConfigCore } from "@spiritagent/config/provider-config";
import {
  resolveModelOperations,
  supportsConversationModel,
  type ModelKnobSelection,
  type ResolvedModelProfile,
  type ResolvedModelCapability,
} from "@spiritagent/provider";
import type { InspectedProviderInstance, ProviderHostRegistry } from "./registry.js";

type CatalogRegistry = Pick<ProviderHostRegistry, "inspectInstances">;
type ModelResolver = Pick<ProviderHostRegistry, "inspectInstances" | "refreshCatalog">;

export interface CatalogModel {
  id: string;
  ref: ModelRef;
  providerDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  preferences: ModelKnobSelection;
  operations?: Omit<ResolvedModelCapability, "headlines">[];
}

export interface ResolvedCatalogModel extends CatalogModel {
  modelCapabilities: InspectedProviderInstance["modelCapabilities"];
}

/** Never pass the raw preferences object (which can include a profile override) to extensions. */
export function modelKnobSelection(preferences?: ModelKnobSelection): ModelKnobSelection {
  return {
    ...(preferences?.effort !== undefined ? { effort: preferences.effort } : {}),
    ...(preferences?.thinkingEnabled !== undefined
      ? { thinkingEnabled: preferences.thinkingEnabled }
      : {}),
    ...(preferences?.serviceTier !== undefined ? { serviceTier: preferences.serviceTier } : {}),
    ...(preferences?.mode !== undefined ? { mode: preferences.mode } : {}),
  };
}

function isReady(instance: InspectedProviderInstance): boolean {
  return (
    instance.enabled &&
    instance.status === "ready" &&
    instance.credentialsConfigured &&
    !instance.configErrors.length
  );
}

/** Resolve against the same effective, local snapshot for discovery and dispatch. */
function* catalogEntries(instances: readonly InspectedProviderInstance[], selector?: string) {
  for (const instance of instances) {
    if (!isReady(instance)) continue;
    for (const model of instance.models) {
      if (
        !model.profile &&
        !supportsConversationModel(model, {
          capabilities: instance.contribution?.capabilities ?? [],
        })
      )
        continue;
      const ref = { providerId: instance.id, name: model.name };
      const id = modelRefKey(ref);
      if (selector !== undefined && selector !== id) continue;
      const modelCapabilities = resolveModelOperations(model.profile, instance.modelCapabilities);
      const operations = modelCapabilities.map(
        ({
          id,
          extensionId,
          displayName,
          description,
          tool,
          output,
          referenceImages,
          optionsSchema,
        }) => ({
          id,
          extensionId,
          displayName,
          description,
          tool,
          output,
          ...(referenceImages ? { referenceImages } : {}),
          ...(optionsSchema ? { optionsSchema } : {}),
        }),
      );
      const entry: CatalogModel = {
        ...(operations.length ? { operations } : {}),
        id,
        ref,
        providerDisplayName:
          instance.label ?? instance.contribution?.defaultDisplayName ?? instance.id,
        profile: model.profile,
        preferences: modelKnobSelection(model.preferences),
      };
      yield { entry, modelCapabilities };
    }
  }
}

export async function listModelCatalog(
  config: ExtensionSpiritConfigCore,
  registry: CatalogRegistry,
): Promise<CatalogModel[]> {
  const instances = await registry.inspectInstances(config, "en-US");
  return structuredClone(Array.from(catalogEntries(instances), ({ entry }) => entry));
}

/**
 * Match the entire catalog ID, including names containing "::". Never guess a provider
 * from a partial name or choose the first instance when two IDs are indistinguishable.
 */
export async function resolveCatalogModel(
  config: ExtensionSpiritConfigCore,
  registry: ModelResolver,
  selector: string,
  capability?: string,
  signal?: AbortSignal,
): Promise<ResolvedCatalogModel> {
  signal?.throwIfAborted();
  const id = selector.trim();
  const providers = config.providers.filter(
    (entry) => id.startsWith(`${entry.id}::`) && id.length > entry.id.length + 2,
  );
  const scopedConfig = { ...config, providers };
  const inspect = () => registry.inspectInstances(scopedConfig, "en-US", { exactModelId: id });
  let instances = await inspect();
  // An exact ID can come from a previous turn while the provider is still starting.
  // Join only its initial catalog request. Discovery and known manual models stay local.
  const target = providers.length === 1 ? instances[0] : undefined;
  if (
    target &&
    target.id === providers[0]?.id &&
    isReady(target) &&
    (target.catalog?.state === "unloaded" || target.catalog?.state === "loading") &&
    !target.models.some((model) => modelRefKey({ providerId: target.id, name: model.name }) === id)
  ) {
    await registry.refreshCatalog(scopedConfig, target.id, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    instances = await inspect();
  }
  let result: ResolvedCatalogModel | undefined;
  for (const { entry, modelCapabilities } of catalogEntries(instances, id)) {
    if (result) throw new Error(`Ambiguous model ID "${id}".`);
    result = { ...entry, modelCapabilities };
  }
  if (!result) throw new Error(`Unknown or unavailable model ID "${id}".`);
  if (capability && !(result.profile?.capabilities ?? ["languageModel"]).includes(capability)) {
    throw new Error(`Model "${id}" does not support ${capability}.`);
  }
  return result;
}
