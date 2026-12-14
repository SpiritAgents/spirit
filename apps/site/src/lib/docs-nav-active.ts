const EXTERNAL_URL_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/u;

export function normalizeDocsPath(value: string | null | undefined): string {
  if (!value) return "";
  const withoutHash = value.split("#", 1)[0] ?? "";
  const withoutQuery = withoutHash.split("?", 1)[0] ?? "";
  if (!withoutQuery) return "";
  const trimmed = withoutQuery.replace(/\/+$/u, "");
  return trimmed === "" ? "/" : trimmed;
}

export function isSameDocsPath(pathname: string | null | undefined, url: string): boolean {
  if (!pathname || !url || EXTERNAL_URL_RE.test(url)) return false;
  const left = normalizeDocsPath(pathname);
  const right = normalizeDocsPath(url);
  return left !== "" && left === right;
}

export function isDocsPathUnder(pathname: string | null | undefined, url: string): boolean {
  if (!pathname || !url || EXTERNAL_URL_RE.test(url)) return false;
  const current = normalizeDocsPath(pathname);
  const root = normalizeDocsPath(url);
  if (!current || !root) return false;
  if (root === "/") return current.startsWith("/");
  return current === root || current.startsWith(`${root}/`);
}
