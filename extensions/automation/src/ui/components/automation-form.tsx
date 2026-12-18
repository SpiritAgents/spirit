import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ValidatedAutomationCreateInput,
  AutomationDefinition,
  ValidatedAutomationUpdateInput,
} from "@spiritagent/automations";
import { normalizeAutomationTrigger } from "@spiritagent/automations/triggers";
import type { SpiritDesktopSidebarPageContext } from "@spiritagent/extension-sdk";
import { Button } from "@spiritagent/ui/button";
import { ApprovalLevelMenu } from "@spiritagent/ui/chrome/approval-level-menu";
import { FONT_WEIGHT_MEDIUM } from "@spiritagent/ui/chrome/chrome-tokens";
import { resolveWorkspaceBindingForStoredRoot } from "@spiritagent/ui/chrome/workspace-display-label";
import { WorkspaceSelectorMenu } from "@spiritagent/ui/chrome/workspace-selector-menu";
import { cn } from "@spiritagent/ui/cn";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";
import { Label } from "@spiritagent/ui/label";
import {
  ModelPickerMenu,
  configuredModelEffort,
  isEmptyModelRef,
  modelRefsEqual,
  type ModelEffortSelection,
} from "@spiritagent/ui/model-picker";
import {
  AutomationTriggerMenu,
  DEFAULT_TIME_TRIGGER,
  type AutomationTriggerRuntime,
} from "./automation-trigger-menu.js";

export type AutomationEditor = {
  workspaces: NonNullable<SpiritDesktopSidebarPageContext["workspaces"]>;
  models: NonNullable<SpiritDesktopSidebarPageContext["models"]>;
  session: NonNullable<SpiritDesktopSidebarPageContext["session"]>;
  triggerRuntime: AutomationTriggerRuntime;
  onAddWorkspace?(): void;
};

type AutomationFormProps = { editor: AutomationEditor } & (
  | {
      definition?: undefined;
      onCreate(input: ValidatedAutomationCreateInput): Promise<void>;
      onCancel(): void;
    }
  | {
      definition: AutomationDefinition;
      onSave(patch: ValidatedAutomationUpdateInput): Promise<void>;
    }
);

// Derive untouched fields from the latest definition. A background poll or
// another window can update the task while the editor has a local draft.
function useDraftField<T>(
  saved: T | undefined,
  initial: T,
  equal: (left: T, right: T) => boolean = Object.is,
) {
  const [edit, setEdit] = useState<T | undefined>(() =>
    saved === undefined ? initial : undefined,
  );
  const update = (value: T) =>
    setEdit(saved !== undefined && equal(value, saved) ? undefined : value);
  return [edit ?? saved ?? initial, update] as const;
}

function sameTrigger(
  left: AutomationDefinition["trigger"],
  right: AutomationDefinition["trigger"],
) {
  if (left.kind === "time" || right.kind === "time") {
    return left.kind === right.kind && JSON.stringify(left) === JSON.stringify(right);
  }
  return left.kind === right.kind && JSON.stringify(left.config) === JSON.stringify(right.config);
}

function changedFields(
  definition: AutomationDefinition,
  draft: ValidatedAutomationCreateInput,
): ValidatedAutomationUpdateInput {
  const patch: ValidatedAutomationUpdateInput = {};
  if (draft.title !== definition.title) patch.title = draft.title;
  if (draft.overview !== definition.overview) patch.overview = draft.overview;
  if (!sameTrigger(draft.trigger, definition.trigger)) {
    patch.trigger = draft.trigger;
  }
  if (draft.workspaceRoot !== definition.workspaceRoot) patch.workspaceRoot = draft.workspaceRoot;
  if (!modelRefsEqual(draft.modelRef, definition.modelRef)) patch.modelRef = draft.modelRef;
  if ((patch.modelRef || draft.effort !== definition.effort) && draft.effort !== undefined) {
    patch.effort = draft.effort;
  }
  if (draft.approvalLevel !== definition.approvalLevel) patch.approvalLevel = draft.approvalLevel;
  return patch;
}

export function AutomationForm(props: AutomationFormProps) {
  const { t } = useTranslation();
  const { editor, definition } = props;
  const { models, workspaces, session, triggerRuntime, onAddWorkspace } = editor;
  const { pickerModels, pickerModelsLoaded, pickerProviders, pickerProviderCatalog } = models;
  const { userHomeDirectory, availableWorkspaces } = workspaces;
  const titleInputId = useId();
  const overviewInputId = useId();
  const [title, setTitle] = useDraftField(definition?.title, "");
  const [overview, setOverview] = useDraftField(definition?.overview, "");
  const [trigger, setTrigger] = useDraftField(
    definition?.trigger,
    DEFAULT_TIME_TRIGGER,
    sameTrigger,
  );
  const [{ workspaceRoot, workspaceBinding }, setWorkspace] = useDraftField(
    definition
      ? {
          workspaceRoot: definition.workspaceRoot,
          workspaceBinding: resolveWorkspaceBindingForStoredRoot(
            definition.workspaceRoot,
            userHomeDirectory,
          ),
        }
      : undefined,
    { workspaceRoot: workspaces.workspaceRoot, workspaceBinding: workspaces.workspaceBinding },
    (left, right) =>
      left.workspaceRoot === right.workspaceRoot &&
      left.workspaceBinding === right.workspaceBinding,
  );
  const [approvalLevel, setApprovalLevel] = useDraftField(
    definition?.approvalLevel,
    session.approvalLevel,
  );
  // null follows the configured effort, including models loaded after opening.
  // A stored undefined is a deliberate absence of an effort override.
  const [{ modelRef, effortOverride }, setModel] = useDraftField<{
    modelRef: AutomationDefinition["modelRef"];
    effortOverride: ModelEffortSelection | null | undefined;
  }>(
    definition ? { modelRef: definition.modelRef, effortOverride: definition.effort } : undefined,
    { modelRef: models.activeModel, effortOverride: null },
    (left, right) =>
      modelRefsEqual(left.modelRef, right.modelRef) && left.effortOverride === right.effortOverride,
  );
  const [validating, setValidating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedModel = pickerModels.find((model) => modelRefsEqual(model.ref, modelRef));
  const modelUnavailable =
    !definition && pickerModelsLoaded && !isEmptyModelRef(modelRef) && !selectedModel;
  const effort =
    effortOverride !== null
      ? effortOverride
      : selectedModel
        ? configuredModelEffort(selectedModel)
        : undefined;
  const draft: ValidatedAutomationCreateInput = {
    title: title.trim(),
    overview: overview.trim(),
    trigger,
    workspaceRoot: workspaceBinding === "none" ? userHomeDirectory : workspaceRoot,
    modelRef,
    ...(effort !== undefined ? { effort } : {}),
    approvalLevel,
  };
  const patch = definition ? changedFields(definition, draft) : undefined;
  const canSubmit =
    !submitting &&
    !validating &&
    draft.title.length > 0 &&
    draft.overview.length > 0 &&
    draft.workspaceRoot.trim().length > 0 &&
    !isEmptyModelRef(modelRef) &&
    normalizeAutomationTrigger(trigger) &&
    (patch ? Object.keys(patch).length > 0 : selectedModel !== undefined);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      if (props.definition) {
        if (patch) await props.onSave(patch);
      } else {
        await props.onCreate(draft);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSubmitting(false);
    }
  };

  const fields = (
    <>
      <div>
        <Label htmlFor={titleInputId} className="sr-only">
          {t("automations.dialogTitlePlaceholder")}
        </Label>
        <input
          id={titleInputId}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            setError(null);
          }}
          placeholder={t("automations.dialogTitlePlaceholder")}
          disabled={submitting}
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
            setError(null);
          }}
          placeholder={t("automations.dialogOverviewPlaceholder")}
          disabled={submitting}
          rows={8}
          className="min-h-[12rem] w-full resize-none border-0 bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-foreground-subtle"
        />
      </div>
      {modelUnavailable ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.modelUnavailableHint")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );

  const controls = (
    <div className="-ms-2 flex min-w-0 flex-1 flex-wrap items-center gap-1">
      <AutomationTriggerMenu
        trigger={trigger}
        disabled={submitting || validating}
        onTriggerChange={setTrigger}
        onValidatingChange={setValidating}
        runtime={triggerRuntime}
      />
      <WorkspaceSelectorMenu
        labels={{
          selectWorkspace: t("app.selectWorkspace"),
          searchWorkspace: t("app.searchWorkspace"),
          addWorkspace: t("app.addWorkspace"),
          noWorkspace: t("app.noWorkspace"),
          noMatches: t("app.noMatches"),
          currentWorkspace: t("threadSidebar.currentWorkspace"),
        }}
        currentWorkspaceRoot={draft.workspaceRoot}
        workspaceBinding={workspaceBinding}
        availableWorkspaces={availableWorkspaces}
        disabled={submitting}
        onSelectWorkspace={(path) => {
          setWorkspace({ workspaceBinding: "project", workspaceRoot: path });
        }}
        onSelectNoWorkspace={() =>
          setWorkspace({ workspaceBinding: "none", workspaceRoot: userHomeDirectory })
        }
        onAddWorkspace={onAddWorkspace}
      />
      <ModelPickerMenu
        models={pickerModels}
        modelsLoaded={pickerModelsLoaded}
        providers={pickerProviders}
        providerCatalog={pickerProviderCatalog}
        activeModelRef={modelRef}
        activeEffort={effort}
        disabled={submitting}
        onModelSelect={(ref) => {
          if (definition && modelRefsEqual(ref, modelRef)) return;
          setModel({
            modelRef: ref,
            effortOverride:
              definition && modelRefsEqual(ref, definition.modelRef) ? definition.effort : null,
          });
        }}
        onModelEffortSelect={(ref, nextEffort) => {
          setModel({ modelRef: ref, effortOverride: nextEffort });
        }}
      />
      <ApprovalLevelMenu
        labels={{
          selectApprovalLevel: t("composer.selectApprovalLevel"),
          defaultLevel: t("composer.approvalDefault"),
          bypassApproval: t("composer.approvalBypass"),
        }}
        approvalLevel={approvalLevel}
        disabled={submitting}
        onApprovalLevelChange={setApprovalLevel}
      />
    </div>
  );

  if (props.definition) {
    return (
      <div className="flex flex-col gap-4">
        {fields}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {controls}
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {t("common.save")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pt-6 pb-4">{fields}</div>
      <DialogFooter layout="split" inset>
        {controls}
        <DialogFooterActions>
          <Button type="button" variant="outline" onClick={props.onCancel} disabled={submitting}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {t("common.create")}
          </Button>
        </DialogFooterActions>
      </DialogFooter>
    </div>
  );
}
