import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@spiritagent/ui/dialog";
import {
  buildInitialConnectFormValues,
  hasRequiredPreConnectFields,
} from "@/lib/provider-model-profiles";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
} from "@spiritagent/api/types";

import { ConnectFormSection } from "./provider-connect-dialog/connect-form-section";
import { resolveConnectDialogError } from "./provider-connect-dialog/form-utils";
import {
  ManualModelSection,
  type ManualModelConfiguration,
} from "./provider-connect-dialog/manual-model-section";
import { ProviderAuthSection } from "./provider-connect-dialog/provider-auth-section";
import { SetupViewSection } from "./provider-connect-dialog/setup-view-section";
import type { ConnectDialogError, ConnectPhase } from "./provider-connect-dialog/types";
import { useProviderConnectForm } from "./provider-connect-dialog/use-provider-connect-form";
import { useProviderHeadlessAuth } from "./provider-connect-dialog/use-provider-headless-auth";
import { useProviderSetupView } from "./provider-connect-dialog/use-provider-setup-view";

export type ProviderConnectDialogProps = {
  contribution: ProviderContributionSummaryDto;
  /** Optional existing instance ID when reconnecting an existing instance. */
  existingInstanceId?: string;
  existingConfig?: Record<string, unknown>;
  existingLabel?: string;
  /** Optional initial phase (e.g. `"models"` to add models directly on an existing instance). */
  initialPhase?: "models";
  configuration?: ManualModelConfiguration;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy?: boolean;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onProviderModelsRefresh: (
    request: ProviderModelsRefreshRequest,
    options?: { reportError?: boolean },
  ) => Promise<ProviderModelsRefreshResponse>;
  onProviderManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onOpenExternalUrl?: (url: string) => Promise<void>;
  onConnected?: (instanceId: string) => void;
};

export function ProviderConnectDialog({
  contribution,
  existingInstanceId,
  existingConfig,
  existingLabel,
  configuration,
  initialPhase: initialPhaseProp = configuration ? "models" : undefined,
  open,
  onOpenChange,
  busy = false,
  onProviderConnect,
  onProviderModelsRefresh,
  onProviderManualModelsAdd,
  onProviderAuthBegin,
  onProviderAuthPoll,
  onProviderAuthCancel,
  onOpenExternalUrl,
  onConnected,
}: ProviderConnectDialogProps) {
  const { t } = useTranslation();

  const initialValues = useMemo(
    () => buildInitialConnectFormValues(contribution, existingConfig),
    [contribution, existingConfig],
  );
  const autoStartAuth = Boolean(
    initialPhaseProp !== "models" &&
    contribution.authorization &&
    !contribution.setupView &&
    !hasRequiredPreConnectFields(contribution, initialValues),
  );
  const initialPhase: ConnectPhase =
    initialPhaseProp === "models" && existingInstanceId && contribution.models.manual
      ? "models"
      : contribution.setupView
        ? "setup-view"
        : autoStartAuth
          ? "auth"
          : "form";

  const [phase, setPhase] = useState<ConnectPhase>(initialPhase);
  const [errorState, setErrorState] = useState<ConnectDialogError | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const errorMessage = useMemo(
    () => resolveConnectDialogError(errorState, contribution.connectForm.fields, t),
    [contribution.connectForm.fields, errorState, t],
  );

  const setRawError = useCallback((message: string) => {
    setErrorState(message ? { kind: "raw", message } : null);
  }, []);

  const openExternal = useCallback(
    (url: string) => {
      if (onOpenExternalUrl) {
        void onOpenExternalUrl(url).catch(() => undefined);
      } else if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [onOpenExternalUrl],
  );

  const [connection, setConnection] = useState<ProviderConnectResponse | null>(null);
  const [checkingModels, setCheckingModels] = useState(false);
  const connectedInSessionRef = useRef<string | null>(null);
  const dialogRunRef = useRef(0);

  const invalidateDialogRun = useCallback(() => {
    dialogRunRef.current += 1;
  }, []);

  const beginDialogRun = useCallback(() => {
    const runId = ++dialogRunRef.current;
    return () => dialogRunRef.current !== runId;
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    return () => {
      dialogRunRef.current += 1;
    };
  }, [open]);

  const hasCatalogModels = contribution.models.catalog;
  const hasManualModels = contribution.models.manual;

  const completeAfterConnect = useCallback(
    async (
      connected: ProviderConnectResponse,
      isCancelled: () => boolean,
      options?: { hadManualModels?: boolean },
    ) => {
      const instanceId = connected.instance.id;
      setConnection(connected);
      setErrorState(null);

      if (options?.hadManualModels) {
        onConnected?.(instanceId);
        onOpenChange(false);
        return;
      }

      if (!hasCatalogModels) {
        if (hasManualModels) {
          setPhase("models");
        } else {
          onConnected?.(instanceId);
          onOpenChange(false);
        }
        return;
      }

      if (!hasManualModels) {
        onConnected?.(instanceId);
        onOpenChange(false);
        return;
      }

      // Hybrid (catalog + manual): check whether catalog discovery yielded any models;
      // if empty or unavailable, switch to manual model entry so the user can add one.
      setCheckingModels(true);
      try {
        const refreshed = await onProviderModelsRefresh(
          { instanceId, force: false },
          { reportError: false },
        );
        if (isCancelled()) {
          return;
        }
        if (refreshed.models.length === 0) {
          setPhase("models");
          return;
        }
        onConnected?.(instanceId);
        onOpenChange(false);
      } catch {
        if (isCancelled()) {
          return;
        }
        setPhase("models");
      } finally {
        if (!isCancelled()) {
          setCheckingModels(false);
        }
      }
    },
    [hasCatalogModels, hasManualModels, onConnected, onOpenChange, onProviderModelsRefresh],
  );

  const {
    formValues,
    visibleFields,
    canSubmitForm,
    buildPayloadFromForm,
    handleFieldChange,
    submitConnectForm,
  } = useProviderConnectForm({
    extensionId: contribution.extensionId,
    providerId: contribution.providerId,
    fields: contribution.connectForm.fields,
    initialValues,
    hasAuthorization: Boolean(contribution.authorization),
    hasCatalogModels,
    existingInstanceId,
    existingLabel,
    connectedInSessionRef,
    beginDialogRun,
    setSubmitting,
    setErrorState,
    setRawError,
    completeAfterConnect,
    onProviderConnect,
  });

  const getInitialAuthConfig = useCallback(
    () => buildPayloadFromForm().config,
    [buildPayloadFromForm],
  );

  const { authStep, authRunning, startHeadlessAuth, cancelRunningAuth } = useProviderHeadlessAuth({
    extensionId: contribution.extensionId,
    providerId: contribution.providerId,
    hasCatalogModels,
    existingInstanceId,
    existingLabel,
    open,
    phase,
    autoStartAuth,
    setPhase,
    setErrorState,
    setCheckingModels,
    connectedInSessionRef,
    onInvalidateDialogRun: invalidateDialogRun,
    getInitialAuthConfig,
    openExternal,
    completeAfterConnect,
    onProviderAuthBegin,
    onProviderAuthPoll,
    onProviderAuthCancel,
    onProviderConnect,
  });

  const { retrySetupView } = useProviderSetupView({
    extensionId: contribution.extensionId,
    providerId: contribution.providerId,
    displayName: contribution.displayName,
    setupView: contribution.setupView,
    hasCatalogModels,
    hasManualModels,
    existingInstanceId,
    existingConfig,
    initialPhaseProp,
    open,
    phase,
    connectedInSessionRef,
    setSubmitting,
    setErrorState,
    setRawError,
    onOpenChange,
    onProviderConnect,
    completeAfterConnect,
  });

  const handleRetryAuth = () => {
    const { config } = buildPayloadFromForm();
    void startHeadlessAuth(config);
  };

  const isBusy = busy || submitting || checkingModels;
  const protocolField = visibleFields.find(
    (field) => field.key === contribution.connectForm.modelProtocolField,
  );
  const protocol = protocolField && formValues[protocolField.key];
  const dialogTitle =
    phase === "models"
      ? t(configuration ? "settings.providerConfigureModels" : "settings.providerAddModels")
      : t("settings.connectNamedProviderTitle", { provider: contribution.displayName });

  // While the extension's custom setupView dialog is open in ExtensionViewHost, avoid stacking an
  // empty modal underneath it. Once setupView returns and connect is running or fails, show
  // this dialog for progress and error recovery.
  if (
    phase === "setup-view" &&
    contribution.setupView &&
    !submitting &&
    !checkingModels &&
    !errorMessage
  ) {
    return null;
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          cancelRunningAuth();
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        className={phase === "models" ? "sm:max-w-[min(52rem,calc(100%-2rem))]" : "sm:max-w-lg"}
        showCloseButtonTitle={phase !== "models"}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="pe-6">{dialogTitle}</DialogTitle>
        </DialogHeader>

        {phase === "setup-view" ? (
          <SetupViewSection
            submitting={submitting}
            syncingModels={checkingModels}
            errorMessage={errorMessage}
            onCancel={() => onOpenChange(false)}
            onRetry={retrySetupView}
          />
        ) : null}

        {phase === "form" ? (
          <ConnectFormSection
            providerId={contribution.providerId}
            visibleFields={visibleFields}
            formValues={formValues}
            hasAuthorization={Boolean(contribution.authorization)}
            isBusy={isBusy}
            canSubmitForm={canSubmitForm}
            errorMessage={errorMessage}
            onFieldChange={handleFieldChange}
            onCancel={() => onOpenChange(false)}
            onSubmit={() => {
              void submitConnectForm(startHeadlessAuth);
            }}
          />
        ) : null}

        {phase === "auth" ? (
          <ProviderAuthSection
            authStep={authStep}
            authRunning={authRunning}
            syncingModels={checkingModels}
            errorMessage={errorMessage}
            onOpenExternal={openExternal}
            onCancel={() => {
              cancelRunningAuth();
              onOpenChange(false);
            }}
            onRetry={handleRetryAuth}
          />
        ) : null}

        {phase === "models" ? (
          <ManualModelSection
            provider={contribution}
            configuration={configuration}
            connectedInstanceId={connection?.instance.id ?? existingInstanceId ?? null}
            existingModels={connection?.instance.manualModels}
            suggestedModels={connection?.suggestedModels}
            protocolField={protocolField}
            defaultProtocol={typeof protocol === "string" ? protocol : undefined}
            isBusy={isBusy}
            errorMessage={errorMessage}
            setErrorState={setErrorState}
            setRawError={setRawError}
            setSubmitting={setSubmitting}
            onProviderManualModelsAdd={onProviderManualModelsAdd}
            onConnected={onConnected}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
