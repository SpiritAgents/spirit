import type { JsonValue } from "./ports.js";
import { isJsonObject } from "./tool-agent.js";

/** Streamed script characters per repeated `execute` preview, bounding host refreshes on long scripts. */
const EXECUTE_STREAMING_PREVIEW_CHARS_STEP = 32;

/** Re-emit while the streamed `execute` script grows so hosts can show it before the call starts. */
function executeStreamingPreviewSignature(argumentsJson: string): string | undefined {
  const code = tryExtractPartialJsonStringField(argumentsJson, "code");
  if (!code?.trim()) {
    return undefined;
  }
  return `c:${Math.floor(code.length / EXECUTE_STREAMING_PREVIEW_CHARS_STEP)}`;
}

export function hostToolArgumentsReadyForEarlyStreamingPreview(
  name: string,
  argumentsJson: string,
): boolean {
  return name === "execute" && executeStreamingPreviewSignature(argumentsJson) !== undefined;
}

export function hostToolArgumentsReadyForPreview(name: string, argumentsJson: string): boolean {
  const trimmed = argumentsJson.trim();
  if (!trimmed) {
    return false;
  }

  let parsed: JsonValue;
  try {
    parsed = JSON.parse(trimmed) as JsonValue;
  } catch {
    return false;
  }

  if (!isJsonObject(parsed)) {
    return false;
  }

  if (name === "execute") {
    return typeof parsed.code === "string" && parsed.code.trim().length > 0;
  }

  return Object.values(parsed).some(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
}

export function shouldRepeatStreamingToolPreview(
  toolName: string,
  _previousArgsLen: number,
  _nextArgsLen: number,
  options?: {
    previousDetailSignature?: string;
    nextArgumentsJson?: string;
  },
): boolean {
  if (toolName !== "execute") {
    return false;
  }
  const nextSignature = options?.nextArgumentsJson
    ? executeStreamingPreviewSignature(options.nextArgumentsJson)
    : undefined;
  if (!nextSignature) {
    return false;
  }
  return options?.previousDetailSignature !== nextSignature;
}

/** Parse preview args for UI; tolerates incomplete `execute` JSON once `code` has started streaming. */
export function previewRequestFromStreamingArguments(
  toolName: string,
  argumentsJson: string,
): unknown {
  const trimmed = argumentsJson.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    if (toolName === "execute") {
      const code = tryExtractPartialJsonStringField(argumentsJson, "code");
      return code ? { code } : undefined;
    }
    return undefined;
  }
}

function tryExtractPartialJsonStringField(argumentsJson: string, key: string): string | undefined {
  const marker = `"${key}"`;
  const keyIdx = argumentsJson.indexOf(marker);
  if (keyIdx < 0) {
    return undefined;
  }

  let i = keyIdx + marker.length;
  while (i < argumentsJson.length && /\s/u.test(argumentsJson[i]!)) {
    i += 1;
  }
  if (argumentsJson[i] !== ":") {
    return undefined;
  }
  i += 1;
  while (i < argumentsJson.length && /\s/u.test(argumentsJson[i]!)) {
    i += 1;
  }
  if (argumentsJson[i] !== '"') {
    return undefined;
  }
  i += 1;

  let result = "";
  while (i < argumentsJson.length) {
    const ch = argumentsJson[i]!;
    if (ch === '"') {
      return result;
    }
    if (ch === "\\") {
      i += 1;
      if (i >= argumentsJson.length) {
        break;
      }
      const esc = argumentsJson[i]!;
      if (esc === "u") {
        const hex = argumentsJson.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/u.test(hex)) {
          result += String.fromCodePoint(Number.parseInt(hex, 16));
          i += 5;
          continue;
        }
      }
      result += decodeJsonEscape(esc);
      i += 1;
      continue;
    }
    result += ch;
    i += 1;
  }

  return result.length > 0 ? result : undefined;
}

function decodeJsonEscape(esc: string): string {
  switch (esc) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case '"':
      return '"';
    case "\\":
      return "\\";
    default:
      return esc;
  }
}

export interface StreamingToolPreviewEmitState {
  readyPreviewEmitted: boolean;
  lastPreviewArgsLen?: number;
  lastPreviewDetailSignature?: string;
}

/** Emit a tool card as soon as the streamed function name first becomes available. */
export function shouldEmitStreamingToolNamePreview(
  toolName: string,
  previousToolName: string,
): boolean {
  const trimmed = toolName.trim();
  return trimmed.length > 0 && previousToolName.trim().length === 0;
}

export function resolveStreamingToolPreviewEmit(
  toolName: string,
  argumentsJson: string,
  state: StreamingToolPreviewEmitState,
): { emit: boolean; nextState: StreamingToolPreviewEmitState } {
  const argsLen = argumentsJson.length;
  const earlyReady = hostToolArgumentsReadyForEarlyStreamingPreview(toolName, argumentsJson);
  const fullReady = hostToolArgumentsReadyForPreview(toolName, argumentsJson);

  if (!earlyReady && !fullReady) {
    return { emit: false, nextState: state };
  }

  const nextDetailSignature =
    toolName === "execute" ? executeStreamingPreviewSignature(argumentsJson) : undefined;

  const emit =
    !state.readyPreviewEmitted ||
    shouldRepeatStreamingToolPreview(toolName, state.lastPreviewArgsLen ?? 0, argsLen, {
      ...(state.lastPreviewDetailSignature === undefined
        ? {}
        : { previousDetailSignature: state.lastPreviewDetailSignature }),
      nextArgumentsJson: argumentsJson,
    });

  if (!emit) {
    return { emit: false, nextState: state };
  }

  return {
    emit: true,
    nextState: {
      readyPreviewEmitted: true,
      lastPreviewArgsLen: argsLen,
      ...(nextDetailSignature ? { lastPreviewDetailSignature: nextDetailSignature } : {}),
    },
  };
}
