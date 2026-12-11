/**
 * Parses a JSON object payload from a tool's `argsExcerpt` (or full `argumentsJson`).
 * Returns `undefined` for empty, truncated/streaming, or non-object JSON payloads.
 */
export function parseToolArgsExcerpt(
  argsExcerpt: string | undefined,
): Record<string, unknown> | undefined {
  const trimmed = argsExcerpt?.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
