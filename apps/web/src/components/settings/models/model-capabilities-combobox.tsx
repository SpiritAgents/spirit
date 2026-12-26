import { useTranslation } from "react-i18next";

import {
  manualModelCapabilityChoices,
  type CoreModelCapability,
} from "@spiritagent/api/provider-readiness";
import { Select, SelectTrigger } from "@spiritagent/ui/select";
import {
  DESKTOP_FORM_FIELD_TRIGGER_INNER,
  DESKTOP_FORM_FIELD_TRIGGER_SHELL,
} from "@/lib/desktop-chrome";
import { ModelMultiSelect, ModelSelectOptions } from "./model-multi-select";
import type { ManualModelProvider } from "./model-defaults";

function outputMenuDescription(text: string) {
  return text.trimEnd().replace(/[.。．۔]$/u, "");
}

export function useModelCapabilityOptions(provider: ManualModelProvider) {
  const { t } = useTranslation();
  const core: Record<CoreModelCapability, { label: string; description: string }> = {
    languageModel: {
      label: t("settings.modelLanguage"),
      description: t("settings.capabilityText"),
    },
    image: {
      label: t("settings.capabilityImageLabel"),
      description: t("settings.capabilityImage"),
    },
    audio: {
      label: t("settings.capabilityAudioLabel"),
      description: t("settings.capabilityAudio"),
    },
    video: {
      label: t("settings.capabilityVideoLabel"),
      description: t("settings.capabilityVideo"),
    },
  };
  const inputs = manualModelCapabilityChoices(provider).flatMap((choice) =>
    "displayName" in choice
      ? []
      : [{ value: choice.id, ...core[choice.id], fixed: choice.id === "languageModel" }],
  );
  const outputs = (provider.modelCapabilities ?? []).map((operation) => ({
    value: operation.id,
    label: core[operation.output].label,
    description: outputMenuDescription(operation.description),
    referenceImages: !!operation.referenceImages,
  }));
  const supportsLanguage = inputs.some(({ value }) => value === "languageModel");
  if (supportsLanguage) {
    outputs.unshift({
      value: "languageModel",
      label: core.languageModel.label,
      description: outputMenuDescription(t("settings.capabilityLanguageModel")),
      referenceImages: false,
    });
  }
  return { inputs, outputs, supportsLanguage };
}

type CapabilityProps = {
  id: string;
  disabled?: boolean;
  options: ReturnType<typeof useModelCapabilityOptions>;
  output: string;
};

export function ModelOutputSelect({
  id,
  options,
  output,
  disabled,
  onChange,
}: CapabilityProps & {
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const selected = options.outputs.find(({ value }) => value === output);
  return (
    <div className={DESKTOP_FORM_FIELD_TRIGGER_SHELL}>
      <Select
        value={selected?.value ?? null}
        disabled={disabled || !options.outputs.length}
        onValueChange={onChange}
      >
        <SelectTrigger
          id={id}
          aria-label={t("settings.modelOutput")}
          className={DESKTOP_FORM_FIELD_TRIGGER_INNER}
        >
          <span>{selected?.label ?? (output || t("settings.selectCapability"))}</span>
        </SelectTrigger>
        <ModelSelectOptions options={options.outputs} />
      </Select>
    </div>
  );
}

export function ModelInputSelect({
  id,
  options,
  output,
  value,
  disabled,
  onChange,
}: CapabilityProps & {
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const { t } = useTranslation();
  // The provider binding describes possible inputs. The resolved runtime operation only exposes enabled ones.
  const referenceImages = options.outputs.find((item) => item.value === output)?.referenceImages;
  const inputs =
    output === "languageModel"
      ? options.inputs
      : options.inputs.filter(({ value }) => referenceImages && value === "image");
  const selected = value.filter((id) => inputs.some((input) => input.value === id));
  return (
    <ModelMultiSelect
      id={id}
      label={t("settings.modelInput")}
      options={inputs}
      value={selected}
      disabled={disabled || !inputs.length}
      onChange={(next) => onChange([...value.filter((id) => !selected.includes(id)), ...next])}
    />
  );
}
