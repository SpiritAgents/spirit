import { useCallback, useMemo, useState, type RefObject } from "react";

import { isConnectFormFieldVisible, type ConnectFormFieldDto } from "@/lib/provider-model-profiles";
import type { ProviderConnectRequest, ProviderConnectResponse } from "@spiritagent/api/types";

import { buildConnectFormPayload } from "./form-utils";
import type { ConnectDialogError } from "./types";

type UseProviderConnectFormParams = {
  extensionId: string;
  providerId: string;
  fields: readonly ConnectFormFieldDto[];
  initialValues: Record<string, string | boolean>;
  hasAuthorization: boolean;
  existingInstanceId?: string;
  existingLabel?: string;
  connectedInSessionRef: RefObject<string | null>;
  beginDialogRun: () => () => boolean;
  setSubmitting: (submitting: boolean) => void;
  setErrorState: (error: ConnectDialogError | null) => void;
  setRawError: (message: string) => void;
  syncModelsAfterConnect: (instanceId: string, isCancelled: () => boolean) => Promise<void>;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onConnected?: (instanceId: string) => void;
};

export function useProviderConnectForm({
  extensionId,
  providerId,
  fields,
  initialValues,
  hasAuthorization,
  existingInstanceId,
  existingLabel,
  connectedInSessionRef,
  beginDialogRun,
  setSubmitting,
  setErrorState,
  setRawError,
  syncModelsAfterConnect,
  onProviderConnect,
  onConnected,
}: UseProviderConnectFormParams) {
  const [formValues, setFormValues] = useState<Record<string, string | boolean>>(initialValues);

  const buildPayloadFromForm = useCallback(
    () => buildConnectFormPayload(fields, formValues),
    [fields, formValues],
  );

  const visibleFields = useMemo(
    () => fields.filter((field) => isConnectFormFieldVisible(field, formValues)),
    [fields, formValues],
  );

  const canSubmitForm = useMemo(
    () => buildPayloadFromForm().validationError === undefined,
    [buildPayloadFromForm],
  );

  const handleFieldChange = useCallback((key: string, nextValue: string | boolean) => {
    setFormValues((prev) => ({ ...prev, [key]: nextValue }));
  }, []);

  const submitConnectForm = useCallback(
    async (startHeadlessAuth: (baseConfig: Record<string, unknown>) => Promise<void>) => {
      setErrorState(null);
      const { config, credentials, validationError } = buildPayloadFromForm();
      if (validationError) {
        setErrorState(validationError);
        return;
      }

      if (hasAuthorization) {
        await startHeadlessAuth(config);
        return;
      }

      const isCancelled = beginDialogRun();
      setSubmitting(true);
      try {
        const targetInstanceId = existingInstanceId ?? connectedInSessionRef.current ?? undefined;
        const connected = await onProviderConnect({
          extensionId,
          providerId,
          ...(targetInstanceId ? { instanceId: targetInstanceId } : {}),
          ...(existingLabel?.trim() ? { label: existingLabel.trim() } : {}),
          ...(Object.keys(config).length > 0
            ? { config: config as ProviderConnectRequest["config"] }
            : {}),
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
          primeCatalog: false,
        });
        if (isCancelled()) {
          return;
        }
        connectedInSessionRef.current = connected.instance.id;
        onConnected?.(connected.instance.id);
        await syncModelsAfterConnect(connected.instance.id, isCancelled);
      } catch (error) {
        if (!isCancelled()) {
          setRawError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!isCancelled()) {
          setSubmitting(false);
        }
      }
    },
    [
      beginDialogRun,
      buildPayloadFromForm,
      connectedInSessionRef,
      existingInstanceId,
      existingLabel,
      extensionId,
      hasAuthorization,
      onConnected,
      onProviderConnect,
      providerId,
      setErrorState,
      setRawError,
      setSubmitting,
      syncModelsAfterConnect,
    ],
  );

  return {
    formValues,
    visibleFields,
    canSubmitForm,
    buildPayloadFromForm,
    handleFieldChange,
    submitConnectForm,
  };
}
