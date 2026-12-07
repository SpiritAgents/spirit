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
  type ModelCatalogHint,
  type ModelEffortSelection,
  type ModelPickerModelProfile,
  type ProviderEntryMeta,
  type ProviderPickerCatalogRow,
} from "@spiritagent/ui/model-picker";
import { WorkspaceSelectorMenu } from "@/components/workspace-selector-menu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  isValidDesktopAutomationTrigger,
  type DesktopAutomationTrigger,
} from "@/lib/automation-trigger";
import {
  buildNeutralPickerModels,
  toNeutralCatalogHints,
  toProviderEntryMetas,
} from "@/lib/provider-model-profiles";
import type {
  ApprovalLevel,
  DesktopCreateAutomationRequest,
  DesktopSnapshot,
  DesktopWorkspaceBinding,
  ModelRef,
} from "@/types";
import { FONT_WEIGHT_MEDIUM } from "@/lib/desktop-typography";
import { cn } from "@/lib/utils";

type CreateAutomationDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  snapshot: DesktopSnapshot | null;
  pickerModels?: readonly ModelPickerModelProfile[];
  pickerProviders?: readonly ProviderEntryMeta[];
  pickerProviderCatalog?: readonly ProviderPickerCatalogRow[];
  pickerCatalogHints?: readonly ModelCatalogHint[];
  disabled?: boolean;

  onSubmit(request: DesktopCreateAutomationRequest): void | Promise<void>;
  onAddWorkspace?(): void | Promise<void>;
  triggerRuntime: AutomationTriggerRuntime;
};

export function CreateAutomationDialog({
  open,
  onOpenChange,
  snapshot,
  pickerModels: pickerModelsProp,
  pickerProviders: pickerProvidersProp,
  pickerProviderCatalog,
  pickerCatalogHints: pickerCatalogHintsProp,
  disabled,

  onSubmit,
  onAddWorkspace,
  triggerRuntime,
}: CreateAutomationDialogProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [overview, setOverview] = useState("");
  const [trigger, setTrigger] = useState<DesktopAutomationTrigger>(defaultDesktopTimeTrigger());
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [workspaceBinding, setWorkspaceBinding] = useState<DesktopWorkspaceBinding>("project");
  const [modelRef, setModelRef] = useState<ModelRef>(emptyModelRef());
  const [effort, setEffort] = useState<ModelEffortSelection | undefined>();
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>("default");

  const snapshotModels = snapshot?.config.models;
  const snapshotProviders = snapshot?.config.providers;
  const snapshotModelCatalogHints = snapshot?.config.modelCatalogHints;

  const fallbackPickerModels = useMemo(
    () => (pickerModelsProp ? [] : buildNeutralPickerModels(undefined, snapshotModels)),
    [pickerModelsProp, snapshotModels],
  );
  const fallbackPickerProviders = useMemo(
    () =>
      pickerProvidersProp ? [] : toProviderEntryMetas(undefined, snapshotProviders, undefined),
    [pickerProvidersProp, snapshotProviders],
  );
  const fallbackPickerCatalogHints = useMemo(
    () => (pickerCatalogHintsProp ? [] : toNeutralCatalogHints(snapshotModelCatalogHints)),
    [pickerCatalogHintsProp, snapshotModelCatalogHints],
  );
  const pickerModels = pickerModelsProp ?? fallbackPickerModels;
  const pickerProviders = pickerProvidersProp ?? fallbackPickerProviders;
  const pickerCatalogHints = pickerCatalogHintsProp ?? fallbackPickerCatalogHints;

  const initializedForOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      initializedForOpenRef.current = false;
      return;
    }
    if (!snapshot || initializedForOpenRef.current) {
      return;
    }

    initializedForOpenRef.current = true;
    setTitle("");
    setOverview("");
    setTrigger(defaultDesktopTimeTrigger());
    setWorkspaceBinding(snapshot.workspaceBinding);
    setWorkspaceRoot(
      snapshot.workspaceBinding === "none" ? snapshot.userHomeDirectory : snapshot.workspaceRoot,
    );
    setModelRef(snapshot.config.activeModel);
    const activeModel = pickerModels.find((model) =>
      modelRefsEqual(model.ref, snapshot.config.activeModel),
    );
    setEffort(activeModel ? configuredModelEffort(activeModel) : undefined);
    setApprovalLevel(snapshot.conversation.approvalLevel);
  }, [open, pickerModels, snapshot]);

  const resolvedWorkspaceRoot =
    workspaceBinding === "none" ? (snapshot?.userHomeDirectory ?? "") : workspaceRoot;

  const canSubmit =
    title.trim().length > 0 &&
    overview.trim().length > 0 &&
    (workspaceBinding === "none" || workspaceRoot.trim().length > 0) &&
    resolvedWorkspaceRoot.trim().length > 0 &&
    !isEmptyModelRef(modelRef) &&
    isValidDesktopAutomationTrigger(trigger);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[min(90vh,40rem)] max-w-2xl flex-col gap-0 p-0 sm:max-w-2xl"
        showCloseButton
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("automations.dialogTitle")}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pt-6 pb-4">
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("automations.dialogTitlePlaceholder")}
            disabled={disabled}
            className={cn(
              "w-full border-0 bg-transparent text-lg text-foreground outline-none placeholder:text-foreground-subtle",
              FONT_WEIGHT_MEDIUM,
            )}
          />
          <textarea
            value={overview}
            onChange={(event) => setOverview(event.target.value)}
            placeholder={t("automations.dialogOverviewPlaceholder")}
            disabled={disabled}
            rows={8}
            className={cn(
              "min-h-[12rem] w-full resize-none border-0 bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-foreground-subtle",
            )}
          />
        </div>
        <DialogFooter layout="split" inset>
          <div className="-ml-2 flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <AutomationTriggerMenu
              trigger={trigger}
              disabled={disabled}

              onTriggerChange={setTrigger}
              runtime={triggerRuntime}
            />
            {snapshot ? (
              <>
                <WorkspaceSelectorMenu
                  currentWorkspaceRoot={resolvedWorkspaceRoot}
                  workspaceBinding={workspaceBinding}
                  availableWorkspaces={snapshot.availableWorkspaces}
                  disabled={disabled}
                  onSelectWorkspace={(path) => {
                    setWorkspaceBinding("project");
                    setWorkspaceRoot(path);
                  }}
                  onSelectNoWorkspace={() => {
                    setWorkspaceBinding("none");
                    setWorkspaceRoot(snapshot.userHomeDirectory);
                  }}
                  onAddWorkspace={onAddWorkspace}
                />
                <ModelPickerMenu
                  models={pickerModels}
                  catalogHints={pickerCatalogHints}
                  providers={pickerProviders}
                  providerCatalog={pickerProviderCatalog}
                  activeModelRef={modelRef}
                  activeEffort={effort}
                  disabled={disabled}
                  onModelSelect={(ref) => {
                    setModelRef(ref);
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
                  disabled={disabled}
                  onApprovalLevelChange={setApprovalLevel}
                />
              </>
            ) : null}
          </div>
          <DialogFooterActions>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={disabled}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={disabled || !canSubmit}
              onClick={() => {
                const selectedModel = pickerModels.find((model) =>
                  modelRefsEqual(model.ref, modelRef),
                );
                if (!selectedModel) {
                  return;
                }
                void onSubmit({
                  title: title.trim(),
                  overview: overview.trim(),
                  trigger,
                  workspaceRoot: resolvedWorkspaceRoot,
                  modelRef,
                  ...(effort !== undefined
                    ? {
                        effort: effort as DesktopCreateAutomationRequest["effort"],
                        reasoningEffort: effort,
                      }
                    : {}),
                  approvalLevel,
                });
                onOpenChange(false);
              }}
            >
              {t("common.create")}
            </Button>
          </DialogFooterActions>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
