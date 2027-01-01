/** Parse preview args for UI; tolerates incomplete `execute` JSON once `code` has started streaming. */
export function previewRequestFromStreamingArguments(
  toolName: string,
  argumentsJson: string,
): unknown {
  const trimmed = argumentsJson.trim();
  if (!trimmed) {
    return undefined;
  }

  // Most streamed prefixes are unclosed objects. Avoid a parse exception for
  // each one while still parsing complete values and non-object JSON normally.
  if (!trimmed.startsWith("{") || trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // A closing brace can also belong to a nested object or the code itself.
    }
  }
  if (toolName !== "execute") return undefined;
  const code = tryExtractPartialJsonStringField(argumentsJson, "code");
  return code ? { code } : undefined;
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

  // Copy literal spans together. Only quotes and escapes need special handling.
  const boundary = /["\\]/gu;
  let result = "";
  while (i < argumentsJson.length) {
    boundary.lastIndex = i;
    if (!boundary.test(argumentsJson)) {
      return result + argumentsJson.slice(i);
    }
    const end = boundary.lastIndex - 1;
    result += argumentsJson.slice(i, end);
    i = boundary.lastIndex;
    if (argumentsJson[end] === '"' || i === argumentsJson.length) {
      return result;
    }
    const esc = argumentsJson[i]!;
    i += 1;
    if (esc === "u") {
      const hex = argumentsJson.slice(i, i + 4);
      if (/^[0-9a-fA-F]{4}$/u.test(hex)) {
        result += String.fromCodePoint(Number.parseInt(hex, 16));
        i += 4;
        continue;
      }
    }
    result += decodeJsonEscape(esc);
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
