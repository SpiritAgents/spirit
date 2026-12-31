import { looksLikeAbsolutePath, normalizeAbsolutePathInput } from "./file-picker-path.js";

export function parseMarkdownImageSrcSet(
  srcSet: string,
): Array<{ src: string; descriptor: string }> {
  const candidates: Array<{ src: string; descriptor: string }> = [];
  let remaining = srcSet;
  while (remaining) {
    remaining = remaining.replace(/^[\t\n\f\r ,]+/u, "");
    const token = /^[^\t\n\f\r ]+/u.exec(remaining)?.[0];
    if (!token) {
      break;
    }
    remaining = remaining.slice(token.length);
    let src = token;
    let descriptor = "";
    if (src.endsWith(",")) {
      src = src.replace(/,+$/u, "");
    } else {
      const separator = remaining.indexOf(",");
      descriptor = (separator < 0 ? remaining : remaining.slice(0, separator)).trim();
      remaining = separator < 0 ? "" : remaining.slice(separator + 1);
    }
    if (/^(?:[1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?x)?$/u.test(descriptor)) {
      candidates.push({ src, descriptor });
    }
  }
  return candidates;
}

/** Raw host paths are not URLs. A drive letter must be followed by a single separator. */
export function isLocalFilePath(value: string): boolean {
  const path = value.trim();
  // Markdown can collapse a leading UNC pair into a single backslash.
  if (!path || /\p{Cc}/u.test(value) || /^(?:\\|\/[\\/])/u.test(path)) return false;
  return !/^[a-z][a-z\d+.-]*:/iu.test(path) || /^[a-z]:[\\/](?![\\/])/iu.test(path);
}

/** Decode only Markdown sources, never filesystem paths supplied by the host. */
export function decodeMarkdownMediaPath(src: string): string | null {
  if (!isLocalFilePath(src)) return null;
  try {
    const decoded = decodeURIComponent(src.trim());
    return isLocalFilePath(decoded) ? decoded.trim() : null;
  } catch {
    return null;
  }
}

export function resolveMarkdownLocalImageFilePath(src: string, baseDir?: string): string | null {
  const path = decodeMarkdownMediaPath(src);
  return path ? resolveLocalFilePath(path, baseDir) : null;
}

/** Resolve an already decoded path. Link callers must separately enforce workspace containment. */
export function resolveLocalFilePath(path: string, baseDir?: string): string | null {
  if (!isLocalFilePath(path)) return null;
  if (looksLikeAbsolutePath(path)) return normalizeAbsolutePathInput(path);
  const base = baseDir?.trim();
  if (!base || !isLocalFilePath(base) || !looksLikeAbsolutePath(base)) return null;
  return resolveRelativeAgainstBase(base, path.trim());
}

/** Parent directory of an absolute path (browser-safe; keeps drive / UNC style). */
export function dirnameLocalPath(absolutePath: string): string {
  const trimmed = absolutePath.trim();
  if (!trimmed) {
    return "";
  }
  const useBackslash = /\\/u.test(trimmed);
  const normalized = trimmed.replace(/\\/gu, "/").replace(/\/+$/u, "");
  const windowsDriveOnly = /^[A-Za-z]:$/u.exec(normalized);
  if (windowsDriveOnly) {
    return useBackslash ? `${normalized}\\` : `${normalized}/`;
  }
  const slash = normalized.lastIndexOf("/");
  if (slash === 0) {
    return "/";
  }
  if (slash < 0) {
    return useBackslash ? normalized.replace(/\//gu, "\\") : normalized || "/";
  }
  const dir = normalized.slice(0, slash);
  if (/^[A-Za-z]:$/u.test(dir)) {
    return useBackslash ? `${dir}\\` : `${dir}/`;
  }
  return useBackslash ? dir.replace(/\//gu, "\\") : dir || "/";
}

function resolveRelativeAgainstBase(baseDir: string, relativePath: string): string {
  const drive = /^[A-Za-z]:/u.exec(baseDir)?.[0] ?? "";
  const separator = drive && baseDir.includes("\\") ? "\\" : "/";
  const parts: string[] = [];
  for (const segment of [baseDir.slice(drive.length), relativePath].join("/").split(/[\\/]/u)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return drive + separator + parts.join(separator);
}
