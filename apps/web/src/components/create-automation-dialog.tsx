import { useEffect, useId, useRef, useState } from "react";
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
  Dialog,
  DialogContent,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@spiritagent/ui/dialog";
import { Label } from "@spiritagent/ui/label";
import {
  isValidDesktopAutomationTrigger,
  type DesktopAutomationTrigger,
} from "@/lib/automation-trigger";
import type {
  ApprovalLevel,
  DesktopCreateAutomationRequest,
  DesktopSnapshot,
  DesktopWorkspaceBinding,
  ModelRef,
} from "@spiritagent/api/types";
import { FONT_WEIGHT_MEDIUM } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

type CreateAutomationDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  snapshot: DesktopSnapshot | null;
  pickerModels?: readonly ModelPickerModelProfile[];
  pickerModelsLoaded?: boolean;
  pickerProviders?: readonly ProviderEntryMeta[];
  pickerProviderCatalog?: readonly ProviderPickerCatalogRow[];
  disabled?: boolean;

  onSubmit(request: DesktopCreateAutomationRequest): void | Promise<void>;
  onAddWorkspace?(): void | Promise<void>;
  triggerRuntime: AutomationTriggerRuntime;
};

const EMPTY_PICKER_MODELS: readonly ModelPickerModelProfile[] = [];
const EMPTY_PICKER_PROVIDERS: readonly ProviderEntryMeta[] = [];

export function CreateAutomationDialog({
  open,
  onOpenChange,
  snapshot,
  pickerModels = EMPTY_PICKER_MODELS,
  pickerModelsLoaded = true,
  pickerProviders = EMPTY_PICKER_PROVIDERS,
  pickerProviderCatalog,
  disabled,

  onSubmit,
  onAddWorkspace,
  triggerRuntime,
}: CreateAutomationDialogProps) {
  const { t } = useTranslation();
  const titleInputId = useId();
  const overviewInputId = useId();
  const [title, setTitle] = useState("");
  const [overview, setOverview] = useState("");
  const [trigger, setTrigger] = useState<DesktopAutomationTrigger>(defaultDesktopTimeTrigger());
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [workspaceBinding, setWorkspaceBinding] = useState<DesktopWorkspaceBinding>("project");
  const [modelRef, setModelRef] = useState<ModelRef>(emptyModelRef());
  const [effort, setEffort] = useState<ModelEffortSelection | undefined>();
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>("default");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);

  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) {
      setSubmitError(null);
    }
  }

  const initializedForOpenRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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

  const selectedModel = pickerModels.find((model) => modelRefsEqual(model.ref, modelRef));
  const modelUnavailable =
    pickerModelsLoaded && !isEmptyModelRef(modelRef) && selectedModel === undefined;

  const canSubmit =
    title.trim().length > 0 &&
    overview.trim().length > 0 &&
    (workspaceBinding === "none" || workspaceRoot.trim().length > 0) &&
    resolvedWorkspaceRoot.trim().length > 0 &&
    !isEmptyModelRef(modelRef) &&
    selectedModel !== undefined &&
    isValidDesktopAutomationTrigger(trigger);

  const controlsDisabled = Boolean(disabled) || submitting;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitting) {
      return;
    }
    if (!nextOpen) {
      setSubmitError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async () => {
    if (!selectedModel || !canSubmit || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit({
        title: title.trim(),
        overview: overview.trim(),
        trigger,
        workspaceRoot: resolvedWorkspaceRoot,
        modelRef,
        ...(effort !== undefined ? { effort } : {}),
        approvalLevel,
      });
      if (mountedRef.current) {
        onOpenChange(false);
      }
    } catch (error) {
      if (mountedRef.current) {
        setSubmitError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[min(90vh,40rem)] max-w-2xl flex-col gap-0 p-0 sm:max-w-2xl"
        showCloseButton
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("automations.dialogTitle")}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pt-6 pb-4">
          <div>
            <Label htmlFor={titleInputId} className="sr-only">
              {t("automations.dialogTitlePlaceholder")}
            </Label>
            <input
              id={titleInputId}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (submitError) {
                  setSubmitError(null);
                }
              }}
              placeholder={t("automations.dialogTitlePlaceholder")}
              disabled={controlsDisabled}
              className={cn(
                "w-full border-0 bg-transparent text-lg text-foreground outline-none placeholder:text-foreground-subtle",
                FONT_WEIGHT_MEDIUM,
              )}
            />
          </div>
          <div>
            <Label htmlFor={overviewInputId} className="sr-only">
              {t("automations.dialogOverviewPlaceholder")}
            </Label>
            <textarea
              id={overviewInputId}
              value={overview}
              onChange={(event) => {
                setOverview(event.target.value);
                if (submitError) {
                  setSubmitError(null);
                }
              }}
              placeholder={t("automations.dialogOverviewPlaceholder")}
              disabled={controlsDisabled}
              rows={8}
              className={cn(
                "min-h-[12rem] w-full resize-none border-0 bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-foreground-subtle",
              )}
            />
          </div>
          {modelUnavailable ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t("settings.modelUnavailableHint")}
            </p>
          ) : null}
          {submitError ? (
            <p role="alert" className="text-xs text-destructive">
              {submitError}
            </p>
          ) : null}
        </div>
        <DialogFooter layout="split" inset>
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
                  disabled={controlsDisabled}
                  onApprovalLevelChange={setApprovalLevel}
                />
              </>
            ) : null}
          </div>
          <DialogFooterActions>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={controlsDisabled}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={controlsDisabled || !canSubmit}
              onClick={() => {
                void handleSubmit();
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
