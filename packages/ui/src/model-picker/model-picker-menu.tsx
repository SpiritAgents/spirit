import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { AlertTriangle } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  ModelPickerInspectorPanel,
  modelPickerInspectorNeedsWideLayout,
} from "./model-picker-inspector-panel.js";
import { FilteredOverlayMenu, FilteredOverlayMenuTrigger } from "../filtered-overlay-menu.js";
import { useDirection } from "../direction.js";
import { DropdownMenuItem } from "../dropdown-menu.js";
import { Kbd, KbdGroup } from "../kbd.js";
import {
  Tooltip,
  TooltipContent,
  TooltipItem,
  TooltipTrigger,
  useOptionalTooltipStableActions,
} from "../tooltip.js";
import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_GROUP_LABEL,
  DESKTOP_OVERLAY_LIST_ITEM_PRIMARY,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
} from "../chrome.js";
import { isMacNavigatorPlatform, modSlashShortcutKbdKeys } from "../platform.js";
import {
  buildModelCatalogDetailMap,
  buildModelCatalogDisplayTitleMap,
  buildModelCatalogEntryIndex,
  findModelCatalogEntryDirect,
  modelCatalogDisplayTitle,
  modelCatalogScopeEntryKey,
  modelDisplayTitleFromMap,
  modelHasCatalogDetail,
} from "./model-catalog-detail.js";
import { ModelPickerLabelsProvider, useModelPickerLabels } from "./labels.js";
import { ModelPickerRuntimeProvider, useModelPickerRuntime } from "./runtime.js";
import {
  declaredModeOptions,
  declaredServiceTierDisplayLabel,
  declaredServiceTierProfileById,
  effectiveDeclaredServiceTier,
  hasOutOfRangeKnobSelection,
  modelEffortTriggerLabel,
  selectedModelEffort,
  selectedModelMode,
  serviceTierTriggerSuffixTier,
  showsModeControl,
} from "./model-picker-controls.js";
import { groupModelsForPicker } from "./model-picker-groups.js";
import { DESKTOP_MENU_TRIGGER_TEXT_CLASS } from "../typography.js";
import type {
  ModelEffortSelection,
  ModelServiceTier,
  ModelPickerModelProfile,
  ModelRef,
  ModelCatalogEntry,
  ModelCatalogHint,
  ProviderEntryMeta,
  ProviderPickerCatalogRow,
} from "./types.js";
import { modelRefKey, modelRefsEqual } from "./model-ref.js";
import { cn } from "../cn.js";

type ModelPickerItem = ModelPickerModelProfile;

function modelPickerItemRef(model: ModelPickerItem): ModelRef {
  return model.ref;
}

function resolveModelPickerDetailTooltipWidthClass(
  activeItem: unknown,
  modelsByRefKey: ReadonlyMap<string, ModelPickerItem>,
  catalogDetailByModelName: ReadonlyMap<string, ModelCatalogEntry>,
  activeModelRef: ModelRef,
  activeEffort: ModelEffortSelection | undefined,
): string {
  const hoveredModel = activeItem as ModelPickerItem | null;
  if (!hoveredModel) {
    return "w-max";
  }
  const model = applyActiveEffortOverride(
    modelsByRefKey.get(modelRefKey(modelPickerItemRef(hoveredModel))) ?? hoveredModel,
    activeModelRef,
    activeEffort,
  );
  const catalogEntry = catalogDetailByModelName.get(modelCatalogScopeEntryKey(model));
  return modelPickerInspectorNeedsWideLayout(model, catalogEntry) ? "w-80" : "w-max";
}

const MODEL_PICKER_TOOLTIP_SHOW_DELAY_MS = 300;

function ModelPickerShortcutKbd() {
  const keys = modSlashShortcutKbdKeys();

  return (
    <KbdGroup>
      {isMacNavigatorPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>/</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

const ModelPickerRow = memo(function ModelPickerRow({
  model,
  displayTitle,
  isActive,
  outOfRange,
  onSelectModel,
}: {
  model: ModelPickerItem;
  displayTitle: string;
  isActive: boolean;
  outOfRange: boolean;
  onSelectModel: (ref: ModelRef) => void;
}) {
  const modelRef = modelPickerItemRef(model);
  return (
    <TooltipItem item={model}>
      <DropdownMenuItem
        className={cn(
          "justify-between gap-2",
          isActive && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
          outOfRange && "text-destructive",
        )}
        onSelect={() => {
          onSelectModel(modelRef);
        }}
      >
        <span className={cn(DESKTOP_OVERLAY_LIST_ITEM_PRIMARY, "min-w-0 truncate")}>
          {displayTitle}
        </span>
        {outOfRange ? (
          <AlertTriangle
            className="size-3.5 shrink-0 text-destructive"
            aria-hidden
            strokeWidth={1.75}
          />
        ) : null}
      </DropdownMenuItem>
    </TooltipItem>
  );
});

const ModelPickerGroupSection = memo(function ModelPickerGroupSection({
  providerId,
  label,
  items,
  displayTitleByModelName,
  catalogDetailByModelName,
  activeProfileRef,
  activeModelRef,
  activeEffort,
  onSelectModel,
}: {
  providerId: string;
  label: string;
  items: readonly ModelPickerItem[];
  displayTitleByModelName: ReadonlyMap<string, string>;
  catalogDetailByModelName: ReadonlyMap<string, ModelCatalogEntry>;
  activeProfileRef: ModelRef | undefined;
  activeModelRef: ModelRef;
  activeEffort?: ModelEffortSelection;
  onSelectModel: (ref: ModelRef) => void;
}) {
  return (
    <div className="mb-2 last:mb-0">
      <div className={DESKTOP_OVERLAY_LIST_GROUP_LABEL}>{label}</div>
      {items.map((model) => {
        const displayTitle = modelDisplayTitleFromMap(model, displayTitleByModelName);
        const modelRef = modelPickerItemRef(model);
        const catalogEntry = catalogDetailByModelName.get(modelCatalogScopeEntryKey(model));
        const effectiveModel = applyActiveEffortOverride(model, activeModelRef, activeEffort);
        return (
          <ModelPickerRow
            key={`${providerId}:${modelRefKey(modelRef)}`}
            model={effectiveModel}
            displayTitle={displayTitle}
            isActive={modelRefsEqual(activeProfileRef, modelRef)}
            outOfRange={hasOutOfRangeKnobSelection(effectiveModel, catalogEntry)}
            onSelectModel={onSelectModel}
          />
        );
      })}
    </div>
  );
});

/** Optional global-shortcut wiring (Desktop's Cmd+/ focus bridge); absent = no registration. */
export type ModelPickerShortcutTarget = {
  register(handlers: { open(): void; getRoot(): HTMLElement | null }): string;
  unregister(id: string): void;
  notifyFocused(id: string): void;
};

export type ModelPickerMenuProps = {
  models: readonly ModelPickerModelProfile[];
  /** Whether the initial model list has finished loading; defaults to `true`. */
  modelsLoaded?: boolean;
  catalogHints?: readonly ModelCatalogHint[];
  providers?: readonly ProviderEntryMeta[];
  /** Catalog rows from the host: group order + display names in the menu. */
  providerCatalog?: readonly ProviderPickerCatalogRow[];
  activeModelRef: ModelRef;
  activeEffort?: ModelEffortSelection;
  /** Last upstream-measured conversation input tokens; absent means unknown. */
  lastInputTokens?: number;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  onModelSelect(ref: ModelRef): void;
  onModelEffortSelect?(ref: ModelRef, effort: ModelEffortSelection): void;
  onModelModeSelect?(ref: ModelRef, mode: string | undefined): void;
  onModelThinkingEnabledSelect?(
    ref: ModelRef,
    enabled: boolean | undefined,
  ): void | Promise<boolean>;
  onModelServiceTierSelect?(
    ref: ModelRef,
    serviceTier: ModelServiceTier | undefined,
  ): void | Promise<boolean>;
  shortcutTarget?: ModelPickerShortcutTarget;
  triggerClassName?: string;
  menuContentClassName?: string;
};

function applyActiveEffortOverride(
  model: ModelPickerModelProfile,
  activeModelRef: ModelRef,
  activeEffort: ModelEffortSelection | undefined,
): ModelPickerModelProfile {
  if (
    activeEffort === undefined ||
    !modelRefsEqual(modelPickerItemRef(model), activeModelRef) ||
    selectedModelEffort(model) === activeEffort
  ) {
    return model;
  }
  const { knobsErrorField, knobsError, ...rest } = model;
  return {
    ...rest,
    ...(knobsErrorField && knobsErrorField !== "effort"
      ? { knobsErrorField, ...(knobsError !== undefined ? { knobsError } : {}) }
      : {}),
    effort: activeEffort,
  };
}

/**
 * Mounted inside FilteredOverlayMenu's Radix DropdownMenuContent portal so closed pickers
 * pay zero catalog-indexing or DOM cost while Radix Presence keeps the list populated
 * throughout the 100ms close exit animation.
 */
const ModelPickerMenuListContent = memo(function ModelPickerMenuListContent({
  models,
  catalogHints,
  providers,
  providerCatalog,
  activeModelProfile,
  activeModelRef,
  activeEffort,
  lastInputTokens,
  modelFilter,
  detailTooltipSide,
  menuContentClassName,
  onSelectModel,
  onModelEffortSelect,
  onModelModeSelect,
  onModelThinkingEnabledSelect,
  onModelServiceTierSelect,
}: {
  models: readonly ModelPickerModelProfile[];
  catalogHints?: readonly ModelCatalogHint[];
  providers?: readonly ProviderEntryMeta[];
  providerCatalog?: readonly ProviderPickerCatalogRow[];
  activeModelProfile: ModelPickerModelProfile | undefined;
  activeModelRef: ModelRef;
  activeEffort?: ModelEffortSelection;
  lastInputTokens?: number;
  modelFilter: string;
  detailTooltipSide: "left" | "right";
  menuContentClassName?: string;
  onSelectModel: (ref: ModelRef) => void;
  onModelEffortSelect?: (ref: ModelRef, effort: ModelEffortSelection) => void;
  onModelModeSelect?: (ref: ModelRef, mode: string | undefined) => void;
  onModelThinkingEnabledSelect?: (
    ref: ModelRef,
    enabled: boolean | undefined,
  ) => void | Promise<boolean>;
  onModelServiceTierSelect?: (
    ref: ModelRef,
    serviceTier: ModelServiceTier | undefined,
  ) => void | Promise<boolean>;
}) {
  const labels = useModelPickerLabels();
  const runtime = useModelPickerRuntime();

  const catalogEntryIndex = useMemo(
    () => buildModelCatalogEntryIndex(catalogHints),
    [catalogHints],
  );
  const displayTitleByModelName = useMemo(
    () => buildModelCatalogDisplayTitleMap(runtime, models, catalogHints, catalogEntryIndex),
    [catalogEntryIndex, catalogHints, models, runtime],
  );
  const catalogDetailByModelName = useMemo(
    () => buildModelCatalogDetailMap(models, catalogHints, catalogEntryIndex),
    [catalogEntryIndex, catalogHints, models],
  );
  const modelGroups = useMemo(
    () => groupModelsForPicker(models, displayTitleByModelName, providers, providerCatalog),
    [displayTitleByModelName, models, providers, providerCatalog],
  );
  const { modelsByRefKey, providerLabelByProviderId, searchHaystackByRefKey } = useMemo(() => {
    const byRef = new Map<string, ModelPickerItem>();
    const haystack = new Map<string, { titleLower: string; nameLower: string }>();
    for (const model of models) {
      const key = modelRefKey(modelPickerItemRef(model));
      byRef.set(key, model);
      haystack.set(key, {
        titleLower: modelDisplayTitleFromMap(model, displayTitleByModelName).toLowerCase(),
        nameLower: model.name.toLowerCase(),
      });
    }
    const providerLabels = new Map<string, string>();
    for (const group of modelGroups) {
      providerLabels.set(group.providerId, group.label);
    }
    return {
      modelsByRefKey: byRef,
      providerLabelByProviderId: providerLabels,
      searchHaystackByRefKey: haystack,
    };
  }, [displayTitleByModelName, modelGroups, models]);

  const filteredModelGroups = useMemo(() => {
    const query = modelFilter.trim().toLowerCase();
    if (!query) {
      return modelGroups;
    }
    return modelGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((model) => {
          const entry = searchHaystackByRefKey.get(modelRefKey(modelPickerItemRef(model)));
          if (entry) {
            return entry.titleLower.includes(query) || entry.nameLower.includes(query);
          }
          const title = modelDisplayTitleFromMap(model, displayTitleByModelName).toLowerCase();
          return title.includes(query) || model.name.toLowerCase().includes(query);
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [displayTitleByModelName, modelFilter, modelGroups, searchHaystackByRefKey]);

  const activeProfileRef = activeModelProfile ? modelPickerItemRef(activeModelProfile) : undefined;

  return (
    <>
      {filteredModelGroups.length === 0 ? (
        <p className="px-2 py-4 text-center text-xs text-muted-foreground">{labels.noMatches}</p>
      ) : null}
      <Tooltip<ModelPickerItem>
        getItemId={(model) => modelRefKey(modelPickerItemRef(model))}
        delayDuration={0}
      >
        <Tooltip.Zone>
          {filteredModelGroups.length === 0
            ? null
            : filteredModelGroups.map((group) => (
                <ModelPickerGroupSection
                  key={group.providerId}
                  providerId={group.providerId}
                  label={group.label}
                  items={group.items}
                  displayTitleByModelName={displayTitleByModelName}
                  catalogDetailByModelName={catalogDetailByModelName}
                  activeProfileRef={activeProfileRef}
                  activeModelRef={activeModelRef}
                  activeEffort={activeEffort}
                  onSelectModel={onSelectModel}
                />
              ))}
        </Tooltip.Zone>
        <TooltipContent
          appearance="detail"
          side={detailTooltipSide}
          align="start"
          sideOffset={8}
          collisionPadding={16}
          className={cn("z-[200] max-w-[min(20rem,calc(100vw-2rem))] p-3", menuContentClassName)}
          resolveClassName={(activeItem) =>
            resolveModelPickerDetailTooltipWidthClass(
              activeItem,
              modelsByRefKey,
              catalogDetailByModelName,
              activeModelRef,
              activeEffort,
            )
          }
        >
          {(activeItem) => {
            const hoveredModel = activeItem as ModelPickerItem | null;
            if (!hoveredModel) {
              return null;
            }
            const model = applyActiveEffortOverride(
              modelsByRefKey.get(modelRefKey(modelPickerItemRef(hoveredModel))) ?? hoveredModel,
              activeModelRef,
              activeEffort,
            );
            const providerLabel =
              providerLabelByProviderId.get(model.providerId) ?? model.providerId;
            const catalogEntry = catalogDetailByModelName.get(modelCatalogScopeEntryKey(model));

            // The shared tooltip host renders outside this picker's provider subtree.
            return (
              <ModelPickerRuntimeProvider value={runtime}>
                <ModelPickerLabelsProvider value={labels}>
                  <ModelPickerInspectorPanel
                    model={model}
                    catalogEntry={catalogEntry}
                    lastInputTokens={lastInputTokens}
                    providerLabel={providerLabel}
                    onEffortChange={(modelRef, effort) => {
                      onModelEffortSelect?.(modelRef, effort);
                    }}
                    {...(onModelModeSelect ? { onModeChange: onModelModeSelect } : {})}
                    onThinkingEnabledChange={onModelThinkingEnabledSelect}
                    onServiceTierChange={onModelServiceTierSelect}
                  />
                </ModelPickerLabelsProvider>
              </ModelPickerRuntimeProvider>
            );
          }}
        </TooltipContent>
      </Tooltip>
    </>
  );
});

export const ModelPickerMenu = memo(function ModelPickerMenu({
  models,
  modelsLoaded = true,
  catalogHints,
  providers,
  providerCatalog,
  activeModelRef,
  activeEffort,
  lastInputTokens,
  disabled,
  open: openProp,
  onOpenChange,
  onModelSelect,
  onModelEffortSelect,
  onModelModeSelect,
  onModelThinkingEnabledSelect,
  onModelServiceTierSelect,
  shortcutTarget,
  triggerClassName,
  menuContentClassName,
}: ModelPickerMenuProps) {
  const labels = useModelPickerLabels();
  const runtime = useModelPickerRuntime();
  const tooltipActions = useOptionalTooltipStableActions();
  const [internalOpen, setInternalOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const registrationIdRef = useRef<string | null>(null);
  const reactId = useId();

  const isControlled = openProp !== undefined;
  const modelMenuOpen = isControlled ? openProp : internalOpen;
  const suppressTooltip = modelMenuOpen || disabled;
  const setModelMenuOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setInternalOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const activeModelProfile = useMemo(
    () => models.find((model) => modelRefsEqual(modelPickerItemRef(model), activeModelRef)),
    [activeModelRef, models],
  );

  const dir = useDirection();
  const detailTooltipSide = dir === "rtl" ? "left" : "right";
  const modelFilterRef = useRef(modelFilter);
  useLayoutEffect(() => {
    modelFilterRef.current = modelFilter;
  }, [modelFilter]);

  const handleModelFilterChange = useCallback(
    (next: string) => {
      if (next !== modelFilterRef.current) {
        tooltipActions?.dismissIfOpen();
      }
      setModelFilter(next);
    },
    [tooltipActions],
  );

  const dismissOpenListTooltip = useCallback(() => {
    tooltipActions?.dismissIfOpen();
  }, [tooltipActions]);

  const handleSelectModel = useCallback(
    (ref: ModelRef) => {
      dismissOpenListTooltip();
      onModelSelect(ref);
      setModelFilter("");
      setModelMenuOpen(false);
    },
    [dismissOpenListTooltip, onModelSelect, setModelMenuOpen],
  );

  const setModelMenuOpenRef = useRef(setModelMenuOpen);
  useLayoutEffect(() => {
    setModelMenuOpenRef.current = setModelMenuOpen;
  }, [setModelMenuOpen]);

  useEffect(() => {
    if (!shortcutTarget) {
      return;
    }
    const id = shortcutTarget.register({
      open: () => setModelMenuOpenRef.current(true),
      getRoot: () => rootRef.current,
    });
    registrationIdRef.current = id;
    return () => {
      shortcutTarget.unregister(id);
      registrationIdRef.current = null;
    };
  }, [shortcutTarget]);

  const handleTriggerFocus = useCallback(() => {
    const id = registrationIdRef.current;
    if (id) {
      shortcutTarget?.notifyFocused(id);
    }
  }, [shortcutTarget]);

  const activeDirectCatalogEntry = useMemo(
    () =>
      activeModelProfile
        ? findModelCatalogEntryDirect(activeModelProfile, catalogHints)
        : undefined,
    [activeModelProfile, catalogHints],
  );

  const activeCatalogEntry = useMemo(
    () => (modelHasCatalogDetail(activeDirectCatalogEntry) ? activeDirectCatalogEntry : undefined),
    [activeDirectCatalogEntry],
  );

  const activeDisplayTitle = useMemo(
    () =>
      activeModelProfile
        ? modelCatalogDisplayTitle(runtime, activeModelProfile, activeDirectCatalogEntry)
        : undefined,
    [activeDirectCatalogEntry, activeModelProfile, runtime],
  );

  const activeModelUnavailable =
    modelsLoaded &&
    Boolean(activeModelRef.providerId.trim() && activeModelRef.name.trim()) &&
    !activeModelProfile;

  if (models.length === 0) {
    if (activeModelUnavailable) {
      return (
        <span
          data-composer-chrome-static=""
          data-model-unavailable="true"
          title={labels.modelUnavailableHint}
          className="inline-flex min-w-0 max-w-full cursor-default items-center gap-1 px-1 text-xs text-amber-600 dark:text-amber-400"
        >
          <AlertTriangle className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
          <span className="min-w-0 truncate">{activeModelRef.name}</span>
        </span>
      );
    }
    return (
      <span
        data-composer-chrome-static=""
        className="cursor-default px-1 text-xs text-muted-foreground"
      >
        {labels.noModelsAvailable}
      </span>
    );
  }

  const effectiveActiveModelProfile = activeModelProfile
    ? applyActiveEffortOverride(activeModelProfile, activeModelRef, activeEffort)
    : undefined;
  const activeOutOfRange = effectiveActiveModelProfile
    ? hasOutOfRangeKnobSelection(effectiveActiveModelProfile, activeCatalogEntry)
    : false;

  return (
    <div ref={rootRef} data-model-picker-root data-model-picker-id={reactId} className="min-w-0">
      <FilteredOverlayMenu
        variant="filtered-list"
        open={modelMenuOpen}
        onOpenChange={(open) => {
          if (!open) {
            dismissOpenListTooltip();
          }
          setModelMenuOpen(open);
          if (!open) {
            setModelFilter("");
          }
        }}
        filterValue={modelFilter}
        onFilterChange={handleModelFilterChange}
        filterPlaceholder={labels.searchModels}
        trigger={
          <Tooltip
            open={suppressTooltip ? false : undefined}
            delayDuration={MODEL_PICKER_TOOLTIP_SHOW_DELAY_MS}
            disableHoverableContent
          >
            <TooltipTrigger asChild>
              <FilteredOverlayMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={labels.selectModel}
                  title={activeModelUnavailable ? labels.modelUnavailableHint : undefined}
                  data-model-unavailable={activeModelUnavailable ? "true" : undefined}
                  disabled={disabled}
                  onFocus={handleTriggerFocus}
                  className={cn(
                    DESKTOP_GHOST_MENU_TRIGGER,
                    DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                    activeOutOfRange
                      ? "text-destructive"
                      : activeModelUnavailable
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground",
                    triggerClassName,
                  )}
                >
                  {activeOutOfRange ? (
                    <AlertTriangle
                      className="size-3 shrink-0 text-destructive"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                  ) : activeModelUnavailable ? (
                    <AlertTriangle
                      className="size-3 shrink-0 text-amber-600 dark:text-amber-400"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                  ) : null}
                  {effectiveActiveModelProfile ? (
                    <ModelPickerTriggerLabel
                      name={activeDisplayTitle ?? effectiveActiveModelProfile.name}
                      effort={activeEffort ?? selectedModelEffort(effectiveActiveModelProfile)}
                      model={effectiveActiveModelProfile}
                      lastInputTokens={lastInputTokens}
                      catalogEntry={activeCatalogEntry}
                    />
                  ) : activeModelUnavailable ? (
                    <span className="min-w-0 truncate">{activeModelRef.name}</span>
                  ) : (
                    <span className="min-w-0 truncate">
                      {modelRefKey(activeModelRef) || labels.selectModel}
                    </span>
                  )}
                  <ChevronDown
                    className="size-3 shrink-0 text-muted-foreground/80"
                    aria-hidden
                    strokeWidth={1.75}
                  />
                </button>
              </FilteredOverlayMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {activeModelUnavailable ? (
                labels.modelUnavailableHint
              ) : (
                <>
                  {labels.selectModel} <ModelPickerShortcutKbd />
                </>
              )}
            </TooltipContent>
          </Tooltip>
        }
      >
        <ModelPickerMenuListContent
          models={models}
          catalogHints={catalogHints}
          providers={providers}
          providerCatalog={providerCatalog}
          activeModelProfile={activeModelProfile}
          activeModelRef={activeModelRef}
          activeEffort={activeEffort}
          lastInputTokens={lastInputTokens}
          modelFilter={modelFilter}
          detailTooltipSide={detailTooltipSide}
          menuContentClassName={menuContentClassName}
          onSelectModel={handleSelectModel}
          onModelEffortSelect={onModelEffortSelect}
          onModelModeSelect={onModelModeSelect}
          onModelThinkingEnabledSelect={onModelThinkingEnabledSelect}
          onModelServiceTierSelect={onModelServiceTierSelect}
        />
      </FilteredOverlayMenu>
    </div>
  );
});

function ModelPickerTriggerLabel({
  name,
  effort,
  model,
  catalogEntry,
  lastInputTokens,
}: {
  name: string;
  effort?: ModelEffortSelection;
  model: ModelPickerModelProfile;
  catalogEntry?: ModelCatalogEntry;
  lastInputTokens?: number;
}) {
  const labels = useModelPickerLabels();
  const suffixTier = serviceTierTriggerSuffixTier(
    effectiveDeclaredServiceTier(model, catalogEntry, lastInputTokens),
  );

  const secondaryLabels: string[] = [];
  if (showsModeControl(model, catalogEntry)) {
    const mode = selectedModelMode(model, catalogEntry);
    const defaultMode = declaredModeOptions(model, catalogEntry)[0];
    if (mode && mode !== defaultMode) {
      secondaryLabels.push(labels.modeValue(mode));
    }
  }

  const effortLabel = modelEffortTriggerLabel(model, effort, catalogEntry, labels.effortValue);
  if (effortLabel !== undefined) {
    secondaryLabels.push(effortLabel);
  }
  if (suffixTier !== undefined) {
    const suffixTierProfile = declaredServiceTierProfileById(model, suffixTier, catalogEntry);
    secondaryLabels.push(
      suffixTierProfile
        ? declaredServiceTierDisplayLabel(suffixTierProfile, labels.serviceTierValue)
        : labels.serviceTierValue(suffixTier),
    );
  }

  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline gap-1.5">
      <span className="min-w-0 truncate">{name}</span>
      {secondaryLabels.map((label) => (
        <span key={label} className="shrink-0 text-foreground-subtle">
          {label}
        </span>
      ))}
    </span>
  );
}
