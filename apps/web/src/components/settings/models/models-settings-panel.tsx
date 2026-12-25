import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Search } from "@spiritagent/icons/search";
import { AlertTriangle, Layers, RefreshCw } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useIsRtl } from "@/lib/direction";

import {
  ModelCatalogDetailPanel,
  buildModelCatalogDisplayTitleMap,
  groupModelsByProvider,
  isEmptyModelRef,
  modelRefKey,
  modelDisplayTitleFromMap,
  modelRefsEqual,
} from "@spiritagent/ui/model-picker";
import {
  type SettingsModelProfile,
  resolveEffectiveModelRef,
} from "@/components/settings/models/model-defaults";
import { ModelSettingsRow } from "@/components/settings/models/model-settings-row";
import {
  SETTINGS_LIST_ITEM_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { providerSettingsAnchor } from "@/components/settings/settings-items";
import { ProviderConnectDialog } from "@/components/settings/models/provider-connect-dialog";
import { ProviderFeaturedSection } from "@/components/settings/models/provider-featured-section";
import { ProviderIcon } from "@/components/settings/models/provider-icon";
import {
  ProviderPickerRowButton,
  filterProviderRows,
  providerRowsFromCatalog,
} from "@/components/settings/models/provider-picker-rows";
import type { SettingsViewProps } from "@/components/settings/types";
import { AlertDialog } from "@spiritagent/ui/alert-dialog";
import { Badge } from "@spiritagent/ui/badge";
import { Button } from "@spiritagent/ui/button";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@spiritagent/ui/dialog";
import { EmptyCard } from "@spiritagent/ui/empty";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { Tooltip, TooltipContent } from "@spiritagent/ui/tooltip";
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
import {
  buildNeutralPickerModels,
  canSelectProviderModels,
  canUseForConversation,
  contributionSelectionKey,
  providerInstanceLabel,
} from "@/lib/provider-model-profiles";
import { cn } from "@spiritagent/ui/cn";
import type {
  ProviderCatalogStatusDto,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
  ProviderUnavailableReasonDto,
} from "@spiritagent/api/types";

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
  canSelectModels: boolean;
  unavailableReason?: ProviderUnavailableReasonDto;
  unavailableDetail?: string;
  contribution?: ProviderContributionSummaryDto;
  catalog?: ProviderCatalogStatusDto;
  models: SettingsModelProfile[];
};

/**
 * Settings catalog-info tooltip is read-only. The model picker list tooltip hosts
 * semantic knob controls and stays hoverable.
 */
export function ModelsSettingsPanel({
  settings,
  snapshot,
  providerCatalog,
  providerInstances,
  providerInstancesLoaded = true,
  modelsBusy,
  modelsPreviewBusy,
  onProviderConnect,
  onProviderDisconnect,
  onProviderModelsRefresh,
  onProviderManualModelsAdd,
  onProviderManualModelsRemove,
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
  | "providerInstancesLoaded"
  | "modelsBusy"
  | "modelsPreviewBusy"
  | "onProviderConnect"
  | "onProviderDisconnect"
  | "onProviderModelsRefresh"
  | "onProviderManualModelsAdd"
  | "onProviderManualModelsRemove"
  | "onProviderAuthBegin"
  | "onProviderAuthPoll"
  | "onProviderAuthCancel"
  | "onOpenExternalUrl"
>) {
  const { t, i18n } = useTranslation();
  const isRtl = useIsRtl();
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

  const allModels = useMemo<SettingsModelProfile[]>(
    () =>
      buildNeutralPickerModels(providerInstances, {
        includeUnavailable: true,
      }),
    [providerInstances],
  );

  const displayTitleByModelName = useMemo(
    () => buildModelCatalogDisplayTitleMap(desktopModelPickerRuntime, allModels, undefined),
    [allModels],
  );
  const modelsByProvider = useMemo(
    () => groupModelsByProvider(allModels, displayTitleByModelName),
    [allModels, displayTitleByModelName],
  );

  const providerCards = useMemo<ProviderCardItem[]>(
    () =>
      providerInstances.map((instance: ProviderInspectedInstanceDto) => {
        const contribution =
          instance.contribution ??
          catalogByExtensionAndProvider.get(`${instance.extensionId}::${instance.provider}`) ??
          catalogByProviderId.get(instance.provider);
        return {
          id: instance.id,
          displayLabel: providerInstanceLabel(instance, contribution?.displayName),
          ...(contribution?.iconDataUrl ? { iconDataUrl: contribution.iconDataUrl } : {}),
          iconMonochrome: contribution?.iconMonochrome ?? false,
          status: instance.status,
          canSelectModels: canSelectProviderModels(instance),
          ...(instance.unavailableReason ? { unavailableReason: instance.unavailableReason } : {}),
          ...(instance.unavailableDetail ? { unavailableDetail: instance.unavailableDetail } : {}),
          ...(contribution ? { contribution } : {}),
          ...(instance.catalog ? { catalog: instance.catalog } : {}),
          models: modelsByProvider.get(instance.id) ?? [],
        };
      }),
    [modelsByProvider, catalogByExtensionAndProvider, catalogByProviderId, providerInstances],
  );

  const activeModel = resolveEffectiveModelRef(settings.activeModel, snapshot?.config.activeModel);
  const activeProvider = providerCards.find((card) => card.id === activeModel.providerId);
  const activeModelUnavailable =
    providerInstancesLoaded &&
    !isEmptyModelRef(activeModel) &&
    (!activeProvider?.canSelectModels ||
      (activeProvider.catalog?.state !== "loading" &&
        !activeProvider.models.some(
          (model) =>
            modelRefsEqual(model.ref, activeModel) &&
            canUseForConversation(model, activeProvider.contribution),
        )));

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

      {activeModelUnavailable ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-5 text-amber-800 dark:text-amber-200"
        >
          <AlertTriangle
            className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
            aria-hidden
            strokeWidth={1.75}
          />
          <span>{t("settings.activeModelUnavailable", { model: modelRefKey(activeModel) })}</span>
        </div>
      ) : null}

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
                  {...settingsAnchorProps(providerSettingsAnchor(card.id))}
                  className={cn(
                    SETTINGS_LIST_ITEM_ANCHOR_CLASS,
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
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {card.status === "ready" && card.contribution?.models.catalog ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                        title={t("settings.refreshModels")}
                        aria-label={t("settings.refreshModels")}
                        disabled={
                          modelsBusy || modelsPreviewBusy || card.catalog?.refreshing === true
                        }
                        onClick={() => {
                          void onProviderModelsRefresh({
                            instanceId: card.id,
                            force: true,
                          }).catch(() => undefined);
                        }}
                      >
                        <RefreshCw
                          className={cn("size-3.5", card.catalog?.refreshing && "animate-spin")}
                          aria-hidden
                          strokeWidth={1.75}
                        />
                      </Button>
                    ) : null}
                    {card.status === "ready" &&
                    card.contribution?.models.manual &&
                    !(card.models.length === 0 && !card.contribution.models.catalog) ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        disabled={modelsBusy || modelsPreviewBusy}
                        onClick={() => {
                          if (!card.contribution) {
                            return;
                          }
                          startConnect(card.contribution, {
                            instanceId: card.id,
                            config: providerConfigById.get(card.id),
                            label: card.displayLabel,
                            initialPhase: "models",
                          });
                        }}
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
                ) : card.models.length === 0 && card.catalog?.state === "loading" ? (
                  <div className="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground sm:px-5">
                    <LoaderCircle
                      className="size-3.5 shrink-0 animate-spin"
                      aria-hidden
                      strokeWidth={1.75}
                    />
                    <span>{t("settings.providerLoadingModels")}</span>
                  </div>
                ) : card.models.length === 0 &&
                  !card.contribution?.models.catalog &&
                  card.contribution?.models.manual ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t("settings.providerManualEmpty")}
                    </p>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={modelsBusy || modelsPreviewBusy}
                      onClick={() => {
                        if (!card.contribution) {
                          return;
                        }
                        startConnect(card.contribution, {
                          instanceId: card.id,
                          config: providerConfigById.get(card.id),
                          label: card.displayLabel,
                          initialPhase: "models",
                        });
                      }}
                    >
                      {t("settings.providerAddManualModel")}
                    </Button>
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
                        onClick={() => {
                          if (!card.contribution) {
                            return;
                          }
                          startConnect(card.contribution, {
                            instanceId: card.id,
                            config: providerConfigById.get(card.id),
                            label: card.displayLabel,
                          });
                        }}
                      >
                        {t("settings.reconnectProvider")}
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <Tooltip<SettingsModelProfile>
                    getItemId={(model) => modelRefKey(model.ref)}
                    delayDuration={300}
                    disableHoverableContent
                  >
                    <Tooltip.Zone asChild>
                      <RovingFocusGroup
                        orientation="vertical"
                        role="group"
                        aria-label={card.displayLabel}
                        className={DESKTOP_SETTINGS_INSET_DIVIDERS}
                      >
                        {card.models.map((model) => (
                          <ModelSettingsRow
                            key={modelRefKey(model.ref)}
                            model={model}
                            displayTitle={modelDisplayTitleFromMap(model, displayTitleByModelName)}
                            disabled={modelsBusy || modelsPreviewBusy}
                            onRemove={
                              model.isManual
                                ? () => {
                                    void onProviderManualModelsRemove({
                                      instanceId: card.id,
                                      modelName: model.name,
                                    }).catch(() => undefined);
                                  }
                                : undefined
                            }
                          />
                        ))}
                      </RovingFocusGroup>
                    </Tooltip.Zone>
                    <TooltipContent
                      appearance="detail"
                      side={isRtl ? "left" : "right"}
                      align="start"
                      sideOffset={8}
                      collisionPadding={16}
                      className="z-[100] w-80 max-w-[min(20rem,calc(100vw-2rem))] p-3"
                    >
                      {(activeRow) => {
                        const row = activeRow as SettingsModelProfile | null;
                        return row ? (
                          <ModelCatalogDetailPanel model={row} providerLabel={card.displayLabel} />
                        ) : null;
                      }}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
            ))}
          </>
        )}
      </div>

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
                className="pointer-events-none absolute start-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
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
                className="ps-9 pe-3.5"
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
          onProviderManualModelsAdd={onProviderManualModelsAdd}
          onProviderAuthBegin={onProviderAuthBegin}
          onProviderAuthPoll={onProviderAuthPoll}
          onProviderAuthCancel={onProviderAuthCancel}
          onOpenExternalUrl={onOpenExternalUrl}
        />
      ) : null}
    </div>
  );
}
