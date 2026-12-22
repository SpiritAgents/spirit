import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ModelCapabilitiesCombobox } from "@/components/settings/models/model-capabilities-combobox";
import {
  defaultCustomModelCapabilities,
  normalizeModelCapabilitySelection,
  type ManualModelCapability,
} from "@/components/settings/models/model-defaults";
import { Button } from "@spiritagent/ui/button";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";
import { Label } from "@spiritagent/ui/label";
import type {
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
} from "@spiritagent/api/types";

import { parseOptionalPositiveInt } from "./form-utils";
import type { ConnectDialogError } from "./types";

type ManualModelSectionProps = {
  connectedInstanceId: string | null;
  isBusy: boolean;
  errorMessage: string;
  setErrorState: (error: ConnectDialogError | null) => void;
  setRawError: (message: string) => void;
  setSubmitting: (submitting: boolean) => void;
  onProviderManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  onConnected?: (instanceId: string) => void;
  onClose: () => void;
};

export function ManualModelSection({
  connectedInstanceId,
  isBusy,
  errorMessage,
  setErrorState,
  setRawError,
  setSubmitting,
  onProviderManualModelsAdd,
  onConnected,
  onClose,
}: ManualModelSectionProps) {
  const { t } = useTranslation();
  const [manualModelName, setManualModelName] = useState("");
  const [manualCapabilities, setManualCapabilities] = useState<ManualModelCapability[]>(
    defaultCustomModelCapabilities,
  );
  const [manualContextLength, setManualContextLength] = useState("");

  const handleSaveManualModel = async () => {
    if (!connectedInstanceId) {
      return;
    }
    const name = manualModelName.trim();
    if (!name) {
      setErrorState({ kind: "i18n", key: "settings.modelNameRequired" });
      return;
    }
    const contextLength = parseOptionalPositiveInt(manualContextLength);
    if (Number.isNaN(contextLength)) {
      setErrorState({ kind: "i18n", key: "settings.contextLengthInvalid" });
      return;
    }

    const capabilities = normalizeModelCapabilitySelection(manualCapabilities);

    setSubmitting(true);
    setErrorState(null);
    try {
      await onProviderManualModelsAdd({
        instanceId: connectedInstanceId,
        models: [
          {
            name,
            profile: {
              capabilities: capabilities.length > 0 ? capabilities : ["languageModel"],
              ...(contextLength !== undefined ? { contextLength } : {}),
            },
          },
        ],
        setActiveModel: true,
      });
      onConnected?.(connectedInstanceId);
      onClose();
    } catch (error) {
      setRawError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="grid gap-3 py-1">
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="connect-manual-model-name">{t("settings.modelName")}</Label>
            <DesktopFormInput
              id="connect-manual-model-name"
              value={manualModelName}
              disabled={isBusy}
              placeholder={t("settings.modelNameExample")}
              autoComplete="off"
              onChange={(event) => setManualModelName(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="connect-manual-capabilities">{t("settings.modelCapabilities")}</Label>
            <ModelCapabilitiesCombobox
              id="connect-manual-capabilities"
              value={manualCapabilities}
              disabled={isBusy}
              onChange={setManualCapabilities}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="connect-manual-context-length">{t("settings.contextLength")}</Label>
            <DesktopFormInput
              id="connect-manual-context-length"
              type="number"
              min={1}
              step={1}
              value={manualContextLength}
              disabled={isBusy}
              placeholder={t("settings.optional")}
              autoComplete="off"
              onChange={(event) => setManualContextLength(event.target.value)}
            />
          </div>
        </div>

        {errorMessage ? (
          <p role="alert" className="text-xs leading-5 text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <DialogFooterActions>
          <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isBusy}
            onClick={() => {
              void handleSaveManualModel();
            }}
          >
            {isBusy ? <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} /> : null}
            {t("common.save")}
          </Button>
        </DialogFooterActions>
      </DialogFooter>
    </>
  );
}
