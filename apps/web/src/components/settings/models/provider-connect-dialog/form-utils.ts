import {
  isConnectFormFieldVisible,
  resolveConnectFormText,
  type ConnectFormFieldDto,
} from "@/lib/provider-model-profiles";

import type { ConnectAuthStepState, ConnectDialogError, ConnectFormPayloadResult } from "./types";

const PROVIDER_AUTH_ERROR_KEY_BY_CODE: Readonly<Record<string, string>> = {
  timeout: "settings.providerAuthErrorTimeout",
  cancelled: "settings.providerAuthErrorCancelled",
  access_denied: "settings.providerAuthErrorDenied",
  scope_not_authorized: "settings.providerAuthErrorScopeNotAuthorized",
  invalid_client: "settings.providerAuthErrorInvalidClient",
  loopback_unavailable: "settings.providerAuthLoopbackUnavailable",
};

export function resolveAuthFailedMessage(
  step: Extract<ConnectAuthStepState, { type: "failed" }>,
  t: (key: string) => string,
): string {
  if ("messageKey" in step) {
    return t(step.messageKey);
  }
  const normalizedCode = step.code?.trim();
  const mappedKey = normalizedCode ? PROVIDER_AUTH_ERROR_KEY_BY_CODE[normalizedCode] : undefined;
  if (mappedKey) {
    return t(mappedKey);
  }
  return step.message.trim() || t("settings.providerAuthFailed");
}

export function resolveConnectDialogError(
  errorState: ConnectDialogError | null,
  fields: readonly ConnectFormFieldDto[],
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (!errorState) {
    return "";
  }
  if (errorState.kind === "raw") {
    return errorState.message;
  }
  if (errorState.kind === "i18n") {
    return t(errorState.key);
  }
  const field = fields.find((entry) => entry.key === errorState.fieldKey);
  const label = (field ? resolveConnectFormText(field.label) : "") || errorState.fieldKey;
  return t("settings.providerFieldRequired", { field: label });
}

export function parseOptionalPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const value = Number(trimmed);
  if (!/^\d+$/u.test(trimmed) || !Number.isSafeInteger(value) || value <= 0) {
    return Number.NaN;
  }
  return value;
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function buildConnectFormPayload(
  fields: readonly ConnectFormFieldDto[],
  formValues: Record<string, string | boolean>,
): ConnectFormPayloadResult {
  const config: Record<string, unknown> = {};
  const credentials: Record<string, string> = {};

  for (const field of fields) {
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
}
