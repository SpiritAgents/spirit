import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApprovalLevelMenu } from "@/components/approval-level-menu";
import {
  AutomationTriggerMenu,
  defaultDesktopTimeTrigger,
  type AutomationTriggerRuntime,
} from "@/components/automation-trigger-menu";
import {
  ModelPickerMenu,
  configuredModelEffort,
  emptyModelRef,
  isEmptyModelRef,
  modelRefsEqual,
  type ModelEffortSelection,
  type ModelPickerModelProfile,
  type ProviderEntryMeta,
  type ProviderPickerCatalogRow,
} from "@spiritagent/ui/model-picker";
import { WorkspaceSelectorMenu } from "@/components/workspace-selector-menu";
import { Button } from "@spiritagent/ui/button";
import {
  isValidDesktopAutomationTrigger,
  type DesktopAutomationTrigger,
} from "@/lib/automation-trigger";
import { FONT_WEIGHT_MEDIUM } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";
import type {
  ApprovalLevel,
  DesktopAutomationDefinition,
  DesktopSnapshot,
  DesktopUpdateAutomationRequest,
  DesktopWorkspaceBinding,
  ModelRef,
} from "@spiritagent/api/types";
import { resolveWorkspaceBindingForStoredRoot } from "@spiritagent/ui/chrome/workspace-display-label";

type AutomationSettingsPanelProps = {
  automationId: string;
  definition: DesktopAutomationDefinition | undefined;
  snapshot: DesktopSnapshot | null;
  pickerModels?: readonly ModelPickerModelProfile[];
  pickerModelsLoaded?: boolean;
  pickerProviders?: readonly ProviderEntryMeta[];
  pickerProviderCatalog?: readonly ProviderPickerCatalogRow[];
  disabled?: boolean;

  onSave(patch: DesktopUpdateAutomationRequest): void | Promise<void>;
  onAddWorkspace?(): void | Promise<void>;
  triggerRuntime: AutomationTriggerRuntime;
};

function triggersEqual(left: DesktopAutomationTrigger, right: DesktopAutomationTrigger): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const automationSettingsCardClassName = cn(
  "rounded-lg border border-border/40 bg-background/60 p-4",
);

const EMPTY_PICKER_MODELS: readonly ModelPickerModelProfile[] = [];
const EMPTY_PICKER_PROVIDERS: readonly ProviderEntryMeta[] = [];

export function AutomationSettingsPanel({
  automationId,
  definition,
  snapshot,
  pickerModels = EMPTY_PICKER_MODELS,
  pickerModelsLoaded = true,
  pickerProviders = EMPTY_PICKER_PROVIDERS,
  pickerProviderCatalog,
  disabled,

  onSave,
  onAddWorkspace,
  triggerRuntime,
}: AutomationSettingsPanelProps) {
  const { t } = useTranslation();
  const initializedSyncKeyRef = useRef<string | null>(null);
  const currentAutomationIdRef = useRef(automationId);
  const mountedRef = useRef(true);
  const [title, setTitle] = useState("");
  const [overview, setOverview] = useState("");
  const [trigger, setTrigger] = useState<DesktopAutomationTrigger>(defaultDesktopTimeTrigger());
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [workspaceBinding, setWorkspaceBinding] = useState<DesktopWorkspaceBinding>("project");
  const [modelRef, setModelRef] = useState<ModelRef>(emptyModelRef());
  const [effort, setEffort] = useState<ModelEffortSelection | undefined>();
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>("default");
  const [saving, setSaving] = useState(false);
  const [saveErrorState, setSaveErrorState] = useState<{
    automationId: string;
    message: string;
  } | null>(null);
  const [syncRevision, setSyncRevision] = useState(0);
  const saveError = saveErrorState?.automationId === automationId ? saveErrorState.message : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    currentAutomationIdRef.current = automationId;
  }, [automationId]);

  const selectedModel = pickerModels.find((model) => modelRefsEqual(model.ref, modelRef));

  useEffect(() => {
    const syncKey = `${automationId}:${syncRevision}`;
    if (!definition || !snapshot?.userHomeDirectory || initializedSyncKeyRef.current === syncKey) {
      return;
    }

    initializedSyncKeyRef.current = syncKey;
    setTitle(definition.title);
    setOverview(definition.overview);
    setTrigger(definition.trigger);
    const homeDirectory = snapshot?.userHomeDirectory ?? "";
    setWorkspaceBinding(
      resolveWorkspaceBindingForStoredRoot(definition.workspaceRoot, homeDirectory),
    );
    setWorkspaceRoot(definition.workspaceRoot);
    setModelRef(definition.modelRef ?? emptyModelRef());
    setEffort(definition.effort);
    setApprovalLevel(definition.approvalLevel);
  }, [automationId, definition, snapshot?.userHomeDirectory, syncRevision]);

  const resolvedWorkspaceRoot =
    workspaceBinding === "none" ? (snapshot?.userHomeDirectory ?? workspaceRoot) : workspaceRoot;

  const patch = useMemo((): DesktopUpdateAutomationRequest | null => {
    if (!definition) {
      return null;
    }

    const next: DesktopUpdateAutomationRequest = {};
    const trimmedTitle = title.trim();
    const trimmedOverview = overview.trim();

    if (trimmedTitle !== definition.title) {
      next.title = trimmedTitle;
    }
    if (trimmedOverview !== definition.overview) {
      next.overview = trimmedOverview;
    }
    if (!triggersEqual(trigger, definition.trigger)) {
      next.trigger = trigger;
    }
    if (resolvedWorkspaceRoot !== definition.workspaceRoot) {
      next.workspaceRoot = resolvedWorkspaceRoot;
    }
    const modelChanged = !modelRefsEqual(modelRef, definition.modelRef);
    if (modelChanged) {
      next.modelRef = modelRef;
    }
    const savedEffort = definition.effort;
    if ((modelChanged || effort !== savedEffort) && selectedModel && effort !== undefined) {
      next.effort = effort;
    }
    if (approvalLevel !== definition.approvalLevel) {
      next.approvalLevel = approvalLevel;
    }

    return Object.keys(next).length > 0 ? next : null;
  }, [
    approvalLevel,
    definition,
    effort,
    modelRef,
    overview,
    resolvedWorkspaceRoot,
    selectedModel,
    trigger,
    title,
  ]);

  const canSave =
    title.trim().length > 0 &&
    overview.trim().length > 0 &&
    (workspaceBinding === "none" || workspaceRoot.trim().length > 0) &&
    resolvedWorkspaceRoot.trim().length > 0 &&
    !isEmptyModelRef(modelRef) &&
    isValidDesktopAutomationTrigger(trigger) &&
    patch !== null;

  const controlsDisabled = Boolean(disabled) || saving;

  const handleSave = async () => {
    if (!patch || saving) {
      return;
    }
    const savingAutomationId = automationId;
    setSaving(true);
    setSaveErrorState(null);
    try {
      await onSave(patch);
      if (!mountedRef.current || currentAutomationIdRef.current !== savingAutomationId) {
        return;
      }
      setSyncRevision((prev) => prev + 1);
    } catch (error) {
      if (!mountedRef.current || currentAutomationIdRef.current !== savingAutomationId) {
        return;
      }
      setSaveErrorState({
        automationId: savingAutomationId,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  if (!definition) {
    return (
      <div className={automationSettingsCardClassName}>
        <p className="py-8 text-sm text-muted-foreground">{t("common.loading")}</p>
      </div>
    );
  }

  return (
    <div className={automationSettingsCardClassName}>
      <div className="flex flex-col gap-4">
        <input
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            if (saveError) {
              setSaveErrorState(null);
            }
          }}
          placeholder={t("automations.dialogTitlePlaceholder")}
          disabled={controlsDisabled}
          className={cn(
            "w-full border-0 bg-transparent text-lg text-foreground outline-none placeholder:text-foreground-subtle",
            FONT_WEIGHT_MEDIUM,
          )}
        />
        <textarea
          value={overview}
          onChange={(event) => {
            setOverview(event.target.value);
            if (saveError) {
              setSaveErrorState(null);
            }
          }}
          placeholder={t("automations.dialogOverviewPlaceholder")}
          disabled={controlsDisabled}
          rows={8}
          className={cn(
            "min-h-[12rem] w-full resize-none border-0 bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-foreground-subtle",
          )}
        />
        {saveError ? (
          <p role="alert" className="text-xs text-destructive">
            {saveError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="-ml-2 flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <AutomationTriggerMenu
              trigger={trigger}
              disabled={controlsDisabled}

              onTriggerChange={setTrigger}
              runtime={triggerRuntime}
            />
            {snapshot ? (
              <>
                <WorkspaceSelectorMenu
                  currentWorkspaceRoot={resolvedWorkspaceRoot}
                  workspaceBinding={workspaceBinding}
                  availableWorkspaces={snapshot.availableWorkspaces}
                  disabled={controlsDisabled}
                  onSelectWorkspace={(path) => {
                    setWorkspaceBinding("project");
                    setWorkspaceRoot(path);
                  }}
                  onSelectNoWorkspace={() => {
                    if (!snapshot.userHomeDirectory) {
                      return;
                    }
                    setWorkspaceBinding("none");
                    setWorkspaceRoot(snapshot.userHomeDirectory);
                  }}
                  onAddWorkspace={onAddWorkspace}
                />
                <ModelPickerMenu
                  models={pickerModels}
                  modelsLoaded={pickerModelsLoaded}
                  providers={pickerProviders}
                  providerCatalog={pickerProviderCatalog}
                  activeModelRef={modelRef}
                  activeEffort={effort}
                  disabled={controlsDisabled}
                  onModelSelect={(ref) => {
                    if (modelRefsEqual(ref, modelRef)) {
                      return;
                    }
                    setModelRef(ref);
                    if (modelRefsEqual(ref, definition.modelRef)) {
                      setEffort(definition.effort);
                      return;
                    }
                    const profile = pickerModels.find((model) => modelRefsEqual(model.ref, ref));
                    setEffort(profile ? configuredModelEffort(profile) : undefined);
                  }}
                  onModelEffortSelect={(ref, nextEffort) => {
                    setModelRef(ref);
                    setEffort(nextEffort);
                  }}
                />
                <ApprovalLevelMenu
                  approvalLevel={approvalLevel}
                  disabled={controlsDisabled}
                  onApprovalLevelChange={setApprovalLevel}
                />
              </>
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={controlsDisabled || !canSave}
            onClick={() => {
              void handleSave();
            }}
          >
            {t("common.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}
