import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AutomationDefinition,
  ValidatedAutomationUpdateInput,
} from "@spiritagent/automations";
import { AutomationForm, type AutomationEditor } from "./automation-form.js";

type AutomationSettingsPanelProps = {
  automationId: string;
  definition: AutomationDefinition | undefined;
  editor: AutomationEditor;
  onSave(patch: ValidatedAutomationUpdateInput): void | Promise<void>;
};

export function AutomationSettingsPanel({
  automationId,
  definition,
  editor,
  onSave,
}: AutomationSettingsPanelProps) {
  const { t } = useTranslation();
  const [revision, setRevision] = useState(0);

  return (
    <div className="rounded-lg border border-border/40 bg-background/60 p-4">
      {definition?.id === automationId ? (
        <AutomationForm
          key={`${automationId}:${revision}`}
          definition={definition}
          editor={editor}
          onSave={async (patch) => {
            await onSave(patch);
            setRevision((value) => value + 1);
          }}
        />
      ) : (
        <p className="py-8 text-sm text-muted-foreground">{t("common.loading")}</p>
      )}
    </div>
  );
}
