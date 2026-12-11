import { parseToolArgsExcerpt } from "./tool-args-excerpt.js";

/**
 * The lazy tool_call request rides in argsExcerpt as pretty-printed JSON
 * (`{provider, server, tool, arguments}`). The MCP expanded body shows the model's `arguments`
 * payload as its Input; everything else (built-in providers, truncated excerpts, missing
 * arguments) returns undefined and the card keeps the generic body.
 */
export function resolveLazyMcpToolCallInputJson(
  argsExcerpt: string | undefined,
): string | undefined {
  const record = parseToolArgsExcerpt(argsExcerpt);
  if (!record || record.provider !== "mcp" || !("arguments" in record)) {
    return undefined;
  }
  return JSON.stringify(record.arguments, null, 2);
}
