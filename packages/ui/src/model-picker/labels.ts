import { createContext, useContext } from "react";

import type { LabelTranslator } from "../composer/labels.js";
import { modelEffortOptionLabel } from "./model-picker-controls.js";
import type { EffortToken, ModelServiceTier } from "./types.js";

/** All user-visible copy of the model picker family; hosts localize via their i18n. */
export type ModelPickerLabels = {
  selectModel: string;
  searchModels: string;
  noMatches: string;
  noModelsAvailable: string;
  thinking: string;
  notThinking?: string;
  thinkingRequiredForEffort: string;
  effort: string;
  /** Label of a reasoning effort token (dropdown options and trigger suffix). */
  effortValue?: (effort: EffortToken) => string;
  mode: string;
  /** Label of a profile-declared mode value (dropdown options and trigger suffix). */
  modeValue: (mode: string) => string;
  serviceTier: string;
  /** Label of a tier value (dropdown options, switch labels, trigger suffix). */
  serviceTierValue: (tier: ModelServiceTier) => string;
  /** Availability hint when a tier's maxInputTokens excludes the current conversation size. */
  serviceTierInputLimit: (input: { tierLabel: string; tokensLabel: string }) => string;
  /** Warning when a stored knob selection is outside the model's declared profile. */
  knobOutOfRange: string;
  /** Badge label when a model's capability profile is explicitly unknown. */
  unknownCapabilities: string;
  /** Tooltip/hint shown when the referenced model is no longer available. */
  modelUnavailableHint: string;
  capability: (capability: string) => string;
  detailContext: string;
  detailMaxOutput: string;
  detailBaseModel: string;
  detailInputModalities: string;
  detailOutputModalities: string;
  detailSamplingParameters: string;
  detailReasoningField: string;
  detailInput: string;
  detailOutput: string;
  detailCachedInput: string;
  detailImage: string;
  detailRequest: string;
  detailVideo: string;
  detailArchitecture: string;
  detailTokenizer: string;
  detailInstructType: string;
  detailQuantization: string;
  detailRegions: string;
  detailTokenRate: string;
  detailRequestRate: string;
  detailBurstRatio: string;
  detailFeatures: string;
  detailPerMinute: string;
  detailImageInput: string;
  detailLongContext: string;
  detailImageQuality: (quality: string) => string;
  detailPerImage: (value: string) => string;
  detailDataPolicy: string;
  detailAudioSupport: string;
  detailDataPolicyStandard: string;
  detailDataPolicyContributor: string;
  detailAudioSupportPartial: string;
  /** Catalog detail / pricing line templates (values are pre-formatted). */
  detailPricingInput: (value: string) => string;
  detailPricingOutput: (value: string) => string;
  detailPricingImage: (value: string) => string;
  detailPricingRequest: (value: string) => string;
  detailPricingImageMegapixel: (value: string) => string;
  detailPricingExample: (value: string, description: string) => string;
  detailVideoPerSecond: (value: string) => string;
  detailVideoResolutionWithAudio: (resolution: string) => string;
};

const ModelPickerLabelsContext = createContext<ModelPickerLabels | null>(null);

export const ModelPickerLabelsProvider = ModelPickerLabelsContext.Provider;

export function useModelPickerLabels(): ModelPickerLabels {
  const labels = useContext(ModelPickerLabelsContext);
  if (!labels) {
    throw new Error("ModelPickerLabelsProvider is missing: the host must localize the picker");
  }
  return labels;
}

/** Capability badges on the model detail panel: capability id → i18n key + English default. */
const CAPABILITY_LABEL_KEYS: Record<string, { key: string; defaultValue: string }> = {
  languageModel: { key: "settings.capabilityLanguageModelLabel", defaultValue: "Language Model" },
  image: { key: "settings.capabilityImageLabel", defaultValue: "Image" },
  video: { key: "settings.capabilityVideoLabel", defaultValue: "Video" },
  audio: { key: "settings.capabilityAudioLabel", defaultValue: "Audio" },
  document: { key: "settings.capabilityDocumentLabel", defaultValue: "Document" },
};

function formatTokenFallback(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) {
    return token;
  }
  return trimmed
    .split(/[-_\s]+/u)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

export function buildModelPickerLabels(t: LabelTranslator): ModelPickerLabels {
  return {
    selectModel: t("app.selectModel"),
    searchModels: t("app.searchModels"),
    noMatches: t("app.noMatches"),
    noModelsAvailable: t("app.noModelsAvailable"),
    thinking: t("app.modelPickerThinking"),
    notThinking: t("app.modelPickerNotThinking", { defaultValue: "No Thinking" }),
    thinkingRequiredForEffort: t("app.modelPickerThinkingRequiredForEffort"),
    effort: t("app.modelPickerEffort"),
    effortValue: (effort) =>
      t(`app.modelPickerEffortValues.${effort}`, {
        defaultValue: modelEffortOptionLabel(effort),
      }),
    mode: t("app.modelPickerMode", { defaultValue: "Mode" }),
    modeValue: (mode) => {
      if (mode === "default") {
        return t("app.modelPickerServiceTierValues.default", { defaultValue: "Default" });
      }
      if (mode === "standard") {
        return t("app.modelPickerReasoningModeStandard", { defaultValue: "Standard" });
      }
      if (mode === "pro") {
        return t("app.modelPickerReasoningModePro", { defaultValue: "Pro" });
      }
      return formatTokenFallback(mode);
    },
    serviceTier: t("app.modelPickerServiceTier"),
    serviceTierValue: (tier) =>
      t(`app.modelPickerServiceTierValues.${tier}`, { defaultValue: formatTokenFallback(tier) }),
    serviceTierInputLimit: ({ tierLabel, tokensLabel }) =>
      t("app.modelPickerServiceTierInputLimit", { tier: tierLabel, tokens: tokensLabel }),
    knobOutOfRange: t("app.modelPickerKnobOutOfRange", {
      defaultValue: "Current selection is not supported by this model. Choose a valid option.",
    }),
    unknownCapabilities: t("settings.unknownCapabilities", {
      defaultValue: "Unknown Capabilities",
    }),
    modelUnavailableHint: t("settings.modelUnavailableHint", {
      defaultValue: "This model is no longer available. Select another model to continue.",
    }),
    capability: (capability) => {
      const entry = Object.hasOwn(CAPABILITY_LABEL_KEYS, capability)
        ? CAPABILITY_LABEL_KEYS[capability]
        : undefined;
      return entry ? t(entry.key, { defaultValue: entry.defaultValue }) : capability;
    },
    detailContext: t("settings.modelDetailLabelContext"),
    detailMaxOutput: t("settings.modelDetailLabelMaxOutput"),
    detailBaseModel: t("settings.modelDetailLabelBaseModel"),
    detailInputModalities: t("settings.modelDetailLabelInputModalities"),
    detailOutputModalities: t("settings.modelDetailLabelOutputModalities"),
    detailSamplingParameters: t("settings.modelDetailLabelSamplingParameters"),
    detailReasoningField: t("settings.modelDetailLabelReasoningField"),
    detailInput: t("settings.modelDetailLabelInput"),
    detailOutput: t("settings.modelDetailLabelOutput"),
    detailCachedInput: t("settings.modelDetailLabelCachedInput"),
    detailImage: t("settings.modelDetailLabelImage"),
    detailRequest: t("settings.modelDetailLabelRequest"),
    detailVideo: t("settings.modelDetailLabelVideo"),
    detailArchitecture: t("settings.modelDetailLabelArchitecture"),
    detailTokenizer: t("settings.modelDetailLabelTokenizer"),
    detailInstructType: t("settings.modelDetailLabelInstructType"),
    detailQuantization: t("settings.modelDetailLabelQuantization"),
    detailRegions: t("settings.modelDetailLabelRegions"),
    detailTokenRate: t("settings.modelDetailLabelTokenRate"),
    detailRequestRate: t("settings.modelDetailLabelRequestRate"),
    detailBurstRatio: t("settings.modelDetailLabelBurstRatio"),
    detailFeatures: t("settings.modelDetailLabelFeatures"),
    detailPerMinute: t("settings.modelDetailLabelPerMinute"),
    detailImageInput: t("settings.modelDetailLabelImageInput"),
    detailLongContext: t("settings.modelDetailLabelLongContext"),
    detailImageQuality: (quality) => {
      switch (quality.toLowerCase()) {
        case "low":
          return t("settings.modelDetailImageQualityLow");
        case "medium":
          return t("settings.modelDetailImageQualityMedium");
        case "high":
          return t("settings.modelDetailImageQualityHigh");
        default:
          return quality;
      }
    },
    detailPerImage: (value) => t("settings.modelDetailPricingPerImage", { value }),
    detailDataPolicy: t("settings.modelDetailLabelDataPolicy"),
    detailAudioSupport: t("settings.modelDetailLabelAudioSupport"),
    detailDataPolicyStandard: t("settings.modelDetailDataPolicyStandard"),
    detailDataPolicyContributor: t("settings.modelDetailDataPolicyContributor"),
    detailAudioSupportPartial: t("settings.modelDetailAudioSupportPartial"),
    detailPricingInput: (value) => t("settings.modelDetailPricingInput", { value }),
    detailPricingOutput: (value) => t("settings.modelDetailPricingOutput", { value }),
    detailPricingImage: (value) => t("settings.modelDetailPricingImage", { value }),
    detailPricingRequest: (value) => t("settings.modelDetailPricingRequest", { value }),
    detailPricingImageMegapixel: (value) =>
      t("settings.modelDetailPricingImageMegapixel", { value }),
    detailPricingExample: (value, description) =>
      t("settings.modelDetailPricingExample", { value, description }),
    detailVideoPerSecond: (value) => t("settings.modelDetailPricingVideoPerSecond", { value }),
    detailVideoResolutionWithAudio: (resolution) =>
      t("settings.modelDetailPricingVideoResolutionWithAudio", { resolution }),
  };
}
