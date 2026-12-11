import { classifyHttpStatus, isProviderContractError } from "../../error.js";
import type { ProviderError, ProviderErrorDetail, ProviderErrorKind } from "../../types.js";
import { isJsonObject } from "../../types.js";

const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /\bcontext_length_exceeded\b/i,
  /\bcontext_window_exceeded\b/i,
  /\bmaximum\s+context\s+length\b/i,
  /\bcontext\s+length\b.*\b(?:exceed(?:s|ed)?|limit|maximum|too\s+long|greater\s+than)\b/i,
  /\b(?:exceed(?:s|ed)?|over|beyond)\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?context\s+(?:length|window|limit)\b/i,
  /\bcontext\s+(?:window|limit)\s+(?:exceeded|limit)\b/i,
  /\breduce\s+the\s+length\s+of\s+the\s+messages\b/i,
  /\bprompt\s+(?:is\s+)?too\s+long\b/i,
  /\binput\s+(?:is\s+)?too\s+long\b/i,
  /\bexceed(?:s|ed)?\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?(?:context|input\s+tokens?|tokens?)\b/i,
  /\bexceed(?:s|ed)?\s+(?:the\s+)?(?:model'?s?\s+)?maximum\s+number\s+of\s+tokens\b/i,
  /\btoo\s+many\s+(?:input\s+|prompt\s+)?tokens\b/i,
  /\b(?:input|prompt)\s+token(?:s|\s+count)?\b.*\bexceed(?:s|ed)?\b/i,
  /\b(?:input|prompt|context)\s+token\s+limit\b/i,
  /\brequest\s+payload\s+size\s+exceeds\b/i,
];

export function isContextOverflowMessage(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) {
    return false;
  }
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(trimmed));
}

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  statusCode?: unknown;
  status?: unknown;
  code?: unknown;
  param?: unknown;
  requestId?: unknown;
  providerId?: unknown;
  isRetryable?: unknown;
  responseBody?: unknown;
  responseHeaders?: Record<string, string | undefined>;
  data?: unknown;
  cause?: unknown;
  lastError?: unknown;
}

function unwrapRetryError(raw: unknown): {
  effective: ErrorLike;
  outer: ErrorLike;
} {
  const outer: ErrorLike =
    typeof raw === "object" && raw !== null ? (raw as ErrorLike) : { message: String(raw) };
  let current = outer;
  let depth = 0;
  while (depth < 5 && typeof current.lastError === "object" && current.lastError !== null) {
    current = current.lastError as ErrorLike;
    depth += 1;
  }
  return { effective: current, outer };
}

function tryParseJsonObject(value: unknown): Record<string, unknown> | undefined {
  if (isJsonObject(value)) {
    return value;
  }
  if (Array.isArray(value) && value.length > 0 && isJsonObject(value[0])) {
    return value[0];
  }
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (isJsonObject(parsed)) {
      return parsed;
    }
    if (Array.isArray(parsed) && parsed.length > 0 && isJsonObject(parsed[0])) {
      return parsed[0];
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function extractMessageFromBody(body: Record<string, unknown> | undefined): string | undefined {
  if (!body) {
    return undefined;
  }
  const nestedError = body.error;
  if (isJsonObject(nestedError)) {
    for (const candidate of [nestedError.message, nestedError.Message]) {
      if (typeof candidate === "string") {
        const trimmed = candidate.trim();
        if (trimmed) return trimmed;
      }
    }
  } else if (typeof nestedError === "string") {
    const trimmed = nestedError.trim();
    if (trimmed) return trimmed;
  }
  for (const candidate of [body.message, body.Message]) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

function extractDetail(error: ErrorLike): ProviderErrorDetail | undefined {
  const body = tryParseJsonObject(error.responseBody) ?? tryParseJsonObject(error.data);
  const nestedError = body && isJsonObject(body.error) ? body.error : undefined;

  const status =
    typeof error.statusCode === "number"
      ? error.statusCode
      : typeof error.status === "number"
        ? error.status
        : undefined;
  const code =
    typeof error.code === "string"
      ? error.code
      : typeof nestedError?.code === "string"
        ? nestedError.code
        : typeof body?.code === "string"
          ? body.code
          : undefined;
  const param =
    typeof error.param === "string"
      ? error.param
      : typeof nestedError?.param === "string"
        ? nestedError.param
        : undefined;
  const requestId =
    typeof error.requestId === "string"
      ? error.requestId
      : (error.responseHeaders?.["x-request-id"] ??
        error.responseHeaders?.["request-id"] ??
        undefined);
  const providerId = typeof error.providerId === "string" ? error.providerId : undefined;

  if (
    status === undefined &&
    code === undefined &&
    param === undefined &&
    requestId === undefined &&
    providerId === undefined
  ) {
    return undefined;
  }

  return {
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(param !== undefined ? { param } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
  };
}

export interface ClassifyPresetErrorOptions {
  nonRetryableCodes?: ReadonlySet<string>;
  aborted?: boolean;
  defaultMessage?: string;
}

/**
 * Classifies an arbitrary thrown error from an AI SDK or fetch call into a serializable
 * `ProviderError` for the contract boundary.
 */
export function classifyPresetError(
  raw: unknown,
  options?: ClassifyPresetErrorOptions,
): ProviderError {
  if (isProviderContractError(raw)) {
    return raw.providerError;
  }

  const { effective: errorObj, outer } = unwrapRetryError(raw);
  if (isProviderContractError(errorObj)) {
    return errorObj.providerError;
  }

  if (
    options?.aborted === true ||
    outer.name === "AbortError" ||
    errorObj.name === "AbortError" ||
    (errorObj.cause instanceof Error && errorObj.cause.name === "AbortError")
  ) {
    const abortMsg =
      typeof errorObj.message === "string" && errorObj.message.trim()
        ? errorObj.message.trim()
        : typeof outer.message === "string" && outer.message.trim()
          ? outer.message.trim()
          : "Request aborted.";
    return {
      kind: "aborted",
      retryable: false,
      message: abortMsg,
    };
  }

  const detail = extractDetail(errorObj);
  const body = tryParseJsonObject(errorObj.responseBody) ?? tryParseJsonObject(errorObj.data);
  const plainResponseBody =
    body === undefined && typeof errorObj.responseBody === "string"
      ? errorObj.responseBody.trim() || undefined
      : undefined;
  const bodyMessage = extractMessageFromBody(body) ?? plainResponseBody;
  const rawMessage =
    typeof errorObj.message === "string" && errorObj.message.trim()
      ? errorObj.message.trim()
      : typeof outer.message === "string" && outer.message.trim()
        ? outer.message.trim()
        : (options?.defaultMessage ?? "Provider request failed.");
  const message =
    bodyMessage && !rawMessage.includes(bodyMessage) ? `${rawMessage}: ${bodyMessage}` : rawMessage;

  if (isContextOverflowMessage(message) || detail?.code === "context_length_exceeded") {
    return {
      kind: "context-overflow",
      retryable: false,
      message,
      ...(detail ? { detail } : {}),
    };
  }

  let kind: ProviderErrorKind = "unknown";
  let retryable = false;

  if (detail?.status !== undefined) {
    const classified = classifyHttpStatus(detail.status);
    kind = classified.kind;
    retryable = classified.retryable;
  } else if (
    /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|network|socket hang up)\b/i.test(
      message,
    )
  ) {
    kind = "network";
    retryable = true;
  }

  if (errorObj.isRetryable === false) {
    retryable = false;
  }

  if (detail?.code && options?.nonRetryableCodes?.has(detail.code.trim())) {
    retryable = false;
  }

  return {
    kind,
    retryable,
    message,
    ...(detail ? { detail } : {}),
  };
}
