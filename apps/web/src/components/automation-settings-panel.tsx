import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApprovalLevelMenu } from "@/components/approval-level-menu";
import {
  AutomationTriggerMenu,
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

export function AutomationSettingsPanel(props: AutomationSettingsPanelProps) {
  const { t } = useTranslation();
  const [savedRevisions, setSavedRevisions] = useState<Record<string, number>>({});
  const { automationId, definition, snapshot } = props;
  const matchedDefinition = definition && definition.id === automationId ? definition : undefined;
  const userHomeDirectory = snapshot?.userHomeDirectory;

  if (!matchedDefinition || !snapshot || !userHomeDirectory) {
    return (
      <div className={automationSettingsCardClassName}>
        <p className="py-8 text-sm text-muted-foreground">{t("common.loading")}</p>
      </div>
    );
  }

  const syncRevision = savedRevisions[automationId] ?? 0;

  return (
    <AutomationSettingsForm
      key={`${automationId}:${syncRevision}`}
      {...props}
      definition={matchedDefinition}
      snapshot={snapshot}
      userHomeDirectory={userHomeDirectory}
      onSaved={() => {
        setSavedRevisions((prev) => ({
          ...prev,
          [automationId]: (prev[automationId] ?? 0) + 1,
        }));
      }}
    />
  );
}

type AutomationSettingsFormProps = Omit<AutomationSettingsPanelProps, "definition" | "snapshot"> & {
  definition: DesktopAutomationDefinition;
  snapshot: DesktopSnapshot;
  userHomeDirectory: string;
  onSaved(): void;
};

function AutomationSettingsForm({
  definition,
  snapshot,
  userHomeDirectory,
  pickerModels = EMPTY_PICKER_MODELS,
  pickerModelsLoaded = true,
  pickerProviders = EMPTY_PICKER_PROVIDERS,
  pickerProviderCatalog,
  disabled,

  onSave,
  onSaved,
  onAddWorkspace,
  triggerRuntime,
}: AutomationSettingsFormProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(definition.title);
  const [overview, setOverview] = useState(definition.overview);
  const [trigger, setTrigger] = useState<DesktopAutomationTrigger>(definition.trigger);
  const [workspaceRoot, setWorkspaceRoot] = useState(definition.workspaceRoot);
  const [workspaceBinding, setWorkspaceBinding] = useState<DesktopWorkspaceBinding>(() =>
    resolveWorkspaceBindingForStoredRoot(definition.workspaceRoot, userHomeDirectory),
  );
  const [modelRef, setModelRef] = useState<ModelRef>(() => definition.modelRef ?? emptyModelRef());
  const [effort, setEffort] = useState<ModelEffortSelection | undefined>(definition.effort);
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>(definition.approvalLevel);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const selectedModel = pickerModels.find((model) => modelRefsEqual(model.ref, modelRef));

  const resolvedWorkspaceRoot = workspaceBinding === "none" ? userHomeDirectory : workspaceRoot;

  const patch = useMemo((): DesktopUpdateAutomationRequest | null => {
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
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(patch);
      onSaved();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={automationSettingsCardClassName}>
      <div className="flex flex-col gap-4">
        <input
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            if (saveError) {
              setSaveError(null);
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
              setSaveError(null);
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
          <div className="-ms-2 flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <AutomationTriggerMenu
              trigger={trigger}
              disabled={controlsDisabled}
              onTriggerChange={setTrigger}
              runtime={triggerRuntime}
            />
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
                setWorkspaceBinding("none");
                setWorkspaceRoot(userHomeDirectory);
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
