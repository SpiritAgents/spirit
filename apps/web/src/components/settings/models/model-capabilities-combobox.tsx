import { useId, useRef } from "react";
import { X } from "@spiritagent/icons/x";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown } from "lucide-react";

import {
  manualModelCapabilityChoices,
  type CoreModelCapability,
} from "@spiritagent/api/provider-readiness";
import { Select, SelectTrigger } from "@ui-sdk/react/select";
import { SelectContent, SelectItem } from "@spiritagent/ui/select";
import {
  DESKTOP_FORM_FIELD_TRIGGER_INNER,
  DESKTOP_FORM_FIELD_TRIGGER_SHELL,
} from "@/lib/desktop-chrome";
import { cn } from "@spiritagent/ui/cn";
import { defaultCustomModelCapabilities, type ManualModelProvider } from "./model-defaults";

export function ModelCapabilitiesCombobox({
  id,
  provider,
  value,
  disabled,
  onChange,
}: {
  id: string;
  provider: ManualModelProvider;
  value: string[];
  disabled?: boolean;
  onChange: (value: string[]) => void;
}) {
  const { t } = useTranslation();
  const summaryId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const core: Record<CoreModelCapability, { label: string; description: string }> = {
    languageModel: {
      label: t("settings.capabilityLanguageModelLabel"),
      description: t("settings.capabilityLanguageModel"),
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
  const options = manualModelCapabilityChoices(provider).map((choice) =>
    "displayName" in choice
      ? { value: choice.id, label: choice.displayName, description: choice.description }
      : { value: choice.id, ...core[choice.id] },
  );
  const selectedOptions = options.filter((option) => value.includes(option.value));
  const commit = (next: string[]) =>
    onChange(next.length ? next : defaultCustomModelCapabilities(provider));

  return (
    <Select<string, true> multiple disabled={disabled} value={value} onValueChange={commit}>
      <div className={cn(DESKTOP_FORM_FIELD_TRIGGER_SHELL, "relative", disabled && "opacity-50")}>
        <SelectTrigger
          ref={triggerRef}
          id={id}
          aria-describedby={summaryId}
          className={cn(
            DESKTOP_FORM_FIELD_TRIGGER_INNER,
            "absolute inset-0 flex h-full items-center justify-end pe-2 outline-none disabled:cursor-default",
          )}
        >
          <span className="sr-only" id={summaryId}>
            {selectedOptions.map((option) => option.label).join(", ")}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-60" aria-hidden strokeWidth={1.75} />
        </SelectTrigger>
        {/* Keep chip buttons outside the combobox. The rest of the field opens the list. */}
        <div className="pointer-events-none relative flex min-h-8 min-w-0 flex-wrap items-center gap-1 py-1 pe-8 ps-1.5 text-sm">
          {selectedOptions.map((option) => (
            <span
              key={option.value}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 text-xs text-foreground"
            >
              <span className="truncate">{option.label}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t("settings.removeCapability", { label: option.label })}
                className="pointer-events-auto rounded-sm text-muted-foreground hover:text-chrome-emphasis"
                onClick={() => {
                  triggerRef.current?.focus({ preventScroll: true });
                  commit(value.filter((item) => item !== option.value));
                }}
              >
                <X className="size-3" aria-hidden strokeWidth={1.75} />
              </button>
            </span>
          ))}
        </div>
      </div>
      <SelectContent align="start" sideOffset={6} className="w-[var(--anchor-width)]">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            label={option.label}
            value={option.value}
            className="items-start gap-2 py-[9px] [&>span:not(.absolute)]:block [&>span:not(.absolute)]:min-w-0"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm">{option.label}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {option.description}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
