export interface WorkspaceUrlOpenDeps {
  openExtensionLink: (request: { url: string; sourceTabId?: string }) => Promise<boolean>;
  openExternalUrl: (url: string) => Promise<unknown>;
  onRevealWorkspaceTools: () => void;
  isShellUnderlayHidden: () => boolean;
}

export type WorkspaceUrlOpenOutcome = "ignored" | "external" | "workspace-tools";

/**
 * Opens an HTTP(S) URL in the workspace browser when the app shell is active, or falls back to
 * the external browser when a full-screen overlay (OOBE / LaunchSplash) covers the shell or no
 * extension link handler claims the URL.
 */
export async function openWorkspaceUrlWithFallback(
  url: string,
  deps: WorkspaceUrlOpenDeps,
  sourceTabId?: string,
): Promise<WorkspaceUrlOpenOutcome> {
  const trimmed = url.trim();
  if (!trimmed || !URL.canParse(trimmed)) {
    return "ignored";
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "ignored";
  }
  if (deps.isShellUnderlayHidden()) {
    await deps.openExternalUrl(parsed.href);
    return "external";
  }
  const handled = await deps.openExtensionLink({ url: parsed.href, sourceTabId });
  if (handled) {
    deps.onRevealWorkspaceTools();
    return "workspace-tools";
  }
  await deps.openExternalUrl(parsed.href);
  return "external";
}
