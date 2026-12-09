export function createAutomationTitleFromLazyArguments(
  args: Record<string, unknown> | undefined,
): string | undefined {
  const explicitTitle = typeof args?.title === "string" ? args.title.trim() : "";
  if (explicitTitle) {
    return explicitTitle;
  }
  const overview = typeof args?.overview === "string" ? args.overview.trim() : "";
  if (!overview) {
    return undefined;
  }
  const firstLine = overview.split(/\r?\n/u)[0]?.trim() ?? "";
  if (!firstLine) {
    return undefined;
  }
  return [...firstLine].length > 80 ? [...firstLine].slice(0, 80).join("") : firstLine;
}
