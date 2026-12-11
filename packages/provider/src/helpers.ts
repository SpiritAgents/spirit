import type { ProviderInstanceContext } from "./contract.js";
import { classifyHttpStatus, ProviderContractError } from "./error.js";
import type { JsonObject } from "./types.js";

/** Narrows an arbitrary value to a non-null, non-array object record. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Returns a trimmed non-empty string, or `undefined` when not a string or blank. */
export function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Returns a finite number, or `undefined`. */
export function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Returns a floored positive integer (`> 0`), or `undefined`. */
export function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

/** Returns a non-negative finite number (`>= 0`), or `undefined`. */
export function readNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Returns a boolean value, or `undefined`. */
export function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Reads an array of trimmed non-empty strings with optional lowercasing and deduplication. */
export function readStringArray(
  value: unknown,
  options?: { lowercase?: boolean; unique?: boolean },
): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const lowercase = options?.lowercase ?? false;
  const unique = options?.unique ?? true;
  const result: string[] = [];
  const seen = unique ? new Set<string>() : undefined;
  for (const item of value) {
    const raw = readNonEmptyString(item);
    if (!raw) {
      continue;
    }
    const normalized = lowercase ? raw.toLowerCase() : raw;
    if (seen) {
      if (seen.has(normalized)) continue;
      seen.add(normalized);
    }
    result.push(normalized);
  }
  return result.length > 0 ? result : undefined;
}

/** Strips trailing slashes from a base URL string. */
export function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/u, "");
}

/**
 * Reads a trimmed base URL from provider instance `config[key]`, falling back to `defaultUrl`,
 * and strips trailing slashes.
 */
export function readBaseUrl(config: JsonObject, defaultUrl: string, key = "baseUrl"): string {
  const configured = readNonEmptyString(config[key]);
  return stripTrailingSlashes(configured ?? defaultUrl);
}

/**
 * Reads a required credential slot from `ctx.credentials` and throws a non-retryable
 * `ProviderContractError` (`kind: "auth"`) when missing or blank.
 */
export async function requireCredential(
  ctx: Pick<ProviderInstanceContext, "credentials">,
  slot = "apiKey",
  message?: string,
): Promise<string> {
  const value = (await ctx.credentials.get(slot))?.trim();
  if (!value) {
    throw new ProviderContractError({
      kind: "auth",
      retryable: false,
      message: message ?? `Required credential "${slot}" is not configured.`,
    });
  }
  return value;
}

export interface FetchProviderJsonOptions {
  fetch: typeof globalThis.fetch;
  url: string;
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit;
  signal: AbortSignal;
  /** Human-readable label used in error messages (e.g. `"Catalog request"`). */
  label?: string;
}

/**
 * Performs a JSON HTTP request against a provider endpoint and maps transport failures,
 * non-2xx HTTP statuses, and invalid JSON payloads into `ProviderContractError`.
 */
export async function fetchProviderJson<T = unknown>(
  options: FetchProviderJsonOptions,
): Promise<T> {
  const label = options.label ?? "Provider request";
  const headers = new Headers(options.headers);
  if (!headers.has("accept")) {
    headers.set("accept", "application/json");
  }

  let response: Response;
  try {
    response = await options.fetch(options.url, {
      method: options.method ?? "GET",
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: options.signal,
    });
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: options.signal.aborted ? "aborted" : "network",
        retryable: !options.signal.aborted,
        message: `${label} failed to reach endpoint: ${error instanceof Error ? error.message : String(error)}`,
      },
      { cause: error },
    );
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    const { kind, retryable } = classifyHttpStatus(response.status);
    throw new ProviderContractError({
      kind,
      retryable,
      message: bodyText.trim() || `${label} failed with HTTP ${response.status}.`,
      detail: { status: response.status },
    });
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: "server",
        retryable: true,
        message: `${label} returned a non-JSON response.`,
      },
      { cause: error },
    );
  }
}
