import { resolveDirectModelCapability } from "@spiritagent/api/provider-readiness";
import type { ModelRef, ProviderInspectedInstanceDto } from "@spiritagent/api/types";

export function resolveComposerDirectMedia(
  activeModel: ModelRef,
  instances: readonly ProviderInspectedInstanceDto[] = [],
): "image" | "video" | undefined {
  const provider = instances.find((instance) => instance.id === activeModel.providerId);
  const model = provider?.models.find((entry) => entry.name === activeModel.name);
  return resolveDirectModelCapability(model?.profile, provider?.modelCapabilities)?.output;
}
