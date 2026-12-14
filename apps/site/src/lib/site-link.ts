const STATIC_FILE_EXTENSION_RE = /\.[a-z0-9]+$/i;

/**
 * Returns true when `href` targets an internal Next.js App Router page (same-origin,
 * non-external, non-static-file path) and should use `next/link` for client-side navigation.
 */
export function isInternalNextRouteHref(href: string, external?: boolean): boolean {
  if (external || !href.startsWith("/") || href.startsWith("//")) {
    return false;
  }
  const pathname = href.split(/[?#]/, 1)[0] ?? "";
  const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  return !STATIC_FILE_EXTENSION_RE.test(lastSegment);
}
