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

export function unknownToolErrorMessage(
  requestedName: string,
  availableNames: readonly string[],
): string {
  const trimmed = requestedName.trim();
  const unique = [
    ...new Set(availableNames.map((name) => name.trim()).filter((name) => name.length > 0)),
  ].sort((left, right) => left.localeCompare(right));

  if (unique.length === 0) {
    return `${UNKNOWN_TOOL_PREFIX} ${trimmed}`;
  }

  return `${UNKNOWN_TOOL_PREFIX} ${trimmed}. Available tools: ${unique.join(", ")}`;
}

export function throwUnknownToolError(
  requestedName: string,
  availableNames: readonly string[],
): never {
  throw new Error(unknownToolErrorMessage(requestedName, availableNames));
}
