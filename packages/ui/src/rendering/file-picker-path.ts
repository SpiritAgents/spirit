const WINDOWS_ABSOLUTE_PATTERN = /^(?:[A-Za-z]:[\\/]|\\\\)/u;

const UNIX_ABSOLUTE_PATTERN = /^\//u;

export function looksLikeAbsolutePath(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) {
    return false;
  }
  return WINDOWS_ABSOLUTE_PATTERN.test(trimmed) || UNIX_ABSOLUTE_PATTERN.test(trimmed);
}

export function normalizeAbsolutePathInput(input: string): string {
  return input.trim();
}

function normalizePickerPath(path: string): string {
  return path.replace(/\\/gu, "/").replace(/\/+$/u, "");
}

export function workspaceFileBasename(path: string): string {
  const normalized = normalizePickerPath(path);
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

export function workspaceFileDirname(path: string): string {
  const normalized = normalizePickerPath(path);
  const slash = normalized.lastIndexOf("/");
  // Keep absolute recents distinct from same-named entries at the workspace root.
  if (slash === 0 || (slash === 2 && /^[A-Za-z]:\//u.test(normalized))) {
    return normalized.slice(0, slash + 1);
  }
  return slash < 0 ? "" : normalized.slice(0, slash);
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|mdx|markdown|mdown|mkd|mkdn|mdwn)$/i.test(path);
}

/** Consistent with the @ reference menu: at most one `@` prefix. */
export function toWorkspaceFileReferenceQueryInput(trimmed: string): string {
  const normalized = trimmed.trim();
  if (!normalized) {
    return "@";
  }
  return normalized.startsWith("@") ? normalized : `@${normalized}`;
}
