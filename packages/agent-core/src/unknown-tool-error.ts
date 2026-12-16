import type { ToolDefinition } from "./tool-definition.js";

const UNKNOWN_TOOL_PREFIX = "Unknown tool:";

export function toolNamesFromDefinitions(definitions: readonly ToolDefinition[]): string[] {
  const names = new Set<string>();
  for (const definition of definitions) {
    if (definition.name) {
      names.add(definition.name);
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

export interface UnknownToolErrorOptions {
  availableLabel?: string;
}

export function unknownToolErrorMessage(
  requestedName: string,
  availableNames: readonly string[],
  options?: UnknownToolErrorOptions,
): string {
  const trimmed = requestedName.trim();
  const unique = [
    ...new Set(availableNames.map((name) => name.trim()).filter((name) => name.length > 0)),
  ].sort((left, right) => left.localeCompare(right));

  if (unique.length === 0) {
    return `${UNKNOWN_TOOL_PREFIX} ${trimmed}`;
  }

  const availableLabel = options?.availableLabel?.trim() || "tools";
  return `${UNKNOWN_TOOL_PREFIX} ${trimmed}. Available ${availableLabel}: ${unique.join(", ")}`;
}

export function throwUnknownToolError(
  requestedName: string,
  availableNames: readonly string[],
  options?: UnknownToolErrorOptions,
): never {
  throw new Error(unknownToolErrorMessage(requestedName, availableNames, options));
}
