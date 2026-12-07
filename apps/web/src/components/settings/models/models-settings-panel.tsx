import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Search } from "@spiritagent/icons/search";
import { AlertTriangle, Layers } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  ModelCatalogDetailPanel,
  buildModelCatalogDetailMap,
  buildModelCatalogDisplayTitleMap,
  isModelProfileUnknown,
  modelCatalogHasDetailBody,
  modelCatalogScopeEntryKey,
  modelDisplayTitleFromMap,
  modelRefsEqual,
  type ModelCatalogEntry,
} from "@spiritagent/ui/model-picker";
import {
  type ModelDefaultAssignments,
  type ModelDefaultRole,
  type SettingsModelProfile,
  canAssignAsActiveModel,
  canAssignAsImageGenerationModel,
  canAssignAsSecondaryLanguageModel,
  canAssignAsVideoGenerationModel,
  getSupportedModelDefaultRoles,
  modelDefaultActionLabel,
  modelRefKey,
  resolveEffectiveModelRef,
  settingsModelRef,
} from "@/components/settings/models/model-defaults";
import {
  ModelSettingsRowButton,
  ModelSettingsRowWithHover,
} from "@/components/settings/models/model-settings-row";
import { ProviderConnectDialog } from "@/components/settings/models/provider-connect-dialog";
import { ProviderFeaturedSection } from "@/components/settings/models/provider-featured-section";
import { ProviderIcon } from "@/components/settings/models/provider-icon";
import {
  ProviderPickerRowButton,
  filterProviderRows,
  providerRowsFromCatalog,
} from "@/components/settings/models/provider-picker-rows";
import type { SettingsFormState, SettingsViewProps } from "@/components/settings/types";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DesktopFormInput } from "@/components/ui/desktop-form-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyCard } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { RovingFocusGroup } from "@/components/ui/roving-focus-group";
import { Tooltip, TooltipContent } from "@/components/ui/tooltip";
import {
  DESKTOP_SETTINGS_CARD_SURFACE,
  DESKTOP_SETTINGS_INSET_DIVIDER,
  DESKTOP_SETTINGS_INSET_DIVIDERS,
} from "@/lib/desktop-chrome";
import {
  DESKTOP_LIST_ITEM_PRIMARY_CLASS,
  DESKTOP_PAGE_TITLE_CLASS,
} from "@/lib/desktop-typography";
import { desktopModelPickerRuntime } from "@/lib/model-picker-runtime";
import { runAfterRadixOverlayClose } from "@/lib/overlay-motion";
import {
  buildNeutralPickerModels,
  contributionSelectionKey,
  toNeutralCatalogHints,
} from "@/lib/provider-model-profiles";
import { cn } from "@/lib/utils";
import type {
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
  ProviderUnavailableReasonDto,
} from "@/types";

function unavailableHintKey(reason: ProviderUnavailableReasonDto | undefined): string {
  switch (reason) {
    case "extension-missing":
      return "settings.providerUnavailableExtensionMissing";
    case "extension-disabled":
      return "settings.providerUnavailableExtensionDisabled";
    case "contribution-missing":
      return "settings.providerUnavailableContributionMissing";
    case "activation-failed":
      return "settings.providerUnavailableActivationFailed";
    case "capability-mismatch":
      return "settings.providerUnavailableCapabilityMismatch";
    case "instance-disabled":
      return "settings.providerUnavailableInstanceDisabled";
    default:
      return "settings.providerUnavailableActivationFailed";
  }
}

type ProviderCardItem = {
  id: string;
  displayLabel: string;
  iconDataUrl?: string;
  iconMonochrome: boolean;
  status: "ready" | "unavailable";
  unavailableReason?: ProviderUnavailableReasonDto;
  unavailableDetail?: string;
  contribution?: ProviderContributionSummaryDto;
  models: SettingsModelProfile[];
  hasKey: boolean;
};

function modelHasSettingsHoverDetail(
  model: SettingsModelProfile,
  catalogEntry: ModelCatalogEntry | undefined,
): boolean {
  return (
    catalogEntry !== undefined ||
    model.profile !== undefined ||
    modelCatalogHasDetailBody({ model, catalogEntry })
  );
}

/**
 * Settings catalog-info tooltip is read-only. The model picker list tooltip hosts
 * semantic knob controls and stays hoverable.
 */
export function ModelsSettingsPanel({
  settings,
  snapshot,
  providerCatalog,
  providerInstances,
  modelsBusy,
  modelsPreviewBusy,
  onSavePatch,
  onProviderConnect,
  onProviderDisconnect,
  onProviderModelsRefresh,
  onProviderModelsAdd,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onOpenExternalUrl,
}: Pick<
  SettingsViewProps,
  | "settings"
  | "snapshot"
  | "providerCatalog"
  | "providerInstances"
  | "modelsBusy"
  | "modelsPreviewBusy"
  | "onSavePatch"
  | "onProviderConnect"
  | "onProviderDisconnect"
  | "onProviderModelsRefresh"
  | "onProviderModelsAdd"
  | "onProviderAuthBegin"
  | "onProviderAuthPoll"
  | "onProviderAuthCancel"
  | "onOpenExternalUrl"
>) {
  const { t, i18n } = useTranslation();
  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [providerQuery, setProviderQuery] = useState("");
  const providerSearchInputRef = useRef<HTMLInputElement>(null);
  const providerListRef = useRef<HTMLDivElement>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  /** Increments on each connection attempt in this session; used as ProviderConnectDialog's key to remount and reset the form. */
  const [connectTarget, setConnectTarget] = useState<{
    contribution: ProviderContributionSummaryDto;
    existingInstanceId?: string;
    existingConfig?: Record<string, unknown>;
    existingLabel?: string;
    initialPhase?: "models";
    session: number;
  } | null>(null);
  const [modelDefaultsDialogTarget, setModelDefaultsDialogTarget] = useState<string | null>(null);
  const [modelDefaultsDialogOpen, setModelDefaultsDialogOpen] = useState(false);
  const [modelDefaultAssignments, setModelDefaultAssignments] = useState<ModelDefaultAssignments>({
    activeModel: false,
    imageGenerationModel: false,
    videoGenerationModel: false,
    secondaryLanguageModel: false,
  });
  const [disconnectProviderTarget, setDisconnectProviderTarget] = useState<string | null>(null);

  const providerConfigById = useMemo(
    () =>
      new Map(
        (snapshot?.config.providers ?? []).map((entry) => [
          entry.id,
          entry.config as Record<string, unknown> | undefined,
        ]),
      ),
    [snapshot?.config.providers],
  );

  const catalogByProviderId = useMemo(
    () => new Map(providerCatalog.map((item) => [item.providerId, item] as const)),
    [providerCatalog],
  );
  const catalogByExtensionAndProvider = useMemo(
    () => new Map(providerCatalog.map((item) => [contributionSelectionKey(item), item] as const)),
    [providerCatalog],
  );

  const allModels = useMemo<SettingsModelProfile[]>(() => {
    const keyPresence = new Map(
      (snapshot?.config.models ?? []).map((model) => [
        modelRefKey(model.ref),
        Boolean(model.keyConfigured),
      ]),
    );
    return buildNeutralPickerModels(providerInstances, snapshot?.config.models, {
      includeUnavailable: true,
    }).map((model) => ({
      ...model,
      keyConfigured: keyPresence.get(modelRefKey(model.ref)) ?? false,
    }));
  }, [providerInstances, snapshot?.config.models]);

  const providerCards = useMemo<ProviderCardItem[]>(() => {
    if (providerInstances.length > 0) {
      return providerInstances.map((instance: ProviderInspectedInstanceDto) => {
        const contribution =
          instance.contribution ??
          catalogByExtensionAndProvider.get(`${instance.extensionId}::${instance.provider}`) ??
          catalogByProviderId.get(instance.provider);
        const displayLabel =
          instance.label?.trim() || contribution?.displayName || instance.provider || instance.id;
        const instanceModels = allModels.filter((model) => model.providerId === instance.id);
        return {
          id: instance.id,
          displayLabel,
          ...(contribution?.iconDataUrl ? { iconDataUrl: contribution.iconDataUrl } : {}),
          iconMonochrome: contribution?.iconMonochrome ?? false,
          status: instance.status,
          ...(instance.unavailableReason ? { unavailableReason: instance.unavailableReason } : {}),
          ...(instance.unavailableDetail ? { unavailableDetail: instance.unavailableDetail } : {}),
          ...(contribution ? { contribution } : {}),
          models: instanceModels,
          hasKey: instanceModels.some((model) => model.keyConfigured),
        };
      });
    }

    const legacyProviders = snapshot?.config.providers ?? [];
    return legacyProviders.map((entry) => {
      const contribution = catalogByProviderId.get(entry.id);
      const displayLabel = entry.label?.trim() || contribution?.displayName || entry.id;
      const entryModels = allModels.filter((model) => model.providerId === entry.id);
      return {
        id: entry.id,
        displayLabel,
        ...(contribution?.iconDataUrl ? { iconDataUrl: contribution.iconDataUrl } : {}),
        iconMonochrome: contribution?.iconMonochrome ?? false,
        status: "ready",
        ...(contribution ? { contribution } : {}),
        models: entryModels,
        hasKey: entryModels.some((model) => model.keyConfigured),
      };
    });
  }, [
    allModels,
    catalogByExtensionAndProvider,
    catalogByProviderId,
    providerInstances,
    snapshot?.config.providers,
  ]);

  const activeModel = resolveEffectiveModelRef(settings.activeModel, snapshot?.config.activeModel);
  const imageGenerationModel =
    settings.imageGenerationModel ?? snapshot?.config.imageGenerationModel;
  const videoGenerationModel =
    settings.videoGenerationModel ?? snapshot?.config.videoGenerationModel;
  const secondaryLanguageModel =
    settings.secondaryLanguageModel ?? snapshot?.config.secondaryLanguageModel;

  const modelDefaultsDialogModel =
    modelDefaultsDialogTarget === null
      ? null
      : (allModels.find(
          (model) => modelRefKey(settingsModelRef(model)) === modelDefaultsDialogTarget,
        ) ?? null);
  const modelDefaultsDialogRef =
    modelDefaultsDialogModel === null ? null : settingsModelRef(modelDefaultsDialogModel);
  const canAssignActiveRole =
    modelDefaultsDialogModel !== null &&
    canAssignAsActiveModel(
      modelDefaultsDialogModel,
      modelDefaultsDialogRef !== null && modelRefsEqual(modelDefaultsDialogRef, activeModel),
    );
  const canAssignImageGenerationRole =
    modelDefaultsDialogModel !== null &&
    canAssignAsImageGenerationModel(
      modelDefaultsDialogModel,
      imageGenerationModel !== undefined &&
        modelDefaultsDialogRef !== null &&
        modelRefsEqual(modelDefaultsDialogRef, imageGenerationModel),
    );
  const canAssignVideoGenerationRole =
    modelDefaultsDialogModel !== null &&
    canAssignAsVideoGenerationModel(
      modelDefaultsDialogModel,
      videoGenerationModel !== undefined &&
        modelDefaultsDialogRef !== null &&
        modelRefsEqual(modelDefaultsDialogRef, videoGenerationModel),
    );
  const canAssignSecondaryLanguageModelRole =
    modelDefaultsDialogModel !== null &&
    canAssignAsSecondaryLanguageModel(
      modelDefaultsDialogModel,
      secondaryLanguageModel !== undefined &&
        modelDefaultsDialogRef !== null &&
        modelRefsEqual(modelDefaultsDialogRef, secondaryLanguageModel),
    );
  const isModelDefaultsDialogModelActive =
    modelDefaultsDialogRef !== null && modelRefsEqual(modelDefaultsDialogRef, activeModel);
  const isModelDefaultsDialogModelSecondary =
    secondaryLanguageModel !== undefined &&
    modelDefaultsDialogRef !== null &&
    modelRefsEqual(modelDefaultsDialogRef, secondaryLanguageModel);
  const hasModelDefaultAssignmentChanges =
    modelDefaultsDialogModel !== null &&
    (modelDefaultAssignments.activeModel !== isModelDefaultsDialogModelActive ||
      modelDefaultAssignments.imageGenerationModel !==
        (modelDefaultsDialogRef !== null &&
          imageGenerationModel !== undefined &&
          modelRefsEqual(modelDefaultsDialogRef, imageGenerationModel)) ||
      modelDefaultAssignments.videoGenerationModel !==
        (modelDefaultsDialogRef !== null &&
          videoGenerationModel !== undefined &&
          modelRefsEqual(modelDefaultsDialogRef, videoGenerationModel)) ||
      modelDefaultAssignments.secondaryLanguageModel !== isModelDefaultsDialogModelSecondary);

  const neutralCatalogHints = useMemo(
    () => toNeutralCatalogHints(snapshot?.config.modelCatalogHints),
    [snapshot?.config.modelCatalogHints],
  );
  const catalogDetailByModelName = useMemo(
    () => buildModelCatalogDetailMap(allModels, neutralCatalogHints),
    [allModels, neutralCatalogHints],
  );
  const displayTitleByModelName = useMemo(
    () =>
      buildModelCatalogDisplayTitleMap(desktopModelPickerRuntime, allModels, neutralCatalogHints),
    [allModels, neutralCatalogHints],
  );

  const openProviderPicker = () => {
    setProviderQuery("");
    setProviderDialogOpen(true);
  };

  const startConnect = (
    contribution: ProviderContributionSummaryDto,
    existing?: {
      instanceId?: string;
      config?: Record<string, unknown>;
      label?: string;
      initialPhase?: "models";
    },
  ) => {
    setProviderDialogOpen(false);
    setConnectTarget((prev) => ({
      contribution,
      ...(existing?.instanceId ? { existingInstanceId: existing.instanceId } : {}),
      ...(existing?.config ? { existingConfig: existing.config } : {}),
      ...(existing?.label ? { existingLabel: existing.label } : {}),
      ...(existing?.initialPhase ? { initialPhase: existing.initialPhase } : {}),
      session: (prev?.session ?? 0) + 1,
    }));
    setConnectDialogOpen(true);
  };

  const handleSelectProviderFromPicker = (contribution: ProviderContributionSummaryDto) => {
    const existingInstance = providerInstances.find(
      (instance) =>
        instance.extensionId === contribution.extensionId &&
        instance.provider === contribution.providerId,
    );
    if (existingInstance) {
      startConnect(contribution, {
        instanceId: existingInstance.id,
        config: providerConfigById.get(existingInstance.id),
        ...(existingInstance.label ? { label: existingInstance.label } : {}),
      });
      return;
    }
    const existingCard = providerCards.find(
      (card) =>
        card.contribution &&
        contributionSelectionKey(card.contribution) === contributionSelectionKey(contribution),
    );
    if (existingCard) {
      startConnect(contribution, {
        instanceId: existingCard.id,
        config: providerConfigById.get(existingCard.id),
        label: existingCard.displayLabel,
      });
      return;
    }
    startConnect(contribution);
  };

  const filteredProviders = filterProviderRows(
    providerRowsFromCatalog(providerCatalog, i18n.resolvedLanguage ?? i18n.language),
    providerQuery,
  );
  const isProviderFiltering = providerQuery.trim().length > 0;
  const featuredProviders = filteredProviders.filter((row) => row.featured);
  const restProviders = filteredProviders.filter((row) => !row.featured);
  const showFeaturedProviders = !isProviderFiltering && featuredProviders.length > 0;
  const visibleProviders = isProviderFiltering ? filteredProviders : restProviders;

  const collectProviderListButtons = (container: HTMLElement | null): HTMLElement[] => {
    if (!container) {
      return [];
    }
    return Array.from(container.querySelectorAll<HTMLElement>("button:not([disabled])"));
  };

  const focusProviderListButton = (item: HTMLElement | undefined): void => {
    if (!item) {
      return;
    }
    item.focus();
    item.scrollIntoView({ block: "nearest" });
  };

  const handleProviderSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusProviderListButton(collectProviderListButtons(providerListRef.current)[0]);
    }
  };

  const handleProviderListKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    const item =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("button:not([disabled])")
        : null;
    if (!item) {
      return;
    }
    const items = collectProviderListButtons(providerListRef.current);
    const index = items.indexOf(item);
    if (index < 0) {
      return;
    }
    if (event.key === "ArrowUp" && index === 0) {
      event.preventDefault();
      event.stopPropagation();
      providerSearchInputRef.current?.focus();
    }
  };

  const openModelDefaultsDialog = (model: SettingsModelProfile) => {
    const modelRef = settingsModelRef(model);
    setModelDefaultsDialogTarget(modelRefKey(modelRef));
    setModelDefaultAssignments({
      activeModel: modelRefsEqual(modelRef, activeModel),
      imageGenerationModel:
        imageGenerationModel !== undefined && modelRefsEqual(modelRef, imageGenerationModel),
      videoGenerationModel:
        videoGenerationModel !== undefined && modelRefsEqual(modelRef, videoGenerationModel),
      secondaryLanguageModel:
        secondaryLanguageModel !== undefined && modelRefsEqual(modelRef, secondaryLanguageModel),
    });
    setModelDefaultsDialogOpen(true);
  };

  const dismissModelDefaultsDialog = useCallback(() => {
    setModelDefaultsDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setModelDefaultsDialogTarget(null);
      setModelDefaultAssignments({
        activeModel: false,
        imageGenerationModel: false,
        videoGenerationModel: false,
        secondaryLanguageModel: false,
      });
    });
  }, []);

  const saveModelDefaultAssignments = async () => {
    if (!modelDefaultsDialogModel) {
      return;
    }

    const patch: Partial<SettingsFormState> = {};

    if (
      modelDefaultAssignments.activeModel &&
      !modelRefsEqual(modelDefaultsDialogRef!, activeModel)
    ) {
      patch.activeModel = modelDefaultsDialogRef!;
    }

    if (canAssignImageGenerationRole) {
      if (
        modelDefaultAssignments.imageGenerationModel &&
        (imageGenerationModel === undefined ||
          !modelRefsEqual(modelDefaultsDialogRef!, imageGenerationModel))
      ) {
        patch.imageGenerationModel = modelDefaultsDialogRef!;
      } else if (
        !modelDefaultAssignments.imageGenerationModel &&
        imageGenerationModel !== undefined &&
        modelRefsEqual(modelDefaultsDialogRef!, imageGenerationModel)
      ) {
        patch.imageGenerationModel = undefined;
      }
    }

    if (canAssignVideoGenerationRole) {
      if (
        modelDefaultAssignments.videoGenerationModel &&
        (videoGenerationModel === undefined ||
          !modelRefsEqual(modelDefaultsDialogRef!, videoGenerationModel))
      ) {
        patch.videoGenerationModel = modelDefaultsDialogRef!;
      } else if (
        !modelDefaultAssignments.videoGenerationModel &&
        videoGenerationModel !== undefined &&
        modelRefsEqual(modelDefaultsDialogRef!, videoGenerationModel)
      ) {
        patch.videoGenerationModel = undefined;
      }
    }

    if (canAssignSecondaryLanguageModelRole) {
      if (
        modelDefaultAssignments.secondaryLanguageModel &&
        (secondaryLanguageModel === undefined ||
          !modelRefsEqual(modelDefaultsDialogRef!, secondaryLanguageModel))
      ) {
        patch.secondaryLanguageModel = modelDefaultsDialogRef!;
      } else if (
        !modelDefaultAssignments.secondaryLanguageModel &&
        secondaryLanguageModel !== undefined &&
        modelRefsEqual(modelDefaultsDialogRef!, secondaryLanguageModel)
      ) {
        patch.secondaryLanguageModel = undefined;
      }
    }

    if (Object.keys(patch).length === 0) {
      dismissModelDefaultsDialog();
      return;
    }

    await onSavePatch(patch);
    dismissModelDefaultsDialog();
  };

  const saveSingleModelDefaultRole = async (
    model: SettingsModelProfile,
    role: ModelDefaultRole,
  ) => {
    const patch: Partial<SettingsFormState> = {};
    const modelRef = settingsModelRef(model);

    if (role === "activeModel") {
      if (!modelRefsEqual(modelRef, activeModel)) {
        patch.activeModel = modelRef;
      }
    } else if (role === "imageGenerationModel") {
      if (imageGenerationModel === undefined || !modelRefsEqual(modelRef, imageGenerationModel)) {
        patch.imageGenerationModel = modelRef;
      }
    } else if (role === "videoGenerationModel") {
      if (videoGenerationModel === undefined || !modelRefsEqual(modelRef, videoGenerationModel)) {
        patch.videoGenerationModel = modelRef;
      }
    } else if (
      secondaryLanguageModel === undefined ||
      !modelRefsEqual(modelRef, secondaryLanguageModel)
    ) {
      patch.secondaryLanguageModel = modelRef;
    }

    if (Object.keys(patch).length === 0) {
      return;
    }

    await onSavePatch(patch);
  };

  const handleModelDefaultAction = (model: SettingsModelProfile) => {
    const supportedRoles = getSupportedModelDefaultRoles(
      model,
      activeModel,
      imageGenerationModel,
      videoGenerationModel,
      secondaryLanguageModel,
    );

    if (supportedRoles.length === 0) {
      openModelDefaultsDialog(model);
      return;
    }

    if (supportedRoles.length === 1) {
      void (async () => {
        try {
          await saveSingleModelDefaultRole(model, supportedRoles[0]);
        } catch {
          /* runtimeError */
        }
      })();
      return;
    }

    openModelDefaultsDialog(model);
  };

  const renderModelStatusBadges = (model: SettingsModelProfile) => {
    const unknown = isModelProfileUnknown(model);
    if (!model.delisted && !unknown) {
      return undefined;
    }
    return (
      <>
        {model.delisted ? (
          <Badge
            variant="outline"
            className="border-amber-500/40 text-[10px] text-amber-600 dark:text-amber-400"
          >
            {t("settings.modelDelisted")}
          </Badge>
        ) : null}
        {unknown ? (
          <Badge variant="outline" className="text-[10px] text-muted-foreground">
            {t("settings.unknownCapabilities")}
          </Badge>
        ) : null}
      </>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={DESKTOP_PAGE_TITLE_CLASS}>{t("settings.modelsTitle")}</h1>
        <Button
          type="button"
          size="sm"
          onClick={openProviderPicker}
          disabled={modelsBusy || modelsPreviewBusy}
        >
          {t("settings.connectProvider")}
        </Button>
      </div>

      <div className="space-y-3">
        {providerCards.length === 0 ? (
          <EmptyCard
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
            icon={<Layers strokeWidth={1.75} />}
            title={t("settings.modelsEmpty")}
            description={t("settings.modelsEmptyDescription")}
          />
        ) : (
          <>
            {providerCards.map((card) => (
              <div key={card.id} className={cn(DESKTOP_SETTINGS_CARD_SURFACE, "overflow-hidden")}>
                <div
                  className={cn(
                    DESKTOP_SETTINGS_INSET_DIVIDER,
                    "flex items-center justify-between gap-3 px-4 py-3 sm:px-5",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ProviderIcon
                      iconDataUrl={card.iconDataUrl}
                      monochrome={card.iconMonochrome}
                      className="size-4 text-foreground"
                    />
                    <span className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>{card.displayLabel}</span>
                    {card.status === "unavailable" ? (
                      <Badge
                        variant="outline"
                        className="shrink-0 gap-1 border-amber-500/40 text-amber-600 dark:text-amber-400"
                      >
                        <AlertTriangle className="size-3" aria-hidden strokeWidth={1.75} />
                        {t("settings.providerUnavailable")}
                      </Badge>
                    ) : card.hasKey ? (
                      <Badge variant="secondary" className="text-muted-foreground shrink-0">
                        {t("settings.keySaved")}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {card.status === "ready" && card.contribution?.models.manual ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        disabled={modelsBusy || modelsPreviewBusy}
                        onClick={() =>
                          startConnect(card.contribution!, {
                            instanceId: card.id,
                            config: providerConfigById.get(card.id),
                            label: card.displayLabel,
                            initialPhase: "models",
                          })
                        }
                      >
                        {t("settings.providerAddManualModel")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="shrink-0"
                      disabled={modelsBusy || modelsPreviewBusy}
                      onClick={() => setDisconnectProviderTarget(card.id)}
                    >
                      {t("settings.disconnectProvider")}
                    </Button>
                  </div>
                </div>

                {card.status === "unavailable" ? (
                  <div className="space-y-1 px-4 py-4 sm:px-5">
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t(unavailableHintKey(card.unavailableReason))}
                    </p>
                    {card.unavailableDetail ? (
                      <p className="font-mono text-[11px] text-muted-foreground/80">
                        {card.unavailableDetail}
                      </p>
                    ) : null}
                  </div>
                ) : card.models.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t("settings.providerCatalogEmpty")}
                    </p>
                    {card.contribution ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={modelsBusy || modelsPreviewBusy}
                        onClick={() =>
                          startConnect(card.contribution!, {
                            instanceId: card.id,
                            config: providerConfigById.get(card.id),
                            label: card.displayLabel,
                          })
                        }
                      >
                        {t("settings.reconnectProvider")}
                      </Button>
                    ) : null}
                  </div>
                ) : card.models.some((model) =>
                    modelHasSettingsHoverDetail(
                      model,
                      catalogDetailByModelName.get(modelCatalogScopeEntryKey(model)),
                    ),
                  ) ? (
                  <Tooltip<SettingsModelProfile>
                    getItemId={(model) => modelRefKey(settingsModelRef(model))}
                    delayDuration={300}
                    disableHoverableContent
                  >
                    <RovingFocusGroup asChild orientation="vertical">
                      <Tooltip.Zone className={DESKTOP_SETTINGS_INSET_DIVIDERS}>
                        {card.models.map((model) => {
                          const modelRef = settingsModelRef(model);
                          const supportedDefaultRoles = getSupportedModelDefaultRoles(
                            model,
                            activeModel,
                            imageGenerationModel,
                            videoGenerationModel,
                            secondaryLanguageModel,
                          );
                          const defaultActionLabel = modelDefaultActionLabel(supportedDefaultRoles);
                          const rowDisabled = modelsBusy || modelsPreviewBusy;
                          const displayTitle = modelDisplayTitleFromMap(
                            model,
                            displayTitleByModelName,
                          );
                          const badges = renderModelStatusBadges(model);
                          const hasHoverDetail = modelHasSettingsHoverDetail(
                            model,
                            catalogDetailByModelName.get(modelCatalogScopeEntryKey(model)),
                          );
                          if (!hasHoverDetail) {
                            return (
                              <ModelSettingsRowButton
                                key={modelRefKey(modelRef)}
                                model={model}
                                displayTitle={displayTitle}
                                defaultActionLabel={defaultActionLabel}
                                badges={badges}
                                disabled={rowDisabled}
                                onDefaultAction={() => handleModelDefaultAction(model)}
                              />
                            );
                          }
                          return (
                            <ModelSettingsRowWithHover
                              key={modelRefKey(modelRef)}
                              model={model}
                              displayTitle={displayTitle}
                              defaultActionLabel={defaultActionLabel}
                              badges={badges}
                              disabled={rowDisabled}
                              onDefaultAction={() => handleModelDefaultAction(model)}
                            />
                          );
                        })}
                      </Tooltip.Zone>
                    </RovingFocusGroup>
                    <TooltipContent
                      appearance="detail"
                      side="right"
                      align="start"
                      sideOffset={8}
                      collisionPadding={16}
                      className="z-[100] w-80 max-w-[min(20rem,calc(100vw-2rem))] p-3"
                    >
                      {(activeRow) => {
                        const row = activeRow as SettingsModelProfile | null;
                        if (!row) {
                          return null;
                        }
                        const catalogEntry = catalogDetailByModelName.get(
                          modelCatalogScopeEntryKey(row),
                        );
                        if (!modelHasSettingsHoverDetail(row, catalogEntry)) {
                          return null;
                        }
                        return (
                          <ModelCatalogDetailPanel
                            model={row}
                            catalogEntry={catalogEntry}
                            providerLabel={card.displayLabel}
                            additionalBadges={
                              secondaryLanguageModel !== undefined &&
                              modelRefsEqual(settingsModelRef(row), secondaryLanguageModel) ? (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] text-secondary-foreground"
                                >
                                  {t("settings.secondary")}
                                </Badge>
                              ) : undefined
                            }
                          />
                        );
                      }}
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <RovingFocusGroup asChild orientation="vertical">
                    <div className={DESKTOP_SETTINGS_INSET_DIVIDERS}>
                      {card.models.map((model) => {
                        const modelRef = settingsModelRef(model);
                        const supportedDefaultRoles = getSupportedModelDefaultRoles(
                          model,
                          activeModel,
                          imageGenerationModel,
                          videoGenerationModel,
                          secondaryLanguageModel,
                        );
                        const defaultActionLabel = modelDefaultActionLabel(supportedDefaultRoles);
                        const displayTitle = modelDisplayTitleFromMap(
                          model,
                          displayTitleByModelName,
                        );
                        return (
                          <ModelSettingsRowButton
                            key={modelRefKey(modelRef)}
                            model={model}
                            displayTitle={displayTitle}
                            defaultActionLabel={defaultActionLabel}
                            badges={renderModelStatusBadges(model)}
                            disabled={modelsBusy || modelsPreviewBusy}
                            onDefaultAction={() => handleModelDefaultAction(model)}
                          />
                        );
                      })}
                    </div>
                  </RovingFocusGroup>
                )}
              </div>
            ))}
          </>
        )}
      </div>

      <Dialog
        open={modelDefaultsDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setModelDefaultsDialogOpen(true);
          } else if (!modelsBusy && !modelsPreviewBusy) {
            dismissModelDefaultsDialog();
          }
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton>
          <DialogHeader>
            <DialogTitle>{t("settings.setAsDefault")}</DialogTitle>
            <DialogDescription>
              {t("settings.setAsDefaultDescription", {
                name: modelDefaultsDialogModel
                  ? modelDisplayTitleFromMap(modelDefaultsDialogModel, displayTitleByModelName)
                  : "",
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-1">
            {canAssignActiveRole ? (
              <div
                className="group/field flex items-start gap-3 rounded-lg border border-dialog-panel-border px-3 py-3 transition-colors data-[disabled=true]:opacity-70"
                data-disabled={
                  modelsBusy || modelsPreviewBusy || isModelDefaultsDialogModelActive || undefined
                }
              >
                <Checkbox
                  id="model-default-active"
                  checked={modelDefaultAssignments.activeModel}
                  disabled={modelsBusy || modelsPreviewBusy || isModelDefaultsDialogModelActive}
                  onCheckedChange={(checked) =>
                    setModelDefaultAssignments((current) => ({
                      ...current,
                      activeModel: checked === true || isModelDefaultsDialogModelActive,
                    }))
                  }
                />
                <div className="grid gap-1.5">
                  <Label htmlFor="model-default-active" className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>
                    {t("settings.activeModelLabel")}
                  </Label>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {isModelDefaultsDialogModelActive
                      ? t("settings.activeModelKeepHint")
                      : t("settings.activeModelUsage")}
                  </p>
                </div>
              </div>
            ) : null}
            {canAssignImageGenerationRole ? (
              <div
                className="group/field flex items-start gap-3 rounded-lg border border-dialog-panel-border px-3 py-3 transition-colors data-[disabled=true]:opacity-70"
                data-disabled={modelsBusy || modelsPreviewBusy || undefined}
              >
                <Checkbox
                  id="model-default-image-generation"
                  checked={modelDefaultAssignments.imageGenerationModel}
                  disabled={modelsBusy || modelsPreviewBusy}
                  onCheckedChange={(checked) =>
                    setModelDefaultAssignments((current) => ({
                      ...current,
                      imageGenerationModel: checked === true,
                    }))
                  }
                />
                <div className="grid gap-1.5">
                  <Label
                    htmlFor="model-default-image-generation"
                    className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}
                  >
                    {t("settings.imageGenModelLabel")}
                  </Label>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t("settings.imageGenModelUsage")}
                  </p>
                </div>
              </div>
            ) : null}
            {canAssignVideoGenerationRole ? (
              <div
                className="group/field flex items-start gap-3 rounded-lg border border-dialog-panel-border px-3 py-3 transition-colors data-[disabled=true]:opacity-70"
                data-disabled={modelsBusy || modelsPreviewBusy || undefined}
              >
                <Checkbox
                  id="model-default-video-generation"
                  checked={modelDefaultAssignments.videoGenerationModel}
                  disabled={modelsBusy || modelsPreviewBusy}
                  onCheckedChange={(checked) =>
                    setModelDefaultAssignments((current) => ({
                      ...current,
                      videoGenerationModel: checked === true,
                    }))
                  }
                />
                <div className="grid gap-1.5">
                  <Label
                    htmlFor="model-default-video-generation"
                    className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}
                  >
                    {t("settings.videoGenModelLabel")}
                  </Label>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t("settings.videoGenModelUsage")}
                  </p>
                </div>
              </div>
            ) : null}
            {canAssignSecondaryLanguageModelRole ? (
              <div
                className="group/field flex items-start gap-3 rounded-lg border border-dialog-panel-border px-3 py-3 transition-colors data-[disabled=true]:opacity-70"
                data-disabled={modelsBusy || modelsPreviewBusy || undefined}
              >
                <Checkbox
                  id="model-default-secondary-language-model"
                  checked={modelDefaultAssignments.secondaryLanguageModel}
                  disabled={modelsBusy || modelsPreviewBusy}
                  onCheckedChange={(checked) =>
                    setModelDefaultAssignments((current) => ({
                      ...current,
                      secondaryLanguageModel: checked === true,
                    }))
                  }
                />
                <div className="grid gap-1.5">
                  <Label
                    htmlFor="model-default-secondary-language-model"
                    className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}
                  >
                    {t("settings.secondaryLanguageModelLabel")}
                  </Label>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t("settings.secondaryLanguageModelUsage")}
                  </p>
                </div>
              </div>
            ) : null}
            {!canAssignActiveRole &&
            !canAssignImageGenerationRole &&
            !canAssignVideoGenerationRole &&
            !canAssignSecondaryLanguageModelRole ? (
              <div className="rounded-lg border border-dashed border-dialog-panel-border px-3 py-4 text-sm text-muted-foreground">
                {t("settings.noDefaultRolesForModel")}
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <DialogFooterActions>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={dismissModelDefaultsDialog}
                disabled={modelsBusy || modelsPreviewBusy}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={modelsBusy || modelsPreviewBusy || !hasModelDefaultAssignmentChanges}
                onClick={() => {
                  void (async () => {
                    try {
                      await saveModelDefaultAssignments();
                    } catch {
                      /* runtimeError */
                    }
                  })();
                }}
              >
                {modelsBusy ? (
                  <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                ) : null}
                {t("common.save")}
              </Button>
            </DialogFooterActions>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={disconnectProviderTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDisconnectProviderTarget(null);
          }
        }}
        title={t("settings.disconnectProviderConfirmTitle", {
          provider: disconnectProviderTarget
            ? (providerCards.find((entry) => entry.id === disconnectProviderTarget)?.displayLabel ??
              disconnectProviderTarget)
            : "",
        })}
        description={t("settings.disconnectProviderConfirmDescription")}
        confirmLabel={t("settings.disconnectProvider")}
        cancelLabel={t("common.cancel")}
        busy={modelsBusy}
        onConfirm={async () => {
          const instanceId = disconnectProviderTarget;
          if (!instanceId) {
            return;
          }
          try {
            await onProviderDisconnect({ instanceId });
            setDisconnectProviderTarget(null);
          } catch {
            /* runtimeError */
          }
        }}
      />

      <Dialog
        open={providerDialogOpen}
        onOpenChange={(open) => {
          setProviderDialogOpen(open);
          if (!open) {
            setProviderQuery("");
          }
        }}
      >
        <DialogContent className="sm:max-w-xl" showCloseButton>
          <DialogHeader>
            <DialogTitle aria-label={t("settings.selectProvider")}>
              {t("settings.connectProvider")}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-1">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
                strokeWidth={1.75}
              />
              <DesktopFormInput
                ref={providerSearchInputRef}
                value={providerQuery}
                onChange={(e) => setProviderQuery(e.target.value)}
                onKeyDown={handleProviderSearchKeyDown}
                placeholder={t("common.search")}
                autoComplete="off"
                className="pl-9 pr-3.5"
              />
            </div>
            <ProviderFeaturedSection
              label={t("marketplace.featured")}
              rows={showFeaturedProviders ? featuredProviders : []}
              className="-mx-3 h-[min(28rem,calc(100dvh-6rem))]"
              listClassName={showFeaturedProviders ? "pt-1" : undefined}
              listRef={providerListRef}
              onListKeyDownCapture={handleProviderListKeyDownCapture}
              type="hover"
              hideScrollbar
              onSelect={handleSelectProviderFromPicker}
            >
              {filteredProviders.length === 0 ? (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                  {t("app.noMatches")}
                </p>
              ) : (
                visibleProviders.map((row) => (
                  <ProviderPickerRowButton
                    key={row.id}
                    row={row}
                    onSelect={handleSelectProviderFromPicker}
                  />
                ))
              )}
            </ProviderFeaturedSection>
          </div>
        </DialogContent>
      </Dialog>

      {connectTarget !== null ? (
        <ProviderConnectDialog
          key={`${contributionSelectionKey(connectTarget.contribution)}-${connectTarget.session}`}
          contribution={
            catalogByExtensionAndProvider.get(
              contributionSelectionKey(connectTarget.contribution),
            ) ?? connectTarget.contribution
          }
          existingInstanceId={connectTarget.existingInstanceId}
          existingConfig={connectTarget.existingConfig}
          existingLabel={connectTarget.existingLabel}
          initialPhase={connectTarget.initialPhase}
          open={connectDialogOpen}
          onOpenChange={setConnectDialogOpen}
          busy={modelsBusy}
          onProviderConnect={onProviderConnect}
          onProviderModelsRefresh={onProviderModelsRefresh}
          onProviderModelsAdd={onProviderModelsAdd}
          onProviderAuthBegin={onProviderAuthBegin}
          onProviderAuthPoll={onProviderAuthPoll}
          onProviderAuthCancel={onProviderAuthCancel}
          onOpenExternalUrl={onOpenExternalUrl}
        />
      ) : null}
    </div>
  );
}
