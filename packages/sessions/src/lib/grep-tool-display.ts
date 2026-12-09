export type GrepRequestFields = {
  pattern?: string;
  glob?: string;
};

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
