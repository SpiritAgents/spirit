import { isJsonObject } from "./types.js";

/** Descriptive listing fields, separate from user-editable model behavior. */
export interface ModelListingMetadata {
  object?: "model";
  createdAtUnixSeconds?: number;
  ownedBy?: string;
}

export interface ProviderModelSuggestion {
  name: string;
  metadata?: ModelListingMetadata;
}

export function parseModelListingMetadata(
  value: unknown,
  path: string,
  ValidationError: new (message: string) => Error,
): ModelListingMetadata {
  if (!isJsonObject(value)) throw new ValidationError(`${path} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key !== "object" && key !== "createdAtUnixSeconds" && key !== "ownedBy") {
      throw new ValidationError(`Unknown key "${key}" in "${path}".`);
    }
  }
  const { object, createdAtUnixSeconds, ownedBy } = value;
  if (object !== undefined && object !== "model") {
    throw new ValidationError(`${path}.object must be "model".`);
  }
  if (
    createdAtUnixSeconds !== undefined &&
    (typeof createdAtUnixSeconds !== "number" ||
      !Number.isSafeInteger(createdAtUnixSeconds) ||
      createdAtUnixSeconds < 0)
  ) {
    throw new ValidationError(`${path}.createdAtUnixSeconds must be a non-negative integer.`);
  }
  if (ownedBy !== undefined && (typeof ownedBy !== "string" || !ownedBy.trim())) {
    throw new ValidationError(`${path}.ownedBy must be a non-empty string.`);
  }
  return {
    ...(object !== undefined ? { object } : {}),
    ...(createdAtUnixSeconds !== undefined ? { createdAtUnixSeconds } : {}),
    ...(ownedBy !== undefined ? { ownedBy } : {}),
  };
}
