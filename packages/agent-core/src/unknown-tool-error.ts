import type { JsonValue } from "./ports.js";

const UNKNOWN_TOOL_PREFIX = "Unknown tool:";

function isJsonObject(value: JsonValue): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toolDefinitionNameFromJson(value: JsonValue): string | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }

  const candidateFunction = value["function"];
  if (candidateFunction === undefined || !isJsonObject(candidateFunction)) {
    return undefined;
  }

  return typeof candidateFunction.name === "string" ? candidateFunction.name : undefined;
}

export function toolNamesFromDefinitions(definitions: JsonValue): string[] {
  if (!Array.isArray(definitions)) {
    return [];
  }

  const names = new Set<string>();
  for (const definition of definitions) {
    const name = toolDefinitionNameFromJson(definition);
    if (name) {
      names.add(name);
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
