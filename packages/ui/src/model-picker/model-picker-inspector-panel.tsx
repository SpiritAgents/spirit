import { useId, useState, type KeyboardEvent } from "react";

import { ModelCatalogDetailPanel } from "./model-catalog-detail-panel.js";
import { modelCatalogHasDetailBody } from "./model-catalog-detail.js";
import {
  declaredEffortOptions,
  declaredModeOptions,
  declaredServiceTierControlKind,
  declaredServiceTierDisplayLabel,
  declaredServiceTierMaxInputTokens,
  declaredServiceTierProfileById,
  declaredServiceTierProfiles,
  declaredServiceTierSwitchProfile,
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../tooltip.js";
import { cn } from "../cn.js";
import { useDirection } from "../direction.js";
import { DESKTOP_GHOST_SELECT_TRIGGER, DESKTOP_OVERLAY_LIST_DETAIL_LABEL } from "../chrome.js";
import type {
  ModelEffortSelection,
  ModelServiceTier,
  ModelServiceTierProfile,
  ModelPickerModelProfile,
  ModelRef,
  ModelCatalogEntry,
} from "./types.js";

// Above ModelPickerMenu's z-[200] detail tooltip surface.
const INSPECTOR_SELECT_CONTENT_CLASS = "z-[210]";

function modelInspectorRef(model: ModelPickerModelProfile): ModelRef {
  return model.ref;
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

function handleSwitchKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing) return;
  // The SDK reserves Enter for form submission. Inspector switches commit
  // immediately, so use the same activation path as a pointer press.
  event.preventDefault();
  if (!event.repeat) event.currentTarget.click();
}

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
  const dir = useDirection();
  const tierTooltipSide = dir === "rtl" ? "left" : "right";
  const labels = useModelPickerLabels();
  const controlIdPrefix = useId();
  const serviceTierSelectId = `${controlIdPrefix}-service-tier`;
  const thinkingResetSelectId = `${controlIdPrefix}-thinking-reset`;
  const effortSelectId = `${controlIdPrefix}-effort`;
  const modeSelectId = `${controlIdPrefix}-mode`;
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
  const effortOptions = declaredEffortOptions(model, catalogEntry, labels.effortValue);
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
  const serviceTierProfiles =
    serviceTierControl === "select" ? declaredServiceTierProfiles(model, catalogEntry) : [];
  const serviceTierInvalid = !profileUnknown && isServiceTierOutOfRange(model, catalogEntry);
  const switchTier =
    serviceTierControl === "switch"
      ? declaredServiceTierSwitchProfile(model, catalogEntry)
      : undefined;
  const hasDeclaredDefaultTier = serviceTierProfiles.some((entry) => entry.id === "default");
  const needsSyntheticDefaultTier =
    serviceTierProfiles.length > 0 ? !hasDeclaredDefaultTier : serviceTierInvalid;
  const hasDescribedSelectTier = serviceTierProfiles.some((entry) =>
    Boolean(entry.description?.trim()),
  );
  const [serviceTierSelectOpen, setServiceTierSelectOpen] = useState(false);
  const [previousServiceTierModelKey, setPreviousServiceTierModelKey] = useState(modelKey);
  if (previousServiceTierModelKey !== modelKey) {
    setPreviousServiceTierModelKey(modelKey);
    setServiceTierSelectOpen(false);
  }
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
  const resolveTierLabel = (tierId: ModelServiceTier): string => {
    const profile = declaredServiceTierProfileById(model, tierId, catalogEntry);
    return profile
      ? declaredServiceTierDisplayLabel(profile, labels.serviceTierValue)
      : labels.serviceTierValue(tierId);
  };
  const selectServiceTierValue =
    displayedServiceTier ?? (needsSyntheticDefaultTier ? "__clear__" : undefined);
  const displayedServiceTierLabel =
    displayedServiceTier !== undefined
      ? resolveTierLabel(displayedServiceTier)
      : needsSyntheticDefaultTier
        ? labels.serviceTierValue("default")
        : undefined;
  const serviceTierAvailable = (tier: ModelServiceTier) =>
    isDeclaredServiceTierAvailable(model, tier, catalogEntry, lastInputTokens);
  const limitedUnavailableTier = [...serviceTierProfiles, ...(switchTier ? [switchTier] : [])].find(
    (tier) =>
      !serviceTierAvailable(tier.id) &&
      declaredServiceTierMaxInputTokens(model, tier.id, catalogEntry) !== undefined,
  );
  const serviceTierLimitMessage = limitedUnavailableTier
    ? labels.serviceTierInputLimit({
        tierLabel: declaredServiceTierDisplayLabel(limitedUnavailableTier, labels.serviceTierValue),
        tokensLabel: formatCompactTokenCount(
          declaredServiceTierMaxInputTokens(model, limitedUnavailableTier.id, catalogEntry)!,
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
      (serviceTierProfiles.length > 0 && displayedServiceTierLabel !== undefined) ||
      (serviceTierInvalid && displayedServiceTierLabel !== undefined) ||
      switchTier !== undefined ||
      outOfRange);

  const renderSelectTierItems = () => (
    <>
      {needsSyntheticDefaultTier ? (
        <SelectItem value="__clear__">{labels.serviceTierValue("default")}</SelectItem>
      ) : null}
      {serviceTierProfiles.map((tier) => {
        const tierLabel = declaredServiceTierDisplayLabel(tier, labels.serviceTierValue);
        const description = tier.description?.trim();
        const item = (
          <SelectItem key={tier.id} value={tier.id} disabled={!serviceTierAvailable(tier.id)}>
            {tierLabel}
          </SelectItem>
        );
        if (!description) {
          return item;
        }
        return (
          <TooltipTrigger key={tier.id} asChild item={tier}>
            {item}
          </TooltipTrigger>
        );
      })}
    </>
  );

  const serviceTierSelectRow =
    (serviceTierProfiles.length > 0 || serviceTierInvalid) &&
    displayedServiceTierLabel !== undefined ? (
      <div className="flex items-center justify-between gap-2">
        <Label
          htmlFor={serviceTierSelectId}
          className={cn(labelClass, serviceTierInvalid && "text-destructive")}
        >
          {labels.serviceTier}
        </Label>
        <Select
          open={serviceTierSelectOpen}
          onOpenChange={setServiceTierSelectOpen}
          value={selectServiceTierValue}
          onValueChange={(value) => {
            handleServiceTierChange(value === "__clear__" ? undefined : value);
          }}
        >
          <SelectTrigger
            id={serviceTierSelectId}
            aria-invalid={serviceTierInvalid || undefined}
            data-out-of-range={serviceTierInvalid ? "true" : undefined}
            className={cn(selectTriggerClass, serviceTierInvalid && invalidTriggerClass)}
          >
            <SelectValue>{displayedServiceTierLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent data-tooltip-companion="" className={INSPECTOR_SELECT_CONTENT_CLASS}>
            {hasDescribedSelectTier ? (
              <Tooltip<ModelServiceTierProfile>
                getItemId={(tier) => tier.id}
                delayDuration={300}
                disableHoverableContent
              >
                <Tooltip.Zone className="contents">{renderSelectTierItems()}</Tooltip.Zone>
                <TooltipContent
                  side={tierTooltipSide}
                  sideOffset={8}
                  className="z-[250]"
                  onEscapeKeyDown={() => setServiceTierSelectOpen(false)}
                >
                  {(activeItem) => {
                    const tier = activeItem as ModelServiceTierProfile | null;
                    return tier?.description?.trim() || null;
                  }}
                </TooltipContent>
              </Tooltip>
            ) : (
              renderSelectTierItems()
            )}
          </SelectContent>
        </Select>
      </div>
    ) : null;

  const switchTierDescription = switchTier?.description?.trim();
  const switchTierRow =
    switchTier !== undefined ? (
      <div className="flex items-center justify-between gap-2">
        <Label className={labelClass} htmlFor={`model-tier-switch-${modelKey}`}>
          {declaredServiceTierDisplayLabel(switchTier, labels.serviceTierValue)}
        </Label>
        <Switch
          id={`model-tier-switch-${modelKey}`}
          onKeyDown={handleSwitchKeyDown}
          checked={displayedServiceTier === switchTier.id}
          disabled={!serviceTierAvailable(switchTier.id)}
          onCheckedChange={(checked) => {
            handleServiceTierChange(checked ? switchTier.id : undefined);
          }}
        />
      </div>
    ) : null;

  const modelControls = hasControls ? (
    <div
      className="space-y-2"
      onKeyDown={(event) => {
        // The detail portal lives inside the model listbox. Let the focused
        // button activate without the outer Select choosing a model first.
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
    >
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
            onKeyDown={handleSwitchKeyDown}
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
          <Label htmlFor={thinkingResetSelectId} className={cn(labelClass, "text-destructive")}>
            {labels.thinking}
          </Label>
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
              id={thinkingResetSelectId}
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
            <SelectContent data-tooltip-companion="" className={INSPECTOR_SELECT_CONTENT_CLASS}>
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
          <Label
            htmlFor={effortSelectId}
            className={cn(labelClass, effortInvalid && "text-destructive")}
          >
            {labels.effort}
          </Label>
          <Select
            value={displayedEffort}
            onValueChange={(value) => {
              onEffortChange(modelRef, value as ModelEffortSelection);
            }}
          >
            <SelectTrigger
              id={effortSelectId}
              aria-invalid={effortInvalid || undefined}
              data-out-of-range={effortInvalid ? "true" : undefined}
              className={cn(selectTriggerClass, effortInvalid && invalidTriggerClass)}
            >
              <SelectValue>
                {effortOptions.find((option) => option.value === displayedEffort)?.label ??
                  modelEffortOptionLabel(displayedEffort, labels.effortValue)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent data-tooltip-companion="" className={INSPECTOR_SELECT_CONTENT_CLASS}>
              {effortOptions.length > 0 ? (
                effortOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))
              ) : (
                <SelectItem value="default">
                  {modelEffortOptionLabel("default", labels.effortValue)}
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {showMode && displayedMode !== undefined ? (
        <div className="flex items-center justify-between gap-2">
          <Label
            htmlFor={modeSelectId}
            className={cn(labelClass, modeInvalid && "text-destructive")}
          >
            {labels.mode}
          </Label>
          <Select
            value={displayedMode}
            onValueChange={(value) => {
              onModeChange?.(modelRef, value === "__clear__" ? undefined : value);
            }}
          >
            <SelectTrigger
              id={modeSelectId}
              aria-invalid={modeInvalid || undefined}
              data-out-of-range={modeInvalid ? "true" : undefined}
              className={cn(selectTriggerClass, modeInvalid && invalidTriggerClass)}
            >
              <SelectValue>{labels.modeValue(displayedMode)}</SelectValue>
            </SelectTrigger>
            <SelectContent data-tooltip-companion="" className={INSPECTOR_SELECT_CONTENT_CLASS}>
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
      {serviceTierSelectRow !== null ? (
        hasDescribedSelectTier ? (
          <TooltipProvider delayDuration={300}>{serviceTierSelectRow}</TooltipProvider>
        ) : (
          serviceTierSelectRow
        )
      ) : null}
      {switchTierRow !== null ? (
        switchTierDescription ? (
          <TooltipProvider delayDuration={300}>
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>{switchTierRow}</TooltipTrigger>
              <TooltipContent side="top" sideOffset={6} className="z-[250]">
                {switchTierDescription}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : (
          switchTierRow
        )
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
