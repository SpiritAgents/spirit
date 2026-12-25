import type { ProviderInstanceContext } from "./contract.js";
import { classifyHttpStatus, ProviderContractError } from "./error.js";
import type { JsonObject } from "./types.js";

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Returns a floored positive integer (`> 0`), or `undefined`. */
export function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

export function readNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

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

/** API redirects can replay prompts and uploads or forward custom credential headers. */
export function withoutRedirects(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => fetch(input, { ...init, redirect: "error" });
}

export interface FetchProviderJsonOptions {
  fetch: typeof globalThis.fetch;
  url: string;
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit;
  signal: AbortSignal;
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

export interface ReadCatalogArrayFieldOptions {
  /**
   * For proto3 JSON endpoints that omit empty repeated fields, allows the array field to be
   * omitted when every own key of the response object is in this list (including `{}`).
   */
  allowOmittedWhenKeysIn?: readonly string[];
}

/**
 * Extracts a required array field (such as `data` or `models`) from a catalog JSON object payload.
 * Throws a retryable `ProviderContractError` (`kind: "server"`) on malformed payloads so upstream
 * error envelopes or schema mismatches are never mistaken for a valid empty catalog.
 */
export function readCatalogArrayField(
  payload: unknown,
  field: string,
  label = "Catalog response",
  options?: ReadCatalogArrayFieldOptions,
): unknown[] {
  const record = asRecord(payload);
  if (!record) {
    throw new ProviderContractError({
      kind: "server",
      retryable: true,
      message: `${label} must be a JSON object containing a "${field}" array.`,
    });
  }
  const hasField = Object.prototype.hasOwnProperty.call(record, field);
  const value = hasField ? record[field] : undefined;
  if (Array.isArray(value)) {
    return value;
  }
  if (!hasField && options?.allowOmittedWhenKeysIn !== undefined) {
    const allowed = new Set(options.allowOmittedWhenKeysIn);
    if (Object.keys(record).every((key) => allowed.has(key))) {
      return [];
    }
  }
  throw new ProviderContractError({
    kind: "server",
    retryable: true,
    message: `${label} is missing a valid "${field}" array.`,
  });
}

/**
 * Extracts catalog entries from endpoints that return either a top-level JSON array or a JSON
 * object containing an array under `field` (typically `"data"`). Throws `ProviderContractError` on
 * malformed payloads.
 */
export function readCatalogArrayOrField(
  payload: unknown,
  field: string,
  label = "Catalog response",
): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  return readCatalogArrayField(payload, field, label);
}

/**
 * Validates that a catalog payload is a top-level JSON array. Throws `ProviderContractError` on
 * any non-array payload.
 */
export function readCatalogArray(payload: unknown, label = "Catalog response"): unknown[] {
  if (!Array.isArray(payload)) {
    throw new ProviderContractError({
      kind: "server",
      retryable: true,
      message: `${label} must be a JSON array.`,
    });
  }
  return payload;
}

const DEFAULT_POLL_INITIAL_DELAY_MS = 3_000;
const DEFAULT_POLL_MAX_DELAY_MS = 15_000;
const DEFAULT_POLL_BACKOFF_FACTOR = 1.5;
const DEFAULT_POLL_TIMEOUT_MS = 15 * 60_000;

export interface PollBackoffOptions {
  /** Initial sleep duration between poll attempts in milliseconds (defaults to `3000`). */
  initialDelayMs?: number;
  /** Maximum sleep duration between poll attempts in milliseconds (defaults to `15000`). */
  maxDelayMs?: number;
  /** Backoff multiplier applied after each sleep (`>= 1`, defaults to `1.5`). */
  backoffFactor?: number;
  /** Total polling deadline in milliseconds (defaults to `900000` / 15 minutes). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Error message used for the retryable `"network"` error when polling times out. */
  timeoutMessage?: string;
  /** Error message used for the non-retryable `"aborted"` error when aborted. */
  abortMessage?: string;
}

/**
 * Sleeps for `ms` milliseconds unless `signal` is already aborted or aborts mid-sleep,
 * cleaning up both the timer and abort listener on completion.
 */
export function sleepWithAbort(
  ms: number,
  signal?: AbortSignal,
  abortMessage = "Operation was aborted.",
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new ProviderContractError({
          kind: "aborted",
          retryable: false,
          message: abortMessage,
        }),
      );
      return;
    }

    const delayMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
    const onAbort = () => {
      cleanup();
      reject(
        new ProviderContractError({
          kind: "aborted",
          retryable: false,
          message: abortMessage,
        }),
      );
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Repeatedly invokes `poll()` until it returns a non-`undefined` value, backing off
 * exponentially between attempts up to `maxDelayMs` until `timeoutMs` elapses or `signal` aborts.
 */
export async function pollWithBackoff<T>(
  poll: () => Promise<T | undefined>,
  options: PollBackoffOptions = {},
): Promise<T> {
  const startedAt = Date.now();
  const maxDelayMs =
    options.maxDelayMs !== undefined && Number.isFinite(options.maxDelayMs)
      ? Math.max(0, options.maxDelayMs)
      : DEFAULT_POLL_MAX_DELAY_MS;
  let delayMs =
    options.initialDelayMs !== undefined && Number.isFinite(options.initialDelayMs)
      ? Math.max(0, options.initialDelayMs)
      : Math.min(DEFAULT_POLL_INITIAL_DELAY_MS, maxDelayMs);
  const backoffFactor =
    options.backoffFactor !== undefined &&
    Number.isFinite(options.backoffFactor) &&
    options.backoffFactor >= 1
      ? options.backoffFactor
      : DEFAULT_POLL_BACKOFF_FACTOR;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs)
      ? Math.max(0, options.timeoutMs)
      : DEFAULT_POLL_TIMEOUT_MS;
  const abortMessage = options.abortMessage ?? "Polling was aborted.";
  const timeoutMessage =
    options.timeoutMessage ?? "Polling timed out while waiting for completion.";

  for (;;) {
    if (options.signal?.aborted) {
      throw new ProviderContractError({
        kind: "aborted",
        retryable: false,
        message: abortMessage,
      });
    }

    const result = await poll();
    if (result !== undefined) {
      return result;
    }

    if (options.signal?.aborted) {
      throw new ProviderContractError({
        kind: "aborted",
        retryable: false,
        message: abortMessage,
      });
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= timeoutMs) {
      throw new ProviderContractError({
        kind: "network",
        retryable: true,
        message: timeoutMessage,
      });
    }

    const remainingMs = timeoutMs - elapsedMs;
    await sleepWithAbort(Math.min(delayMs, remainingMs), options.signal, abortMessage);
    delayMs = Math.min(Math.round(delayMs * backoffFactor), maxDelayMs);
  }
}

export interface MultipartFileFormDataInput {
  /** RFC 7578 multipart boundary string (without leading `--`). */
  boundary: string;
  /** Additional text form fields serialized before the file part (e.g. `{ purpose: "user_data" }`). */
  fields?: Readonly<Record<string, string>>;
  /** Form field name for the uploaded file part (defaults to `"file"`). */
  fileFieldName?: string;
  filename: string;
  /** MIME type emitted in the file part's `Content-Type` header (falls back to `"application/octet-stream"`). */
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Encodes an RFC 7578 `multipart/form-data` request body with optional text fields and a
 * single binary file part using only standard `TextEncoder` and `Uint8Array`.
 */
export function encodeMultipartFileFormData(input: MultipartFileFormDataInput): Uint8Array {
  const { boundary } = input;
  if (boundary.length === 0 || boundary.length > 70 || /[^\x21-\x7e]|[";\\]/u.test(boundary)) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message:
        "Multipart boundary must be 1 to 70 printable ASCII characters without whitespace, quotes, semicolons, or backslashes.",
    });
  }

  const encoder = new TextEncoder();
  const safeFileFieldName = (input.fileFieldName ?? "file").replace(/[\r\n"\\]/gu, "_") || "file";
  const safeName = input.filename.replace(/[\r\n"\\]/gu, "_");
  const safeMime = input.mimeType.replace(/[\r\n]/gu, "").trim() || "application/octet-stream";

  const parts: Uint8Array[] = [];
  if (input.fields) {
    for (const [fieldName, fieldValue] of Object.entries(input.fields)) {
      const safeFieldName = fieldName.replace(/[\r\n"\\]/gu, "_");
      parts.push(
        encoder.encode(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${safeFieldName}"\r\n\r\n` +
            `${fieldValue}\r\n`,
        ),
      );
    }
  }

  parts.push(
    encoder.encode(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${safeFileFieldName}"; filename="${safeName}"\r\n` +
        `Content-Type: ${safeMime}\r\n\r\n`,
    ),
  );
  parts.push(input.bytes);
  parts.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  let totalLength = 0;
  for (const part of parts) {
    totalLength += part.byteLength;
  }

  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

/** Reads `key` from a bounded `Map` cache and refreshes its recency on hit. */
export function getLruCacheEntry<K, V>(cache: Map<K, V> | undefined, key: K): V | undefined {
  if (!cache) {
    return undefined;
  }
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value);
  }
  return value;
}

/** Inserts or updates `key` in a bounded `Map` cache, evicting oldest entries above `maxEntries`. */
export function setLruCacheEntry<K, V>(
  cache: Map<K, V> | undefined,
  key: K,
  value: V,
  maxEntries: number,
): void {
  if (!cache || maxEntries <= 0) {
    return;
  }
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, value);
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
}

/**
 * Runs `worker` across `items` with at most `concurrency` active tasks, aborting sibling workers
 * via a linked `AbortSignal` on the first failure or outer abort.
 */
export async function runWithBoundedConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T, batchSignal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  const batchController = new AbortController();
  const onOuterAbort = () => {
    batchController.abort(signal.reason);
  };
  if (signal.aborted) {
    batchController.abort(signal.reason);
  } else {
    signal.addEventListener("abort", onOuterAbort, { once: true });
  }

  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const runWorker = async () => {
    while (!hasError) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) {
        return;
      }
      try {
        await worker(items[idx]!, batchController.signal);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
          batchController.abort(error);
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    signal.removeEventListener("abort", onOuterAbort);
  }
  if (hasError) {
    throw firstError;
  }
}
