import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Search } from "@spiritagent/icons/search";
import { Check, Copy, ExternalLink, RotateCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ModelCapabilitiesCombobox } from "@/components/settings/models/model-capabilities-combobox";
import {
  defaultCustomModelCapabilities,
  normalizeModelCapabilitySelection,
  type ManualModelCapability,
} from "@/components/settings/models/model-defaults";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DesktopFormInput } from "@/components/ui/desktop-form-field";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DESKTOP_FORM_FIELD_TRIGGER_INNER, DESKTOP_FORM_INPUT_SHELL } from "@/lib/desktop-chrome";
import { openExtensionView } from "@/lib/extension-view-runtime";
import {
  buildInitialConnectFormValues,
  hasRequiredPreConnectFields,
  isConnectFormFieldVisible,
  isLocalLoopbackHost,
  resolveConnectFormText,
  type ConnectFormFieldDto,
} from "@/lib/provider-model-profiles";
import { cn } from "@/lib/utils";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderAuthorizationStepDto,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderModelsAddRequest,
  ProviderModelsAddResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
} from "@/types";

type CatalogModelProfile = ProviderModelsRefreshResponse["models"][number];

type SetupViewResult = {
  dismissed?: boolean;
  config?: Record<string, unknown>;
  credentials?: Record<string, string>;
  label?: string;
  models?: ProviderConnectRequest["models"];
  skipTestConnection?: boolean;
};

type ConnectPhase = "form" | "setup-view" | "auth" | "models";

type ConnectDialogError =
  | { kind: "raw"; message: string }
  | { kind: "i18n"; key: string }
  | { kind: "field-required"; fieldKey: string };

type ConnectAuthStepState = ProviderAuthorizationStepDto | { type: "failed"; messageKey: string };

export type ProviderConnectDialogProps = {
  /** Provider contribution summary from Daemon `provider.listCatalog` (zero vendor branches). */
  contribution: ProviderContributionSummaryDto;
  /** Optional existing instance ID when reconnecting an existing instance. */
  existingInstanceId?: string;
  /** Optional existing instance config values to pre-fill the form. */
  existingConfig?: Record<string, unknown>;
  /** Optional existing display label for the instance. */
  existingLabel?: string;
  /** Optional initial phase (e.g. `"models"` to add models directly on an existing instance). */
  initialPhase?: "models";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy?: boolean;
  onProviderConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  onProviderModelsRefresh: (
    request: ProviderModelsRefreshRequest,
  ) => Promise<ProviderModelsRefreshResponse>;
  onProviderModelsAdd: (request: ProviderModelsAddRequest) => Promise<ProviderModelsAddResponse>;
  onProviderAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  onProviderAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  onProviderAuthCancel: (request: ProviderAuthCancelRequest) => Promise<{ ok: true }>;
  onOpenExternalUrl?: (url: string) => Promise<void>;
  onConnected?: (instanceId: string) => void;
};

function parseOptionalPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value <= 0) {
    return Number.NaN;
  }
  return value;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Pure declarative provider connection dialog shared by Settings and Onboarding.
 * Driven strictly by `ProviderContributionSummaryDto`:
 * - `setupView` → opens extension iframe view via `ExtensionViewHost` (Desktop & Web Host)
 * - `authorization` (`provider-instance`) without required pre-fields → launches headless auth immediately
 * - `connectForm` → renders all 7 declarative field kinds with `visibleWhen`
 * - After connect / auth → loads catalog models (`provider.models.refresh`) and/or allows manual model entry
 */
export function ProviderConnectDialog({
  contribution,
  existingInstanceId,
  existingConfig,
  existingLabel,
  initialPhase: initialPhaseProp,
  open,
  onOpenChange,
  busy = false,
  onProviderConnect,
  onProviderModelsRefresh,
  onProviderModelsAdd,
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
    initialPhaseProp === "models" && existingInstanceId
      ? "models"
      : contribution.setupView
        ? "setup-view"
        : autoStartAuth
          ? "auth"
          : "form";

  const [phase, setPhase] = useState<ConnectPhase>(initialPhase);
  const [formValues, setFormValues] = useState<Record<string, string | boolean>>(initialValues);
  const [connectedInstanceId, setConnectedInstanceId] = useState<string | null>(
    existingInstanceId ?? null,
  );
  const [errorState, setErrorState] = useState<ConnectDialogError | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const errorMessage = useMemo(() => {
    if (!errorState) {
      return "";
    }
    if (errorState.kind === "raw") {
      return errorState.message;
    }
    if (errorState.kind === "i18n") {
      return t(errorState.key);
    }
    const field = contribution.connectForm.fields.find(
      (entry) => entry.key === errorState.fieldKey,
    );
    const label = (field ? resolveConnectFormText(field.label) : "") || errorState.fieldKey;
    return t("settings.providerFieldRequired", { field: label });
  }, [contribution.connectForm.fields, errorState, t]);

  const setRawError = useCallback((message: string) => {
    setErrorState(message ? { kind: "raw", message } : null);
  }, []);

  const contributionRef = useRef(contribution);
  useLayoutEffect(() => {
    contributionRef.current = contribution;
  }, [contribution]);

  // Headless auth state
  const [authStep, setAuthStep] = useState<ConnectAuthStepState | null>(null);
  const [authRunning, setAuthRunning] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const authSessionIdRef = useRef<string | null>(null);
  const authAttemptRef = useRef(0);
  const openedAuthUrlsRef = useRef(new Set<string>());
  const setupViewStartedRef = useRef(false);
  const setupViewSignalRef = useRef<{ cancelled: boolean } | null>(null);
  const autoAuthLaunchedRef = useRef(false);

  // Model selection state
  const [catalogModels, setCatalogModels] = useState<CatalogModelProfile[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(
    initialPhase === "models" && !contribution.models.manual && contribution.models.catalog,
  );
  const [catalogLoadFailed, setCatalogLoadFailed] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [selectedModelNames, setSelectedModelNames] = useState<Set<string>>(() => new Set());
  const [manualMode, setManualMode] = useState(
    initialPhase === "models"
      ? contribution.models.manual
      : !contribution.models.catalog && contribution.models.manual,
  );
  const [manualModelName, setManualModelName] = useState("");
  const [manualCapabilities, setManualCapabilities] = useState<ManualModelCapability[]>(
    defaultCustomModelCapabilities,
  );
  const [manualContextLength, setManualContextLength] = useState("");
  const [manualOutputLimit, setManualOutputLimit] = useState("");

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

  const cancelRunningAuth = useCallback(() => {
    authAttemptRef.current += 1;
    const sessionId = authSessionIdRef.current;
    authSessionIdRef.current = null;
    setAuthRunning(false);
    if (sessionId) {
      void onProviderAuthCancel({ sessionId }).catch(() => undefined);
    }
  }, [onProviderAuthCancel]);

  const loadModelsForInstance = useCallback(
    async (instanceId: string) => {
      setConnectedInstanceId(instanceId);
      setPhase("models");
      setErrorState(null);
      setCatalogLoadFailed(false);
      if (!contribution.models.catalog) {
        setManualMode(true);
        return;
      }
      setManualMode(false);
      setCatalogLoading(true);
      try {
        const refreshed = await onProviderModelsRefresh({ instanceId, force: true });
        setCatalogModels(refreshed.models);
        setSelectedModelNames(new Set(refreshed.models.map((model) => model.name)));
      } catch (error) {
        setCatalogModels([]);
        setCatalogLoadFailed(true);
        setRawError(error instanceof Error ? error.message : String(error));
        if (contribution.models.manual) {
          setManualMode(true);
        }
      } finally {
        setCatalogLoading(false);
      }
    },
    [contribution.models.catalog, contribution.models.manual, onProviderModelsRefresh, setRawError],
  );

  const buildPayloadFromForm = useCallback((): {
    config: Record<string, unknown>;
    credentials: Record<string, string>;
    validationError?: ConnectDialogError;
  } => {
    const config: Record<string, unknown> = {};
    const credentials: Record<string, string> = {};

    for (const field of contribution.connectForm.fields) {
      if (!isConnectFormFieldVisible(field, formValues)) {
        continue;
      }
      const raw = formValues[field.key];

      if (field.kind === "boolean") {
        const boolVal = raw === true;
        if (field.target === "config") {
          config[field.key] = boolVal;
        }
        continue;
      }

      const strVal = typeof raw === "string" ? raw.trim() : "";
      if (field.required && !strVal) {
        return {
          config,
          credentials,
          validationError: { kind: "field-required", fieldKey: field.key },
        };
      }
      if (!strVal) {
        continue;
      }

      if (field.kind === "number") {
        const num = Number(strVal);
        if (!Number.isFinite(num)) {
          return {
            config,
            credentials,
            validationError: { kind: "field-required", fieldKey: field.key },
          };
        }
        if (field.target === "config") {
          config[field.key] = num;
        }
        continue;
      }

      if (field.kind === "url") {
        try {
          const parsed = new URL(strVal);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return {
              config,
              credentials,
              validationError: { kind: "i18n", key: "settings.endpointRequired" },
            };
          }
        } catch {
          return {
            config,
            credentials,
            validationError: { kind: "i18n", key: "settings.endpointRequired" },
          };
        }
      }

      if (field.target === "credential") {
        credentials[field.key] = strVal;
      } else {
        config[field.key] = strVal;
      }
    }

    return { config, credentials };
  }, [contribution.connectForm.fields, formValues]);

  const buildPayloadFromFormRef = useRef(buildPayloadFromForm);
  useLayoutEffect(() => {
    buildPayloadFromFormRef.current = buildPayloadFromForm;
  }, [buildPayloadFromForm]);

  const startHeadlessAuth = useCallback(
    async (baseConfig: Record<string, unknown>) => {
      cancelRunningAuth();
      const attempt = authAttemptRef.current;
      openedAuthUrlsRef.current.clear();
      setPhase("auth");
      setErrorState(null);
      setAuthStep(null);
      setAuthRunning(true);

      const loopbackAvailable = isLocalLoopbackHost();

      try {
        let current: ProviderAuthBeginResponse | ProviderAuthPollResponse =
          await onProviderAuthBegin({
            extensionId: contribution.extensionId,
            providerId: contribution.providerId,
            ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
            ...(Object.keys(baseConfig).length > 0
              ? { config: baseConfig as ProviderConnectRequest["config"] }
              : {}),
            loopbackAvailable,
          });

        if (authAttemptRef.current !== attempt) {
          void onProviderAuthCancel({ sessionId: current.sessionId }).catch(() => undefined);
          return;
        }

        authSessionIdRef.current = current.sessionId;
        const resolvedInstanceId = current.instanceId;
        let mergedConfig: Record<string, unknown> = {
          ...baseConfig,
          ...current.configPatch,
        };

        while (authAttemptRef.current === attempt) {
          if (current.step) {
            setAuthStep(current.step);
            if (current.step.type === "open-url") {
              if (current.step.requiresLoopback && !loopbackAvailable) {
                setAuthRunning(false);
                setErrorState({ kind: "i18n", key: "settings.providerAuthLoopbackUnavailable" });
                return;
              }
              if (!openedAuthUrlsRef.current.has(current.step.url)) {
                openedAuthUrlsRef.current.add(current.step.url);
                openExternal(current.step.url);
              }
            }
          }

          if (current.status === "completed" || current.step?.type === "completed") {
            authSessionIdRef.current = null;
            setAuthRunning(false);
            mergedConfig = {
              ...mergedConfig,
              ...current.configPatch,
              ...(current.step?.type === "completed" ? current.step.configPatch : undefined),
            };
            const connected = await onProviderConnect({
              extensionId: contribution.extensionId,
              providerId: contribution.providerId,
              instanceId: resolvedInstanceId,
              ...(existingLabel?.trim() ? { label: existingLabel.trim() } : {}),
              ...(Object.keys(mergedConfig).length > 0
                ? { config: mergedConfig as ProviderConnectRequest["config"] }
                : {}),
              skipTestConnection: true,
              primeCatalog: false,
            });
            if (authAttemptRef.current !== attempt) {
              return;
            }
            onConnected?.(connected.instance.id);
            if (contribution.models.catalog || contribution.models.manual) {
              await loadModelsForInstance(connected.instance.id);
            } else {
              onOpenChange(false);
            }
            return;
          }

          if (
            current.status === "failed" ||
            current.status === "cancelled" ||
            current.step?.type === "failed"
          ) {
            authSessionIdRef.current = null;
            setAuthRunning(false);
            if (current.step?.type === "failed") {
              setAuthStep({ type: "failed", message: current.step.message });
            } else {
              setAuthStep({ type: "failed", messageKey: "settings.providerAuthFailed" });
            }
            return;
          }

          current = await onProviderAuthPoll({
            sessionId: current.sessionId,
            advance: true,
          });
          if (current.configPatch) {
            mergedConfig = { ...mergedConfig, ...current.configPatch };
          }
        }
      } catch (error) {
        if (authAttemptRef.current !== attempt) {
          return;
        }
        authSessionIdRef.current = null;
        setAuthRunning(false);
        const message = error instanceof Error ? error.message : String(error);
        const isLoopbackError = /loopback/i.test(message);
        setAuthStep(
          isLoopbackError
            ? { type: "failed", messageKey: "settings.providerAuthLoopbackUnavailable" }
            : { type: "failed", message },
        );
      }
    },
    [
      cancelRunningAuth,
      contribution.extensionId,
      contribution.models.catalog,
      contribution.models.manual,
      contribution.providerId,
      existingInstanceId,
      existingLabel,
      loadModelsForInstance,
      onConnected,
      onOpenChange,
      onProviderAuthBegin,
      onProviderAuthCancel,
      onProviderAuthPoll,
      onProviderConnect,
      openExternal,
    ],
  );

  const runSetupView = useCallback(
    async (signal: { cancelled: boolean }) => {
      if (!contribution.setupView) {
        return;
      }
      setupViewSignalRef.current = signal;
      try {
        const rawResult = await openExtensionView({
          extensionId: contribution.extensionId,
          viewId: contribution.setupView,
          title: contributionRef.current.displayName,
          params: {
            providerId: contribution.providerId,
            ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
            ...(existingConfig ? { config: existingConfig } : {}),
          },
        });
        if (signal.cancelled) {
          return;
        }
        const result = isJsonRecord(rawResult) ? (rawResult as SetupViewResult) : null;
        if (!result || result.dismissed === true) {
          onOpenChange(false);
          return;
        }
        setSubmitting(true);
        const connected = await onProviderConnect({
          extensionId: contribution.extensionId,
          providerId: contribution.providerId,
          ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
          ...(result.label?.trim() ? { label: result.label.trim() } : {}),
          ...(result.config ? { config: result.config as ProviderConnectRequest["config"] } : {}),
          ...(result.credentials ? { credentials: result.credentials } : {}),
          ...(result.models?.length ? { models: result.models, setActiveModel: true } : {}),
          ...(result.skipTestConnection ? { skipTestConnection: true } : {}),
          primeCatalog: false,
        });
        if (signal.cancelled) {
          return;
        }
        onConnected?.(connected.instance.id);
        if (!result.models?.length && (contribution.models.catalog || contribution.models.manual)) {
          await loadModelsForInstance(connected.instance.id);
        } else {
          onOpenChange(false);
        }
      } catch (error) {
        if (!signal.cancelled) {
          setRawError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!signal.cancelled) {
          setSubmitting(false);
        }
      }
    },
    [
      contribution.extensionId,
      contribution.models.catalog,
      contribution.models.manual,
      contribution.providerId,
      contribution.setupView,
      existingConfig,
      existingInstanceId,
      loadModelsForInstance,
      onConnected,
      onOpenChange,
      onProviderConnect,
      setRawError,
    ],
  );

  // Auto-launch setupView when contribution declares one (StrictMode-safe cleanup resets guard)
  useEffect(() => {
    if (
      !open ||
      !contribution.setupView ||
      initialPhaseProp === "models" ||
      phase !== "setup-view" ||
      setupViewStartedRef.current
    ) {
      return;
    }
    setupViewStartedRef.current = true;
    const signal = { cancelled: false };
    void runSetupView(signal);
    return () => {
      signal.cancelled = true;
      setupViewStartedRef.current = false;
    };
  }, [contribution.setupView, initialPhaseProp, open, phase, runSetupView]);

  // Auto-launch headless authorization immediately when no required pre-fields exist
  useEffect(() => {
    if (!open || !autoStartAuth || phase !== "auth" || autoAuthLaunchedRef.current) {
      return;
    }
    autoAuthLaunchedRef.current = true;
    const { config } = buildPayloadFromFormRef.current();
    void startHeadlessAuth(config);
    return () => {
      autoAuthLaunchedRef.current = false;
    };
  }, [autoStartAuth, open, phase, startHeadlessAuth]);

  // Load catalog automatically if opened directly in `"models"` phase for a catalog-only provider
  useEffect(() => {
    if (
      !open ||
      initialPhaseProp !== "models" ||
      !existingInstanceId ||
      contribution.models.manual ||
      !contribution.models.catalog
    ) {
      return;
    }
    let cancelled = false;
    void onProviderModelsRefresh({ instanceId: existingInstanceId, force: true })
      .then((refreshed) => {
        if (cancelled) {
          return;
        }
        setCatalogModels(refreshed.models);
        setSelectedModelNames(new Set(refreshed.models.map((model) => model.name)));
        setCatalogLoadFailed(false);
        setErrorState(null);
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setCatalogModels([]);
        setCatalogLoadFailed(true);
        setRawError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) {
          setCatalogLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    contribution.models.catalog,
    contribution.models.manual,
    existingInstanceId,
    initialPhaseProp,
    onProviderModelsRefresh,
    open,
    setRawError,
  ]);

  // Cancel any in-flight auth session when dialog closes or unmounts
  useEffect(() => {
    if (!open) {
      if (setupViewSignalRef.current) {
        setupViewSignalRef.current.cancelled = true;
      }
      authAttemptRef.current += 1;
      const sessionId = authSessionIdRef.current;
      authSessionIdRef.current = null;
      if (sessionId) {
        void onProviderAuthCancel({ sessionId }).catch(() => undefined);
      }
    }
  }, [onProviderAuthCancel, open]);

  useEffect(
    () => () => {
      if (setupViewSignalRef.current) {
        setupViewSignalRef.current.cancelled = true;
      }
      authAttemptRef.current += 1;
      const sessionId = authSessionIdRef.current;
      authSessionIdRef.current = null;
      if (sessionId) {
        void onProviderAuthCancel({ sessionId }).catch(() => undefined);
      }
    },
    [onProviderAuthCancel],
  );

  const handleSubmitForm = async () => {
    setErrorState(null);
    const { config, credentials, validationError } = buildPayloadFromForm();
    if (validationError) {
      setErrorState(validationError);
      return;
    }

    if (contribution.authorization) {
      await startHeadlessAuth(config);
      return;
    }

    setSubmitting(true);
    try {
      const connected = await onProviderConnect({
        extensionId: contribution.extensionId,
        providerId: contribution.providerId,
        ...(existingInstanceId ? { instanceId: existingInstanceId } : {}),
        ...(existingLabel?.trim() ? { label: existingLabel.trim() } : {}),
        ...(Object.keys(config).length > 0
          ? { config: config as ProviderConnectRequest["config"] }
          : {}),
        ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
        primeCatalog: false,
      });
      onConnected?.(connected.instance.id);
      if (contribution.models.catalog || contribution.models.manual) {
        await loadModelsForInstance(connected.instance.id);
      } else {
        onOpenChange(false);
      }
    } catch (error) {
      setRawError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveCatalogModels = async () => {
    if (!connectedInstanceId) {
      return;
    }
    const chosen = catalogModels.filter((model) => selectedModelNames.has(model.name));
    if (chosen.length === 0) {
      if (catalogModels.length === 0) {
        onOpenChange(false);
        return;
      }
      setErrorState({ kind: "i18n", key: "settings.providerNoModelsSelected" });
      return;
    }
    setSubmitting(true);
    setErrorState(null);
    try {
      await onProviderModelsAdd({
        instanceId: connectedInstanceId,
        models: chosen.map((model) => ({ name: model.name })),
        setActiveModel: true,
      });
      onConnected?.(connectedInstanceId);
      onOpenChange(false);
    } catch (error) {
      setRawError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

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
    const outputLimit = parseOptionalPositiveInt(manualOutputLimit);
    if (Number.isNaN(outputLimit)) {
      setErrorState({ kind: "i18n", key: "settings.outputLimitInvalid" });
      return;
    }

    const capabilities = normalizeModelCapabilitySelection(manualCapabilities);

    setSubmitting(true);
    setErrorState(null);
    try {
      await onProviderModelsAdd({
        instanceId: connectedInstanceId,
        models: [
          {
            name,
            profile: {
              capabilities: capabilities.length > 0 ? capabilities : ["languageModel"],
              ...(contextLength !== undefined ? { contextLength } : {}),
              ...(outputLimit !== undefined ? { outputLimit } : {}),
            },
          },
        ],
        setActiveModel: true,
      });
      onConnected?.(connectedInstanceId);
      onOpenChange(false);
    } catch (error) {
      setRawError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const visibleFields = useMemo(
    () =>
      contribution.connectForm.fields.filter((field) =>
        isConnectFormFieldVisible(field, formValues),
      ),
    [contribution.connectForm.fields, formValues],
  );

  const filteredCatalogModels = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    if (!query) {
      return catalogModels;
    }
    return catalogModels.filter((model) => {
      const display = (model.displayName ?? model.name).toLowerCase();
      return display.includes(query) || model.name.toLowerCase().includes(query);
    });
  }, [catalogModels, catalogSearch]);

  const isBusy = busy || submitting;
  const canSubmitForm = useMemo(
    () => buildPayloadFromForm().validationError === undefined,
    [buildPayloadFromForm],
  );

  const renderField = (field: ConnectFormFieldDto) => {
    const fieldId = `connect-field-${contribution.providerId}-${field.key}`;
    const label = resolveConnectFormText(field.label) || field.key;
    const placeholder = resolveConnectFormText(field.placeholder);
    const value = formValues[field.key];

    const header = (
      <div className="flex items-center gap-0.5">
        <Label htmlFor={fieldId}>{label}</Label>
        {field.required ? (
          <span aria-hidden="true" className="text-xs text-muted-foreground">
            *
          </span>
        ) : null}
      </div>
    );

    if (field.kind === "boolean") {
      return (
        <div
          key={field.key}
          className="flex items-center justify-between gap-4 rounded-lg border border-dialog-panel-border px-3 py-2.5"
        >
          <div className="min-w-0">{header}</div>
          <Switch
            id={fieldId}
            checked={value === true}
            disabled={isBusy}
            onCheckedChange={(checked) =>
              setFormValues((prev) => ({ ...prev, [field.key]: checked === true }))
            }
          />
        </div>
      );
    }

    if (field.kind === "select") {
      const options = field.options ?? [];
      const stringValue = typeof value === "string" ? value : (options[0]?.value ?? "");
      const selectedOption = options.find((opt) => opt.value === stringValue);
      return (
        <div key={field.key} className="grid gap-1.5">
          {header}
          <div className={DESKTOP_FORM_INPUT_SHELL}>
            <Select
              value={stringValue}
              disabled={isBusy}
              onValueChange={(next) => setFormValues((prev) => ({ ...prev, [field.key]: next }))}
            >
              <SelectTrigger id={fieldId} className={DESKTOP_FORM_FIELD_TRIGGER_INNER}>
                <SelectValue>
                  {selectedOption ? resolveConnectFormText(selectedOption.label) : stringValue}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {resolveConnectFormText(option.label) || option.value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      );
    }

    if (field.kind === "text") {
      return (
        <div key={field.key} className="grid gap-1.5">
          {header}
          <Textarea
            id={fieldId}
            rows={4}
            value={typeof value === "string" ? value : ""}
            disabled={isBusy}
            placeholder={placeholder || undefined}
            onChange={(event) =>
              setFormValues((prev) => ({ ...prev, [field.key]: event.target.value }))
            }
          />
        </div>
      );
    }

    const inputType =
      field.kind === "secret"
        ? "password"
        : field.kind === "number"
          ? "number"
          : field.kind === "url"
            ? "url"
            : "text";

    return (
      <div key={field.key} className="grid gap-1.5">
        {header}
        <DesktopFormInput
          id={fieldId}
          type={inputType}
          value={typeof value === "string" ? value : ""}
          disabled={isBusy}
          placeholder={placeholder || undefined}
          autoComplete="off"
          onChange={(event) =>
            setFormValues((prev) => ({ ...prev, [field.key]: event.target.value }))
          }
        />
      </div>
    );
  };

  const dialogTitle = t("settings.connectNamedProviderTitle", {
    provider: contribution.displayName,
  });

  // While the extension's custom setupView dialog is open in ExtensionViewHost, avoid stacking an
  // empty modal underneath it. Once setupView returns and connect is submitting or fails, show this
  // dialog for progress and error recovery.
  if (phase === "setup-view" && contribution.setupView && !submitting && !errorMessage) {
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
      <DialogContent className="sm:max-w-lg" showCloseButton aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
        </DialogHeader>

        {phase === "setup-view" ? (
          <>
            <div className="space-y-4 py-2 text-sm">
              {submitting ? (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                  <span>{`${t("common.loading")}…`}</span>
                </div>
              ) : null}
              {errorMessage ? (
                <p role="alert" className="text-xs leading-5 text-destructive">
                  {errorMessage}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogFooterActions>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={() => onOpenChange(false)}
                >
                  {t("common.cancel")}
                </Button>
                {errorMessage && !submitting ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setErrorState(null);
                      if (setupViewSignalRef.current) {
                        setupViewSignalRef.current.cancelled = true;
                      }
                      void runSetupView({ cancelled: false });
                    }}
                  >
                    <RotateCw className="size-3.5" aria-hidden strokeWidth={1.75} />
                    {t("settings.providerAuthRetry")}
                  </Button>
                ) : null}
              </DialogFooterActions>
            </DialogFooter>
          </>
        ) : null}

        {phase === "form" ? (
          <>
            <ScrollArea
              overscroll="contain"
              className="max-h-[min(28rem,calc(100dvh-14rem))]"
              type="hover"
            >
              <div className="grid gap-4 py-1 pr-1">
                {visibleFields.map(renderField)}
                {errorMessage ? (
                  <p role="alert" className="text-xs leading-5 text-destructive">
                    {errorMessage}
                  </p>
                ) : null}
              </div>
            </ScrollArea>
            <DialogFooter>
              <DialogFooterActions>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => onOpenChange(false)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={isBusy || !canSubmitForm}
                  onClick={() => {
                    void handleSubmitForm();
                  }}
                >
                  {isBusy ? (
                    <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                  ) : null}
                  {contribution.authorization ? t("common.next") : t("settings.connectProvider")}
                </Button>
              </DialogFooterActions>
            </DialogFooter>
          </>
        ) : null}

        {phase === "auth" ? (
          <>
            <div className="space-y-4 py-2 text-sm">
              {authStep?.type === "open-url" ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <LoaderCircle className="size-4 shrink-0 animate-spin" strokeWidth={1.75} />
                    <span>{authStep.message || t("settings.providerAuthWaiting")}</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openExternal(authStep.url)}
                  >
                    <ExternalLink className="size-3.5" aria-hidden strokeWidth={1.75} />
                    {t("settings.providerAuthOpenPage")}
                  </Button>
                </div>
              ) : authStep?.type === "device-code" ? (
                <div className="space-y-3">
                  <p className="text-xs leading-5 text-muted-foreground">
                    {authStep.message || t("settings.providerAuthDeviceCodeInstructions")}
                  </p>
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-dialog-panel-border bg-muted/40 px-3 py-2.5">
                    <code className="font-mono text-base font-medium tracking-wider text-foreground">
                      {authStep.userCode}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(authStep.userCode);
                        setCopiedCode(true);
                        window.setTimeout(() => setCopiedCode(false), 1800);
                      }}
                    >
                      {copiedCode ? (
                        <Check className="size-3.5" aria-hidden strokeWidth={1.75} />
                      ) : (
                        <Copy className="size-3.5" aria-hidden strokeWidth={1.75} />
                      )}
                      {copiedCode ? t("settings.copied") : t("settings.providerAuthCopyCode")}
                    </Button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-muted-foreground">
                      {authStep.verificationUrl}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => openExternal(authStep.verificationUrl)}
                    >
                      <ExternalLink className="size-3.5" aria-hidden strokeWidth={1.75} />
                      {t("settings.providerAuthOpenPage")}
                    </Button>
                  </div>
                  {authRunning ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.75} />
                      <span>{t("settings.providerAuthWaiting")}</span>
                    </div>
                  ) : null}
                </div>
              ) : authStep?.type === "completed" ? (
                <div className="flex items-center gap-2 text-foreground">
                  <Check className="size-4 text-emerald-500" aria-hidden strokeWidth={1.75} />
                  <span>
                    {authStep.accountLabel
                      ? t("settings.providerAuthCompletedAs", { account: authStep.accountLabel })
                      : t("settings.providerAuthCompleted")}
                  </span>
                </div>
              ) : authStep?.type === "failed" ? (
                <p role="alert" className="text-xs leading-5 text-destructive">
                  {"messageKey" in authStep ? t(authStep.messageKey) : authStep.message}
                </p>
              ) : (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                  <span>{t("settings.providerAuthWaiting")}</span>
                </div>
              )}

              {errorMessage ? (
                <p role="alert" className="text-xs leading-5 text-destructive">
                  {errorMessage}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogFooterActions>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    cancelRunningAuth();
                    onOpenChange(false);
                  }}
                >
                  {t("common.cancel")}
                </Button>
                {authStep?.type === "failed" || errorMessage ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      const { config } = buildPayloadFromForm();
                      void startHeadlessAuth(config);
                    }}
                  >
                    <RotateCw className="size-3.5" aria-hidden strokeWidth={1.75} />
                    {t("settings.providerAuthRetry")}
                  </Button>
                ) : null}
              </DialogFooterActions>
            </DialogFooter>
          </>
        ) : null}

        {phase === "models" ? (
          <>
            <div className="grid gap-3 py-1">
              {contribution.models.catalog && contribution.models.manual ? (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={!manualMode ? "secondary" : "ghost"}
                    onClick={() => setManualMode(false)}
                  >
                    {t("settings.providerSelectModels")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={manualMode ? "secondary" : "ghost"}
                    onClick={() => setManualMode(true)}
                  >
                    {t("settings.providerAddManualModel")}
                  </Button>
                </div>
              ) : null}

              {!manualMode && contribution.models.catalog ? (
                catalogLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                    <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                    <span>{t("settings.providerLoadingModels")}</span>
                  </div>
                ) : catalogLoadFailed ? null : catalogModels.length === 0 ? (
                  <p className="py-4 text-xs leading-5 text-muted-foreground">
                    {t("settings.providerCatalogEmpty")}
                  </p>
                ) : (
                  <>
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                        strokeWidth={1.75}
                      />
                      <DesktopFormInput
                        value={catalogSearch}
                        onChange={(event) => setCatalogSearch(event.target.value)}
                        placeholder={t("app.searchModels")}
                        autoComplete="off"
                        className="pl-9 pr-3.5"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span>
                        {t("settings.providerModelsSelectedCount", {
                          count: selectedModelNames.size,
                        })}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="hover:text-foreground"
                          onClick={() =>
                            setSelectedModelNames(new Set(catalogModels.map((m) => m.name)))
                          }
                        >
                          {t("settings.providerSelectAllModels")}
                        </button>
                        <button
                          type="button"
                          className="hover:text-foreground"
                          onClick={() => setSelectedModelNames(new Set())}
                        >
                          {t("settings.providerClearModels")}
                        </button>
                      </div>
                    </div>
                    <ScrollArea
                      overscroll="contain"
                      className="h-[min(18rem,calc(100dvh-20rem))]"
                      type="hover"
                    >
                      <div className="space-y-1 pr-2">
                        {filteredCatalogModels.map((model) => {
                          const checked = selectedModelNames.has(model.name);
                          const id = `connect-model-${model.name}`;
                          return (
                            <label
                              key={model.name}
                              htmlFor={id}
                              className={cn(
                                "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm hover:bg-overlay-hover",
                                checked && "bg-muted/40",
                              )}
                            >
                              <Checkbox
                                id={id}
                                checked={checked}
                                onCheckedChange={(nextChecked) => {
                                  setSelectedModelNames((prev) => {
                                    const next = new Set(prev);
                                    if (nextChecked === true) {
                                      next.add(model.name);
                                    } else {
                                      next.delete(model.name);
                                    }
                                    return next;
                                  });
                                }}
                              />
                              <span className="min-w-0 flex-1 truncate">
                                <span className="block truncate text-foreground">
                                  {model.displayName || model.name}
                                </span>
                                {model.displayName && model.displayName !== model.name ? (
                                  <span className="block truncate text-xs text-muted-foreground">
                                    {model.name}
                                  </span>
                                ) : null}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </ScrollArea>
                  </>
                )
              ) : (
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
                    <Label>{t("settings.modelCapabilities")}</Label>
                    <ModelCapabilitiesCombobox
                      value={manualCapabilities}
                      disabled={isBusy}
                      onChange={setManualCapabilities}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="grid gap-1.5">
                      <Label htmlFor="connect-manual-context-length">
                        {t("settings.contextLength")}
                      </Label>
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
                    <div className="grid gap-1.5">
                      <Label htmlFor="connect-manual-output-limit">
                        {t("settings.providerOutputLimit")}
                      </Label>
                      <DesktopFormInput
                        id="connect-manual-output-limit"
                        type="number"
                        min={1}
                        step={1}
                        value={manualOutputLimit}
                        disabled={isBusy}
                        placeholder={t("settings.optional")}
                        autoComplete="off"
                        onChange={(event) => setManualOutputLimit(event.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}

              {errorMessage ? (
                <p role="alert" className="text-xs leading-5 text-destructive">
                  {errorMessage}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogFooterActions>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => onOpenChange(false)}
                >
                  {t("common.cancel")}
                </Button>
                {!manualMode && catalogLoadFailed && errorMessage && connectedInstanceId ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={isBusy || catalogLoading}
                    onClick={() => {
                      void loadModelsForInstance(connectedInstanceId);
                    }}
                  >
                    <RotateCw className="size-3.5" aria-hidden strokeWidth={1.75} />
                    {t("common.retry")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={isBusy || catalogLoading}
                    onClick={() => {
                      void (manualMode ? handleSaveManualModel() : handleSaveCatalogModels());
                    }}
                  >
                    {isBusy ? (
                      <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
                    ) : null}
                    {!manualMode && catalogModels.length === 0
                      ? t("common.done")
                      : t("common.save")}
                  </Button>
                )}
              </DialogFooterActions>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
