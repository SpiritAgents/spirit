import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Search } from "@spiritagent/icons/search";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { ModelCatalogDetailPanel } from "@spiritagent/ui/model-picker";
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
import {
  ChatGptAuthDialog,
  isChatGptOAuthProvider,
  useChatGptOAuthDialog,
} from "@/components/settings/models/chatgpt-auth-dialog";
import { ProviderConnectDialog } from "@/components/settings/models/provider-connect-dialog";
import { ProviderFeaturedSection } from "@/components/settings/models/provider-featured-section";
import {
  ProviderPickerRowButton,
  filterProviderRows,
  localizedProviderRows,
  providerPickerLabel,
} from "@/components/settings/models/provider-picker-rows";
import type { SettingsFormState, SettingsViewProps } from "@/components/settings/types";
import { Layers } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyCard } from "@/components/ui/empty";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog } from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DesktopFormInput } from "@/components/ui/desktop-form-field";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent } from "@/components/ui/tooltip";
import { RovingFocusGroup } from "@/components/ui/roving-focus-group";
import {
  buildModelCatalogDetailMap,
  buildModelCatalogDisplayTitleMap,
  modelCatalogScopeEntryKey,
  modelDisplayTitleFromMap,
} from "@spiritagent/ui/model-picker";
import { desktopModelPickerRuntime } from "@/lib/model-picker-runtime";
import { runAfterRadixOverlayClose } from "@/lib/overlay-motion";
import type { DesktopProviderConfigEntry } from "@/types";
import { modelRefsEqual } from "@spiritagent/ui/model-picker";
import {
  DESKTOP_SETTINGS_CARD_SURFACE,
  DESKTOP_SETTINGS_INSET_DIVIDER,
  DESKTOP_SETTINGS_INSET_DIVIDERS,
} from "@/lib/desktop-chrome";
import {
  DESKTOP_LIST_ITEM_PRIMARY_CLASS,
  DESKTOP_PAGE_TITLE_CLASS,
} from "@/lib/desktop-typography";
import { cn } from "@/lib/utils";

/**
 * Settings catalog-info tooltip is read-only. The model picker list tooltip hosts
 * Thinking / Reasoning effort controls and must stay hoverable.
 */
export function ModelsSettingsPanel({
  settings,
  snapshot,
  modelsBusy,
  modelsPreviewBusy,
  onSavePatch,
  onAddModel,
  onAddProviderModels,
  onPreviewModels,
  onRemoveModel,
  onDisconnectProvider,
  onBeginChatGptOAuth,
  onCompleteChatGptOAuth,
  onCancelChatGptOAuth,
  onOpenExternalUrl,
}: Pick<
  SettingsViewProps,
  | "settings"
  | "snapshot"
  | "modelsBusy"
  | "modelsPreviewBusy"
  | "onSavePatch"
  | "onAddModel"
  | "onAddProviderModels"
  | "onPreviewModels"
  | "onRemoveModel"
  | "onDisconnectProvider"
  | "onBeginChatGptOAuth"
  | "onCompleteChatGptOAuth"
  | "onCancelChatGptOAuth"
  | "onOpenExternalUrl"
>) {
  const { t } = useTranslation();
  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [providerQuery, setProviderQuery] = useState("");
  const providerSearchInputRef = useRef<HTMLInputElement>(null);
  const providerListRef = useRef<HTMLDivElement>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  /** Increments on each connection attempt in this session; used as ProviderConnectDialog's key to remount and reset the form. */
  const [connectTarget, setConnectTarget] = useState<{
    provider: string;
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
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [disconnectProviderTarget, setDisconnectProviderTarget] = useState<string | null>(null);
  const chatGptAuth = useChatGptOAuthDialog({
    onBeginChatGptOAuth,
    onCompleteChatGptOAuth,
    onCancelChatGptOAuth,
  });

  const models = snapshot?.config.models ?? [];
  const configProviders = snapshot?.config.providers ?? [];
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
      : (models.find(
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

  const catalogDetailByModelName = useMemo(
    () => buildModelCatalogDetailMap(models, snapshot?.config.modelCatalogHints),
    [models, snapshot?.config.modelCatalogHints],
  );
  const displayTitleByModelName = useMemo(
    () =>
      buildModelCatalogDisplayTitleMap(
        desktopModelPickerRuntime,
        models,
        snapshot?.config.modelCatalogHints,
      ),
    [models, snapshot?.config.modelCatalogHints],
  );

  function groupDisplayLabel(entry: DesktopProviderConfigEntry): string {
    const custom = entry.label?.trim();
    if (custom) {
      return custom;
    }
    return providerLabel(entry.id);
  }

  function modelsForProvider(entry: DesktopProviderConfigEntry): SettingsModelProfile[] {
    return entry.models
      .map((modelEntry) =>
        models.find((model) => model.providerId === entry.id && model.name === modelEntry.name),
      )
      .filter((model): model is SettingsModelProfile => model !== undefined);
  }

  function providerLabel(providerId: string): string {
    return providerPickerLabel(
      (key, options) => String(t(key, options)),
      providerId,
      snapshot?.config.providerPickerPresets ?? [],
    );
  }

  const openProviderPicker = () => {
    setProviderQuery("");
    setProviderDialogOpen(true);
  };

  const startConnect = (id: string) => {
    setProviderDialogOpen(false);
    if (isChatGptOAuthProvider(id)) {
      chatGptAuth.start(id);
      return;
    }
    setConnectTarget((prev) => ({ provider: id, session: (prev?.session ?? 0) + 1 }));
    setConnectDialogOpen(true);
  };

  const filteredProviders = filterProviderRows(
    localizedProviderRows(
      (key, options) => String(t(key, options)),
      snapshot?.config.providerPickerPresets ?? [],
    ),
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={DESKTOP_PAGE_TITLE_CLASS}>{t("settings.modelsTitle")}</h1>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            openProviderPicker();
          }}
          disabled={modelsBusy || modelsPreviewBusy}
        >
          {t("settings.connectProvider")}
        </Button>
      </div>

      <div className="space-y-3">
        {configProviders.length === 0 ? (
          <EmptyCard
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
            icon={<Layers strokeWidth={1.75} />}
            title={t("settings.modelsEmpty")}
            description={t("settings.modelsEmptyDescription")}
          />
        ) : (
          <>
            {configProviders.map((providerEntry) => {
              const groupModels = modelsForProvider(providerEntry);
              const groupHasKey = groupModels.some((m) => m.keyConfigured);
              const groupLabel = groupDisplayLabel(providerEntry);
              return (
                <div
                  key={providerEntry.id}
                  className={cn(DESKTOP_SETTINGS_CARD_SURFACE, "overflow-hidden")}
                >
                  <div
                    className={cn(
                      DESKTOP_SETTINGS_INSET_DIVIDER,
                      "flex items-center justify-between gap-3 px-4 py-3 sm:px-5",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={DESKTOP_LIST_ITEM_PRIMARY_CLASS}>{groupLabel}</span>
                      {groupHasKey ? (
                        <Badge variant="secondary" className="text-muted-foreground shrink-0">
                          {t("settings.keySaved")}
                        </Badge>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="shrink-0"
                      disabled={modelsBusy || modelsPreviewBusy}
                      onClick={() => setDisconnectProviderTarget(providerEntry.id)}
                    >
                      {t("settings.disconnectProvider")}
                    </Button>
                  </div>
                  {groupModels.length === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                      <p className="text-xs leading-5 text-muted-foreground">
                        {providerEntry.id === "modal"
                          ? t("settings.modalProviderCatalogEmpty")
                          : t("settings.providerCatalogEmpty")}
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={modelsBusy || modelsPreviewBusy}
                        onClick={() => startConnect(providerEntry.id)}
                      >
                        {t("settings.reconnectProvider")}
                      </Button>
                    </div>
                  ) : groupModels.some((model) =>
                      catalogDetailByModelName.has(modelCatalogScopeEntryKey(model)),
                    ) ? (
                    <Tooltip<SettingsModelProfile>
                      getItemId={(model) => modelRefKey(settingsModelRef(model))}
                      delayDuration={300}
                      disableHoverableContent
                    >
                      <RovingFocusGroup asChild orientation="vertical">
                        <Tooltip.Zone className={DESKTOP_SETTINGS_INSET_DIVIDERS}>
                          {groupModels.map((model) => {
                            const modelRef = settingsModelRef(model);
                            const supportedDefaultRoles = getSupportedModelDefaultRoles(
                              model,
                              activeModel,
                              imageGenerationModel,
                              videoGenerationModel,
                              secondaryLanguageModel,
                            );
                            const defaultActionLabel =
                              modelDefaultActionLabel(supportedDefaultRoles);
                            const rowDisabled = modelsBusy || modelsPreviewBusy;
                            const hasDetail = catalogDetailByModelName.has(
                              modelCatalogScopeEntryKey(model),
                            );
                            const displayTitle = modelDisplayTitleFromMap(
                              model,
                              displayTitleByModelName,
                            );

                            if (!hasDetail) {
                              return (
                                <ModelSettingsRowButton
                                  key={modelRefKey(modelRef)}
                                  model={model}
                                  displayTitle={displayTitle}
                                  defaultActionLabel={defaultActionLabel}
                                  disabled={rowDisabled}
                                  onDefaultAction={() => handleModelDefaultAction(model)}
                                />
                              );
                            }

                            return (
                              <ModelSettingsRowWithHover
                                key={model.name}
                                model={model}
                                displayTitle={displayTitle}
                                defaultActionLabel={defaultActionLabel}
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
                          if (!catalogEntry) {
                            return null;
                          }
                          return (
                            <ModelCatalogDetailPanel
                              model={row}
                              catalogEntry={catalogEntry}
                              providerLabel={groupLabel}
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
                        {groupModels.map((model) => {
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
                              disabled={modelsBusy || modelsPreviewBusy}
                              onDefaultAction={() => handleModelDefaultAction(model)}
                            />
                          );
                        })}
                      </div>
                    </RovingFocusGroup>
                  )}
                </div>
              );
            })}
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
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        title={t("settings.deleteModelConfirmTitle", { name: deleteTarget ?? "" })}
        description={t("settings.deleteModelConfirmDescription")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={modelsBusy}
        onConfirm={async () => {
          const name = deleteTarget;
          if (!name) {
            return;
          }
          try {
            await onRemoveModel(name);
            setDeleteTarget(null);
          } catch {
            /* runtimeError */
          }
        }}
      />

      <AlertDialog
        open={disconnectProviderTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDisconnectProviderTarget(null);
          }
        }}
        title={t("settings.disconnectProviderConfirmTitle", {
          provider: disconnectProviderTarget
            ? (() => {
                const target = configProviders.find(
                  (entry) => entry.id === disconnectProviderTarget,
                );
                return target ? groupDisplayLabel(target) : disconnectProviderTarget;
              })()
            : "",
        })}
        description={t("settings.disconnectProviderConfirmDescription")}
        confirmLabel={t("settings.disconnectProvider")}
        cancelLabel={t("common.cancel")}
        busy={modelsBusy}
        onConfirm={async () => {
          const providerId = disconnectProviderTarget;
          if (!providerId) {
            return;
          }
          try {
            await onDisconnectProvider(providerId);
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
            {/* Bleed into the dialog's p-4 so the rows keep their px-3 hover cushion while their icons align with the title. */}
            <ProviderFeaturedSection
              label={t("marketplace.featured")}
              rows={showFeaturedProviders ? featuredProviders : []}
              className="-mx-3 h-[min(28rem,calc(100dvh-6rem))]"
              listClassName={showFeaturedProviders ? "pt-1" : undefined}
              listRef={providerListRef}
              onListKeyDownCapture={handleProviderListKeyDownCapture}
              type="hover"
              hideScrollbar
              onSelect={startConnect}
            >
              {filteredProviders.length === 0 ? (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                  {t("app.noMatches")}
                </p>
              ) : (
                visibleProviders.map((row) => (
                  <ProviderPickerRowButton key={row.id} row={row} onSelect={startConnect} />
                ))
              )}
            </ProviderFeaturedSection>
          </div>
        </DialogContent>
      </Dialog>

      {connectTarget !== null ? (
        <ProviderConnectDialog
          key={`${connectTarget.provider}-${connectTarget.session}`}
          provider={connectTarget.provider}
          providerPresets={snapshot?.config.providerPickerPresets ?? []}
          reconnect={configProviders.some((entry) => entry.id === connectTarget.provider)}
          open={connectDialogOpen}
          onOpenChange={setConnectDialogOpen}
          busy={modelsBusy}
          previewBusy={modelsPreviewBusy}
          onAddModel={onAddModel}
          onAddProviderModels={onAddProviderModels}
          onPreviewModels={onPreviewModels}
        />
      ) : null}

      <ChatGptAuthDialog
        open={chatGptAuth.open}
        state={chatGptAuth.state}
        onClose={chatGptAuth.close}
        onRetry={chatGptAuth.retry}
        onOpenExternalUrl={onOpenExternalUrl}
      />
    </div>
  );
}
