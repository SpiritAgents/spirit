export function workspaceFileBasename(relativePath: string): string {
  const normalized = relativePath.replace(/\/+$/u, "");
  const segments = normalized.split("/");
  return segments[segments.length - 1] || normalized;
}
