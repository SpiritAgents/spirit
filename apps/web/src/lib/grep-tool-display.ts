import { parseToolArgsExcerpt } from "./tool-args-excerpt.js";

export type GrepRequestFields = {
  pattern?: string;
  glob?: string;
};

export function parseGrepRequestFromArgsExcerpt(
  argsExcerpt: string | undefined,
): GrepRequestFields | undefined {
  const parsed = parseToolArgsExcerpt(argsExcerpt);
  if (!parsed) {
    return undefined;
  }
  return {
    pattern: typeof parsed.pattern === "string" ? parsed.pattern : undefined,
    glob: typeof parsed.glob === "string" ? parsed.glob : undefined,
  };
}

export function grepToolHeadlineDetail(
  request: GrepRequestFields,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string | undefined {
  const pattern = request.pattern?.trim() ?? "";
  const glob = request.glob?.trim() ?? "";
  if (pattern && glob) {
    return t("tool.searchQueryInGlob", { query: pattern, glob });
  }
  return pattern || glob || undefined;
}
