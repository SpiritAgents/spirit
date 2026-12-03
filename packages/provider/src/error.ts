import type { ProviderError, ProviderErrorDetail, ProviderErrorKind } from "./types.js";

/** Error subclass carrying a structured, serializable `ProviderError`. */
export class ProviderContractError extends Error {
  readonly providerError: ProviderError;

  constructor(error: ProviderError, options?: ErrorOptions) {
    super(error.message, options);
    this.name = "ProviderContractError";
    this.providerError = error;
  }

  get kind(): ProviderErrorKind {
    return this.providerError.kind;
  }

  get retryable(): boolean {
    return this.providerError.retryable;
  }

  get detail(): ProviderErrorDetail | undefined {
    return this.providerError.detail;
  }
}

export function isProviderContractError(value: unknown): value is ProviderContractError {
  return value instanceof ProviderContractError;
}

export function isProviderErrorObject(value: unknown): value is ProviderError {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.kind === "string" &&
    typeof record.retryable === "boolean" &&
    typeof record.message === "string"
  );
}

/** Maps an HTTP status code to a default `ProviderErrorKind` and retryability flag. */
export function classifyHttpStatus(status: number): {
  kind: ProviderErrorKind;
  retryable: boolean;
} {
  if (status === 401 || status === 403) {
    return { kind: "auth", retryable: false };
  }
  if (status === 429) {
    return { kind: "rate-limit", retryable: true };
  }
  if (status === 408 || status === 409) {
    return { kind: "network", retryable: true };
  }
  if (status >= 400 && status < 500) {
    return { kind: "invalid-request", retryable: false };
  }
  if (status >= 500) {
    return { kind: "server", retryable: true };
  }
  return { kind: "unknown", retryable: false };
}
