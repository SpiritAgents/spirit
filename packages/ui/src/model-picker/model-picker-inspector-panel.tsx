import { useState } from "react";

import { ModelCatalogDetailPanel } from "./model-catalog-detail-panel.js";
import { modelCatalogHasDetailBody } from "./model-catalog-detail.js";
import {
  declaredEffortOptions,
  declaredModeOptions,
  declaredServiceTierControlKind,
  declaredServiceTierMaxInputTokens,
  declaredServiceTierOptions,
  effectiveDeclaredServiceTier,
  effectiveThinkingEnabled,
  hasOutOfRangeKnobSelection,
  isDeclaredServiceTierAvailable,
  isEffortOutOfRange,
  isModeOutOfRange,
  isModelProfileUnknown,
  isServiceTierOutOfRange,
  isThinkingOutOfRange,
  modelEffortOptionLabel,
  selectedModelEffort,
  selectedModelMode,
  showsEffortControl,
  showsModeControl,
  showsServiceTierControl,
  showsThinkingSwitchControl,
  thinkingSwitchForcedOn,
} from "./model-picker-controls.js";
import { useModelPickerLabels } from "./labels.js";
import { modelRefKey } from "./model-ref.js";
import { formatCompactTokenCount } from "./format-compact-token-count.js";
import { Label } from "../label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select.js";
import { Switch } from "../switch.js";
import { cn } from "../cn.js";
import { DESKTOP_GHOST_SELECT_TRIGGER, DESKTOP_OVERLAY_LIST_DETAIL_LABEL } from "../chrome.js";
import type {
  ModelEffortSelection,
  ModelServiceTier,
  ModelPickerModelProfile,
  ModelRef,
  ModelCatalogEntry,
} from "./types.js";

function modelInspectorRef(model: ModelPickerModelProfile): ModelRef {
  return model.ref;
}

function formatServiceTierInputLimit(value: number): string {
  return value >= 1024 ? `${formatCompactTokenCount(value / 1024)}K` : String(value);
}

export function modelPickerInspectorNeedsWideLayout(
  model: ModelPickerModelProfile,
  catalogEntry?: ModelCatalogEntry,
): boolean {
  if (modelCatalogHasDetailBody({ model, catalogEntry })) {
    return true;
  }
  if (isModelProfileUnknown(model, catalogEntry)) {
    return false;
  }
  if (showsServiceTierControl(model, catalogEntry)) {
    return true;
  }
  if (showsThinkingSwitchControl(model, catalogEntry)) {
    return true;
  }
  if (showsModeControl(model, catalogEntry)) {
    return true;
  }
  if (hasOutOfRangeKnobSelection(model, catalogEntry)) {
    return true;
  }
  return showsEffortControl(model, catalogEntry);
}

type ModelPickerInspectorPanelProps = {
  model: ModelPickerModelProfile;
  catalogEntry?: ModelCatalogEntry;
  providerLabel: string;
  density?: "default" | "list";
  /** Last upstream-measured conversation input tokens; absent means unknown. */
  lastInputTokens?: number;
  onEffortChange: (modelRef: ModelRef, effort: ModelEffortSelection) => void;
  onModeChange?: (modelRef: ModelRef, mode: string | undefined) => void;
  /**
   * The thinking toggle renders only when this callback is provided, so read-only pickers never
   * show a preference that cannot be saved (same rule as the tier controls).
   * `undefined` clears an out-of-range stored preference.
   */
  onThinkingEnabledChange?: (
    modelRef: ModelRef,
    enabled: boolean | undefined,
  ) => void | Promise<boolean>;
  /**
   * `undefined` tier clears the stored preference. The tier controls render only when this
   * callback is provided, so read-only and standalone pickers never show a preference that
   * cannot be saved.
   */
  onServiceTierChange?: (
    modelRef: ModelRef,
    tier: ModelServiceTier | undefined,
  ) => void | Promise<boolean>;
};

export function ModelPickerInspectorPanel({
  model,
  catalogEntry,
  providerLabel,
  density = "default",
  lastInputTokens,
  onEffortChange,
  onModeChange,
  onThinkingEnabledChange,
  onServiceTierChange,
}: ModelPickerInspectorPanelProps) {
  const labels = useModelPickerLabels();
  const isList = density === "list";
  const modelRef = modelInspectorRef(model);
  const modelKey = modelRefKey(modelRef);
  const profileUnknown = isModelProfileUnknown(model, catalogEntry);

  const showThinkingSwitch =
    !profileUnknown &&
    onThinkingEnabledChange !== undefined &&
    showsThinkingSwitchControl(model, catalogEntry);
  const thinkingForcedOn = !profileUnknown && thinkingSwitchForcedOn(model, catalogEntry);
  const [pendingThinkingEnabled, setPendingThinkingEnabled] = useState<boolean | null>(null);
  const thinkingKey = `${modelKey}\u0000${model.thinkingEnabled}\u0000${model.effort}`;
  const [previousThinkingKey, setPreviousThinkingKey] = useState(thinkingKey);
  if (previousThinkingKey !== thinkingKey) {
    setPreviousThinkingKey(thinkingKey);
    setPendingThinkingEnabled(null);
  }
  const thinkingEnabled = pendingThinkingEnabled ?? effectiveThinkingEnabled(model, catalogEntry);
  const thinkingInvalid = !profileUnknown && isThinkingOutOfRange(model, catalogEntry);
  const showThinkingReset =
    !profileUnknown &&
    onThinkingEnabledChange !== undefined &&
    thinkingInvalid &&
    !showThinkingSwitch;

  const showEffort = !profileUnknown && showsEffortControl(model, catalogEntry);
  const effortOptions = declaredEffortOptions(model, catalogEntry);
  const effortInvalid = !profileUnknown && isEffortOutOfRange(model, catalogEntry);
  const displayedEffort = selectedModelEffort(model);

  const showMode =
    !profileUnknown && onModeChange !== undefined && showsModeControl(model, catalogEntry);
  const modeOptions = declaredModeOptions(model, catalogEntry);
  const modeInvalid = !profileUnknown && isModeOutOfRange(model, catalogEntry);
  const displayedMode = selectedModelMode(model, catalogEntry);

  const serviceTierControl =
    !profileUnknown && onServiceTierChange
      ? declaredServiceTierControlKind(model, catalogEntry)
      : "none";
  const serviceTierOptions =
    serviceTierControl === "select" ? declaredServiceTierOptions(model, catalogEntry) : [];
  const serviceTierInvalid = !profileUnknown && isServiceTierOutOfRange(model, catalogEntry);
  const switchTier: "fast" | "priority" | undefined =
    serviceTierControl === "fast-switch"
      ? "fast"
      : serviceTierControl === "priority-switch"
        ? "priority"
        : undefined;
  const [pendingServiceTier, setPendingServiceTier] = useState<{
    value: ModelServiceTier | undefined;
  } | null>(null);
  const serviceTierKey = `${modelKey}\u0000${model.serviceTier}\u0000${lastInputTokens}`;
  const [previousServiceTierKey, setPreviousServiceTierKey] = useState(serviceTierKey);
  if (previousServiceTierKey !== serviceTierKey) {
    setPreviousServiceTierKey(serviceTierKey);
    setPendingServiceTier(null);
  }
  const effectiveServiceTier = effectiveDeclaredServiceTier(model, catalogEntry, lastInputTokens);
  const displayedServiceTier = pendingServiceTier
    ? pendingServiceTier.value
    : serviceTierInvalid
      ? model.serviceTier
      : effectiveServiceTier;
  const displayedServiceTierLabel =
    displayedServiceTier !== undefined ? labels.serviceTierValue(displayedServiceTier) : undefined;
  const serviceTierAvailable = (tier: ModelServiceTier) =>
    isDeclaredServiceTierAvailable(model, tier, catalogEntry, lastInputTokens);
  const limitedUnavailableTier = [...serviceTierOptions, ...(switchTier ? [switchTier] : [])].find(
    (tier) =>
      !serviceTierAvailable(tier) &&
      declaredServiceTierMaxInputTokens(model, tier, catalogEntry) !== undefined,
  );
  const serviceTierLimitMessage = limitedUnavailableTier
    ? labels.serviceTierInputLimit({
        tierLabel: labels.serviceTierValue(limitedUnavailableTier),
        tokensLabel: formatServiceTierInputLimit(
          declaredServiceTierMaxInputTokens(model, limitedUnavailableTier, catalogEntry)!,
        ),
      })
    : undefined;
  const handleServiceTierChange = (tier: ModelServiceTier | undefined) => {
    if (!onServiceTierChange) {
      return;
    }
    setPendingServiceTier({ value: tier });
    void Promise.resolve(onServiceTierChange(modelRef, tier)).then((ok) => {
      if (ok === false) {
        setPendingServiceTier(null);
      }
    });
  };

  const outOfRange = !profileUnknown && hasOutOfRangeKnobSelection(model, catalogEntry);
  const labelClass = isList ? DESKTOP_OVERLAY_LIST_DETAIL_LABEL : "text-xs text-muted-foreground";
  const selectTriggerClass = cn(isList ? "h-7" : "h-8", DESKTOP_GHOST_SELECT_TRIGGER);
  const invalidTriggerClass = "border border-destructive/70 text-destructive";

  const hasControls =
    !profileUnknown &&
    (showThinkingSwitch ||
      showThinkingReset ||
      showEffort ||
      showMode ||
      (serviceTierOptions.length > 0 && displayedServiceTierLabel !== undefined) ||
      (serviceTierInvalid && displayedServiceTierLabel !== undefined) ||
      switchTier !== undefined ||
      outOfRange);

  const modelControls = hasControls ? (
    <div className="space-y-2">
      {showThinkingSwitch ? (
        <div className="flex items-center justify-between gap-2">
          <Label
            className={cn(labelClass, thinkingInvalid && "text-destructive")}
            htmlFor={`model-thinking-${modelKey}`}
          >
            {labels.thinking}
          </Label>
          <Switch
            id={`model-thinking-${modelKey}`}
            checked={thinkingEnabled}
            disabled={thinkingForcedOn}
            onCheckedChange={(checked) => {
              setPendingThinkingEnabled(checked);
              void Promise.resolve(onThinkingEnabledChange?.(modelRef, checked)).then((ok) => {
                if (ok === false) {
                  setPendingThinkingEnabled(null);
                }
              });
            }}
          />
        </div>
      ) : showThinkingReset ? (
        <div className="flex items-center justify-between gap-2">
          <Label className={cn(labelClass, "text-destructive")}>{labels.thinking}</Label>
          <Select
            value={
              model.thinkingEnabled === undefined ? "__invalid__" : String(model.thinkingEnabled)
            }
            onValueChange={(value) => {
              if (value === "__clear__") {
                void Promise.resolve(onThinkingEnabledChange?.(modelRef, undefined));
              }
            }}
          >
            <SelectTrigger
              aria-invalid
              data-out-of-range="true"
              className={cn(selectTriggerClass, invalidTriggerClass)}
            >
              <SelectValue>
                {model.thinkingEnabled === true
                  ? labels.thinking
                  : model.thinkingEnabled === false
                    ? (labels.notThinking ?? "No Thinking")
                    : labels.serviceTierValue("default")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="z-[110]">
              <SelectItem value="__clear__">{labels.serviceTierValue("default")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {thinkingForcedOn ? (
        <p className="text-xs text-muted-foreground">{labels.thinkingRequiredForEffort}</p>
      ) : null}
      {showEffort ? (
        <div className="flex items-center justify-between gap-2">
          <Label className={cn(labelClass, effortInvalid && "text-destructive")}>
            {labels.effort}
          </Label>
          <Select
            value={displayedEffort}
            onValueChange={(value) => {
              onEffortChange(modelRef, value as ModelEffortSelection);
            }}
          >
            <SelectTrigger
              aria-invalid={effortInvalid || undefined}
              data-out-of-range={effortInvalid ? "true" : undefined}
              className={cn(selectTriggerClass, effortInvalid && invalidTriggerClass)}
            >
              <SelectValue>
                {effortOptions.find((option) => option.value === displayedEffort)?.label ??
                  modelEffortOptionLabel(displayedEffort)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="z-[110]">
              {effortOptions.length > 0 ? (
                effortOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))
              ) : (
                <SelectItem value="default">{modelEffortOptionLabel("default")}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {showMode && displayedMode !== undefined ? (
        <div className="flex items-center justify-between gap-2">
          <Label className={cn(labelClass, modeInvalid && "text-destructive")}>{labels.mode}</Label>
          <Select
            value={displayedMode}
            onValueChange={(value) => {
              onModeChange?.(modelRef, value === "__clear__" ? undefined : value);
            }}
          >
            <SelectTrigger
              aria-invalid={modeInvalid || undefined}
              data-out-of-range={modeInvalid ? "true" : undefined}
              className={cn(selectTriggerClass, modeInvalid && invalidTriggerClass)}
            >
              <SelectValue>{labels.modeValue(displayedMode)}</SelectValue>
            </SelectTrigger>
            <SelectContent className="z-[110]">
              {modeOptions.length > 0 ? (
                modeOptions.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {labels.modeValue(mode)}
                  </SelectItem>
                ))
              ) : (
                <SelectItem value="__clear__">{labels.modeValue("default")}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {(serviceTierOptions.length > 0 || serviceTierInvalid) &&
      displayedServiceTierLabel !== undefined ? (
        <div className="flex items-center justify-between gap-2">
          <Label className={cn(labelClass, serviceTierInvalid && "text-destructive")}>
            {labels.serviceTier}
          </Label>
          <Select
            value={displayedServiceTier}
            onValueChange={(value) => {
              handleServiceTierChange(value === "__clear__" ? undefined : value);
            }}
          >
            <SelectTrigger
              aria-invalid={serviceTierInvalid || undefined}
              data-out-of-range={serviceTierInvalid ? "true" : undefined}
              className={cn(selectTriggerClass, serviceTierInvalid && invalidTriggerClass)}
            >
              <SelectValue>{displayedServiceTierLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent className="z-[110]">
              {serviceTierOptions.length > 0 ? (
                serviceTierOptions.map((option) => (
                  <SelectItem key={option} value={option} disabled={!serviceTierAvailable(option)}>
                    {labels.serviceTierValue(option)}
                  </SelectItem>
                ))
              ) : (
                <SelectItem value="__clear__">{labels.serviceTierValue("default")}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {switchTier !== undefined ? (
        <div className="flex items-center justify-between gap-2">
          <Label className={labelClass} htmlFor={`model-tier-switch-${modelKey}`}>
            {labels.serviceTierValue(switchTier)}
          </Label>
          <Switch
            id={`model-tier-switch-${modelKey}`}
            checked={displayedServiceTier === switchTier}
            disabled={!serviceTierAvailable(switchTier)}
            onCheckedChange={(checked) => {
              handleServiceTierChange(checked ? switchTier : undefined);
            }}
          />
        </div>
      ) : null}
      {serviceTierLimitMessage ? (
        <p className="text-xs text-muted-foreground">{serviceTierLimitMessage}</p>
      ) : null}
      {outOfRange ? (
        <p role="alert" className="text-xs text-destructive">
          {model.knobsError || labels.knobOutOfRange}
        </p>
      ) : null}
    </div>
  ) : null;

  return (
    <div className={isList ? "flex flex-col" : "space-y-4"}>
      <ModelCatalogDetailPanel
        model={model}
        catalogEntry={catalogEntry}
        providerLabel={providerLabel}
        density={density}
      >
        {modelControls}
      </ModelCatalogDetailPanel>
    </div>
  );
}
