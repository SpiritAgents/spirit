import type { ModelRef, ProviderContributionSummaryDto } from "@spiritagent/api/types";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { emptyModelRef, isEmptyModelRef } from "@spiritagent/ui/model-picker";

export type ManualModelProvider = Pick<
  ProviderContributionSummaryDto,
  "capabilities" | "modelCapabilities"
>;

export function defaultCustomModelCapabilities(provider: ManualModelProvider): string[] {
  if (provider.capabilities.includes("chat") || provider.capabilities.includes("harness"))
    return ["languageModel", "image"];
  const operation = provider.modelCapabilities?.[0];
  return operation ? [operation.id] : [];
}

export type SettingsModelProfile = ModelPickerModelProfile;

export function resolveEffectiveModelRef(
  settingsRef: ModelRef | undefined,
  snapshotRef: ModelRef | undefined,
): ModelRef {
  if (settingsRef && !isEmptyModelRef(settingsRef)) {
    return settingsRef;
  }
  if (snapshotRef && !isEmptyModelRef(snapshotRef)) {
    return snapshotRef;
  }
  return emptyModelRef();
}
