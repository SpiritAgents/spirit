/**
 * Display helpers for provider tool events and request payloads.
 */
function readPlainObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/**
 * Formats tool request `argumentsJson` as pretty JSON for display.
 */
export function providerToolInputJsonFromRequest(request: unknown): string | undefined {
  const record = readPlainObject(request);
  const argumentsJson = readNonEmptyString(record?.argumentsJson);
  if (!argumentsJson) {
    return undefined;
  }
  try {
    return JSON.stringify(JSON.parse(argumentsJson), null, 2);
  } catch {
    return argumentsJson;
  }
}
