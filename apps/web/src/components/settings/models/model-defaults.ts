import i18n from "@/lib/i18n";
import type { DesktopModelCapability, ModelRef } from "@/types";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import {
  emptyModelRef,
  isEmptyModelRef,
  isModelProfileUnknown,
  modelRefKey,
  modelRefsEqual,
  resolveNeutralModelProfile,
} from "@spiritagent/ui/model-picker";

export type ManualModelCapability = Exclude<DesktopModelCapability, "document">;

export const defaultCustomModelCapabilities: ManualModelCapability[] = ["languageModel", "image"];

export type SettingsModelProfile = ModelPickerModelProfile & {
  keyConfigured?: boolean;
};

export type ModelDefaultAssignments = {
  activeModel: boolean;
  imageGenerationModel: boolean;
  videoGenerationModel: boolean;
  secondaryLanguageModel: boolean;
};

export type ModelDefaultRole = keyof ModelDefaultAssignments;

export function settingsModelRef(model: SettingsModelProfile): ModelRef {
  return model.ref;
}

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

export const modelCapabilityOptions: Array<{
  value: ManualModelCapability;
  label: string;
  labelKey: string;
  summaryKey: string;
}> = [
  {
    value: "languageModel",
    label: "Language Model",
    labelKey: "settings.capabilityLanguageModelLabel",
    summaryKey: "settings.capabilityLanguageModel",
  },
  {
    value: "image",
    label: "Image",
    labelKey: "settings.capabilityImageLabel",
    summaryKey: "settings.capabilityImage",
  },
  {
    value: "audio",
    label: "Audio",
    labelKey: "settings.capabilityAudioLabel",
    summaryKey: "settings.capabilityAudio",
  },
  {
    value: "video",
    label: "Video",
    labelKey: "settings.capabilityVideoLabel",
    summaryKey: "settings.capabilityVideo",
  },
  {
    value: "imageGeneration",
    label: "Image generation",
    labelKey: "settings.capabilityImageGenerationLabel",
    summaryKey: "settings.capabilityImageGeneration",
  },
  {
    value: "videoGeneration",
    label: "Video generation",
    labelKey: "settings.capabilityVideoGenerationLabel",
    summaryKey: "settings.capabilityVideoGeneration",
  },
];

export function normalizeModelCapabilitySelection(
  values: readonly DesktopModelCapability[],
): ManualModelCapability[] {
  const allowed = new Set<DesktopModelCapability>(
    modelCapabilityOptions.map((option) => option.value),
  );
  const seen = new Set<ManualModelCapability>();
  const normalized: ManualModelCapability[] = [];
  for (const value of values) {
    if (!allowed.has(value)) {
      continue;
    }
    const capability = value as ManualModelCapability;
    if (seen.has(capability)) {
      continue;
    }
    seen.add(capability);
    normalized.push(capability);
  }
  return normalized.length > 0 ? normalized : [...defaultCustomModelCapabilities];
}

export function canAssignAsActiveModel(
  model: SettingsModelProfile,
  isCurrentActiveModel: boolean,
): boolean {
  if (isCurrentActiveModel) {
    return true;
  }
  if (isModelProfileUnknown(model)) {
    return false;
  }
  const capabilities = resolveNeutralModelProfile(model)?.capabilities;
  return capabilities === undefined || capabilities.includes("languageModel");
}

export function canAssignAsImageGenerationModel(
  model: SettingsModelProfile,
  isCurrentImageGenerationModel: boolean,
): boolean {
  if (isCurrentImageGenerationModel) {
    return true;
  }
  if (isModelProfileUnknown(model)) {
    return false;
  }
  return resolveNeutralModelProfile(model)?.capabilities?.includes("imageGeneration") === true;
}

export function canAssignAsVideoGenerationModel(
  model: SettingsModelProfile,
  isCurrentVideoGenerationModel: boolean,
): boolean {
  if (isCurrentVideoGenerationModel) {
    return true;
  }
  if (isModelProfileUnknown(model)) {
    return false;
  }
  return resolveNeutralModelProfile(model)?.capabilities?.includes("videoGeneration") === true;
}

export function canAssignAsSecondaryLanguageModel(
  model: SettingsModelProfile,
  isCurrentSecondaryLanguageModel: boolean,
): boolean {
  return canAssignAsActiveModel(model, isCurrentSecondaryLanguageModel);
}

export function getSupportedModelDefaultRoles(
  model: SettingsModelProfile,
  activeModel: ModelRef,
  imageGenerationModel: ModelRef | undefined,
  videoGenerationModel: ModelRef | undefined,
  secondaryLanguageModel: ModelRef | undefined,
): ModelDefaultRole[] {
  const modelRef = settingsModelRef(model);
  const roles: ModelDefaultRole[] = [];

  if (canAssignAsActiveModel(model, modelRefsEqual(modelRef, activeModel))) {
    roles.push("activeModel");
  }

  if (
    canAssignAsImageGenerationModel(
      model,
      imageGenerationModel !== undefined && modelRefsEqual(modelRef, imageGenerationModel),
    )
  ) {
    roles.push("imageGenerationModel");
  }

  if (
    canAssignAsVideoGenerationModel(
      model,
      videoGenerationModel !== undefined && modelRefsEqual(modelRef, videoGenerationModel),
    )
  ) {
    roles.push("videoGenerationModel");
  }

  if (
    canAssignAsSecondaryLanguageModel(
      model,
      secondaryLanguageModel !== undefined && modelRefsEqual(modelRef, secondaryLanguageModel),
    )
  ) {
    roles.push("secondaryLanguageModel");
  }

  return roles;
}

export function modelDefaultActionLabel(roles: readonly ModelDefaultRole[]): string {
  if (roles.length === 0) {
    return i18n.t("settings.noDefaultRoles");
  }

  if (roles.length === 1) {
    if (roles[0] === "activeModel") {
      return i18n.t("settings.setActiveModel");
    }
    if (roles[0] === "imageGenerationModel") {
      return i18n.t("settings.setImageGenModel");
    }
    if (roles[0] === "videoGenerationModel") {
      return i18n.t("settings.setVideoGenModel");
    }
    return i18n.t("settings.setSecondaryLanguageModel");
  }

  return i18n.t("settings.selectDefaultRole");
}

export { modelRefKey };
