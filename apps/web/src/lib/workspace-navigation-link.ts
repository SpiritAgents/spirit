export type TryHandleDesktopWorkspaceLinkOptions = {
  hostKind?: "electron" | "web";
};
export type DesktopWorkspaceLinkHandlers = {
  openUrl: (url: string) => void;
};

function normalizeHttpWorkspaceUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Route web links through declared extension handlers before falling back to the external browser. */
export function tryHandleDesktopWorkspaceLink(
  href: string,
  handlers: DesktopWorkspaceLinkHandlers,
  options?: TryHandleDesktopWorkspaceLinkOptions,
): boolean {
  if (options?.hostKind !== "electron" || href.trim().startsWith("#")) return false;
  const url = normalizeHttpWorkspaceUrl(href);
  if (!url) return false;
  handlers.openUrl(url);
  return true;
}
