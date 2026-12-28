import { useId, useRef } from "react";
import { X } from "@spiritagent/icons/x";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown } from "lucide-react";

import { Select, SelectTrigger } from "@ui-sdk/react/select";
import { SelectContent, SelectItem } from "@spiritagent/ui/select";
import {
  DESKTOP_FORM_FIELD_TRIGGER_INNER,
  DESKTOP_FORM_FIELD_TRIGGER_SHELL,
  DESKTOP_OVERLAY_LIST_ITEM_PRIMARY,
  DESKTOP_OVERLAY_LIST_ITEM_SECONDARY,
} from "@/lib/desktop-chrome";
import { cn } from "@spiritagent/ui/cn";

type ModelOption<T extends string> = {
  value: T;
  label: string;
  description?: string;
  fixed?: boolean;
};

export function ModelSelectOptions({ options }: { options: readonly ModelOption<string>[] }) {
  return (
    <SelectContent align="start" sideOffset={6} className="w-[max(var(--anchor-width),12rem)]">
      {options.map((option) => (
        <SelectItem
          key={option.value}
          label={option.label}
          disabled={option.fixed}
          value={option.value}
          className="[&>span:not(.absolute)]:min-w-0"
        >
          <span className="flex min-w-0 flex-col">
            <span className={DESKTOP_OVERLAY_LIST_ITEM_PRIMARY}>{option.label}</span>
            {option.description ? (
              <span className={DESKTOP_OVERLAY_LIST_ITEM_SECONDARY}>{option.description}</span>
            ) : null}
          </span>
        </SelectItem>
      ))}
    </SelectContent>
  );
}

export function ModelMultiSelect<T extends string>({
  id,
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  options: readonly ModelOption<T>[];
  value: T[];
  disabled?: boolean;
  onChange: (value: T[]) => void;
}) {
  const { t } = useTranslation();
  const summaryId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectedOptions = options.filter((option) => value.includes(option.value));

  return (
    <Select<T, true> multiple disabled={disabled} value={value} onValueChange={onChange}>
      <div className={cn(DESKTOP_FORM_FIELD_TRIGGER_SHELL, "relative", disabled && "opacity-50")}>
        <SelectTrigger
          ref={triggerRef}
          id={id}
          aria-label={label}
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
          {options.length > 0 && !selectedOptions.length ? (
            <span className="ps-1 text-muted-foreground/65">{t("settings.optional")}</span>
          ) : null}
          {selectedOptions.map((option) => (
            <span
              key={option.value}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 text-xs text-foreground"
            >
              <span className="truncate">{option.label}</span>
              {option.fixed ? null : (
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("settings.removeCapability", { label: option.label })}
                  className="pointer-events-auto rounded-sm text-muted-foreground hover:text-chrome-emphasis"
                  onClick={() => {
                    triggerRef.current?.focus({ preventScroll: true });
                    onChange(value.filter((item) => item !== option.value));
                  }}
                >
                  <X className="size-3" aria-hidden strokeWidth={1.75} />
                </button>
              )}
            </span>
          ))}
        </div>
      </div>
      <ModelSelectOptions options={options} />
    </Select>
  );
}
