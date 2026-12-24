import { createHmac, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { resolveModelDisplayTitle } from "@spiritagent/api/display-title";
import { modelRefKey, modelRefsEqual } from "@spiritagent/config";
import type { SpiritThreadModelSelection } from "@spiritagent/extension-sdk";
import {
  resolveDirectModelCapability,
  resolveEffectiveKnobs,
  validateModelCapabilityOptions,
  type ModelKnobSelection,
  type ResolvedModelCapability,
  type ResolvedModelProfile,
} from "@spiritagent/provider";
import { computeInstanceConfigHash, resolveCatalogModel } from "@spiritagent/provider-host";
import type { StoredSessionModel } from "@spiritagent/sessions/store/session-store";
import type { DaemonProviderRuntime } from "./provider-runtime.js";

export interface ThreadModelChange {
  providerDisplayName: string;
  modelDisplayName: string;
  previous: StoredSessionModel | undefined;
  model: StoredSessionModel & { instanceHash: string };
}

export function assertRecipientModel(
  expected: StoredSessionModel | undefined,
  actual: StoredSessionModel | undefined,
): void {
  if (!isDeepStrictEqual(expected, actual))
    throw new Error("The recipient's model changed. Retry the message.");
}

// A preview must refer to the exact route at delivery, even if the provider was reconfigured
// under the same ID. Use a process-local key to keep configuration fingerprints private.
const approvalKey = randomBytes(32);
export function threadApprovalToken(
  sender: string,
  recipient: string,
  current: StoredSessionModel | undefined,
  change: ThreadModelChange | undefined,
): string {
  return createHmac("sha256", approvalKey)
    .update(JSON.stringify([sender, recipient, current, change?.model]))
    .digest("base64url");
}

/** Only carry model-specific overrides across calls to the same exact model. */
export async function resolveThreadModel(
  runtime: DaemonProviderRuntime,
  input: SpiritThreadModelSelection,
  current: StoredSessionModel | undefined,
  lastInputTokens?: number,
  signal?: AbortSignal,
): Promise<ThreadModelChange | undefined> {
  const { model, effort, thinking, service_tier, mode, generation_options } = input;
  const implicit = [model, effort, thinking, service_tier, mode, generation_options].every(
    (value) => value === undefined,
  );
  if (implicit && !current) return undefined;
  if (
    [model, effort, service_tier, mode].some(
      (value) => value !== undefined && (typeof value !== "string" || !value.trim()),
    ) ||
    (thinking !== undefined && typeof thinking !== "boolean") ||
    (generation_options !== undefined &&
      (!generation_options ||
        typeof generation_options !== "object" ||
        Array.isArray(generation_options)))
  )
    throw new Error("Invalid model or options. See tools.spirit.models.");
  const selector = model ?? (current ? modelRefKey(current) : undefined);
  if (!selector) throw new Error("Choose an exact model ID from tools.spirit.models.");

  const config = await runtime.readExtensionConfigOrEmpty();
  if (implicit) {
    // Even a plain message would send the recipient's history to a reconfigured endpoint.
    const destination = config.providers.find((entry) => entry.id === current?.providerId);
    if (
      destination &&
      destination.enabled !== false &&
      current?.instanceHash === computeInstanceConfigHash(destination)
    )
      return undefined;
  }
  const { ref, profile, providerDisplayName, preferences, modelCapabilities } =
    await resolveCatalogModel(config, runtime.registry, selector, undefined, signal);
  const inherited = modelRefsEqual(current, ref) ? current : undefined;
  const options: ModelKnobSelection = {
    ...inherited?.options,
    ...(effort !== undefined ? { effort } : {}),
    ...(thinking !== undefined ? { thinkingEnabled: thinking } : {}),
    ...(service_tier !== undefined ? { serviceTier: service_tier } : {}),
    ...(mode !== undefined ? { mode } : {}),
  };
  const hasOptions = Object.keys(options).length > 0;
  const generationOptions = generation_options ?? inherited?.generationOptions;
  const selected: StoredSessionModel = {
    ...ref,
    ...(!implicit || current?.selectedByThread ? { selectedByThread: true } : {}),
    ...(hasOptions ? { options } : {}),
    ...(generationOptions ? { generationOptions } : {}),
  };
  validateThreadModel(selected, profile, modelCapabilities, preferences, lastInputTokens);
  const instance = config.providers.find((entry) => entry.id === ref.providerId);
  if (!instance) throw new Error(`Provider "${ref.providerId}" is no longer configured.`);
  return {
    providerDisplayName,
    modelDisplayName: resolveModelDisplayTitle({
      modelId: ref.name,
      catalogDisplayName: profile?.displayName ?? null,
      preserveRawIdWithoutCatalogDisplayName: ref.name.includes("/"),
    }),
    previous: current,
    model: { ...selected, instanceHash: computeInstanceConfigHash(instance) },
  };
}

/** Validate again when binding the actual turn. Catalog details and context length can change while queued. */
export function validateThreadModel(
  model: StoredSessionModel,
  profile: ResolvedModelProfile | undefined,
  modelCapabilities: readonly ResolvedModelCapability[] | undefined,
  preferences: ModelKnobSelection,
  lastInputTokens?: number,
): void {
  const id = modelRefKey(model);
  const { options, generationOptions } = model;
  const thinking = options?.thinkingEnabled;
  const serviceTier = options?.serviceTier;
  const direct = resolveDirectModelCapability(profile, modelCapabilities);
  if (profile && !profile.capabilities.includes("languageModel") && !direct)
    throw new Error(`Model "${id}" cannot run a thread. See tools.spirit.models.`);

  if (options && (!profile || direct))
    throw new Error(`Model "${id}" does not support chat options. See tools.spirit.models.`);
  if (!direct) {
    const effective = resolveEffectiveKnobs({
      profile,
      selection: { ...preferences, ...options },
      ...(lastInputTokens !== undefined ? { lastInputTokens } : {}),
    });
    if (thinking !== undefined && effective.thinking !== thinking)
      throw new Error(`Model "${id}" cannot use the requested thinking setting at this effort.`);
    if (serviceTier !== undefined && effective.serviceTier !== serviceTier)
      throw new Error(`Service tier "${serviceTier}" is unavailable at this context size.`);
  }
  if (direct) validateModelCapabilityOptions(direct, generationOptions ?? {});
  else if (generationOptions !== undefined)
    throw new Error(`Model "${id}" does not support generation_options in a thread.`);
}
