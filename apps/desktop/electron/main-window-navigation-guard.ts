import { isTrustedRendererUrl, type TrustedRendererUrlOptions } from "./ipc-sender-guard.js";

export interface MainWindowNavigationPolicyOptions extends TrustedRendererUrlOptions {
  crashFeedbackUrl?: string;
}

export interface MainWindowNavigationGuardOptions {
  devServerUrl?: string;
  rendererDistDir: () => string;
  getCrashFeedbackUrl?: () => string | undefined;
}

export interface MainWindowNavigationEventLike {
  url?: string;
  isMainFrame?: boolean;
  defaultPrevented?: boolean;
  preventDefault: () => void;
}

export interface MainWindowNavigationWebContentsLike {
  on(
    event: "will-navigate",
    listener: (details: MainWindowNavigationEventLike, url?: string) => void,
  ): unknown;
  on(
    event: "will-redirect",
    listener: (details: MainWindowNavigationEventLike, url?: string) => void,
  ): unknown;
}

export function shouldBlockMainWindowNavigation(
  url: string,
  options: MainWindowNavigationPolicyOptions,
): boolean {
  if (options.crashFeedbackUrl && url === options.crashFeedbackUrl) {
    return false;
  }
  return !isTrustedRendererUrl(url, options);
}

function resolveNavigationUrl(details: MainWindowNavigationEventLike, legacyUrl?: string): string {
  if (typeof details.url === "string") {
    return details.url;
  }
  return typeof legacyUrl === "string" ? legacyUrl : "";
}

/**
 * Prevents the main BrowserWindow from navigating or redirecting its top-level frame
 * to any untrusted URL (e.g. a dropped file:// or external https:// link), which would
 * destroy the renderer session, tear down PTYs/webviews, and fail IPC sender checks.
 */
export function attachMainWindowNavigationGuard(
  webContents: MainWindowNavigationWebContentsLike,
  options: MainWindowNavigationGuardOptions,
  logger: Pick<Console, "warn"> = console,
): void {
  webContents.on("will-navigate", (details, legacyUrl) => {
    if (details.defaultPrevented) {
      return;
    }
    const url = resolveNavigationUrl(details, legacyUrl);
    if (
      shouldBlockMainWindowNavigation(url, {
        devServerUrl: options.devServerUrl,
        rendererDistDir: options.rendererDistDir(),
        crashFeedbackUrl: options.getCrashFeedbackUrl?.(),
      })
    ) {
      details.preventDefault();
      logger.warn("[spirit-desktop] blocked untrusted main-window navigation", { url });
    }
  });

  webContents.on("will-redirect", (details, legacyUrl) => {
    if (details.defaultPrevented || details.isMainFrame === false) {
      return;
    }
    const url = resolveNavigationUrl(details, legacyUrl);
    if (
      !isTrustedRendererUrl(url, {
        devServerUrl: options.devServerUrl,
        rendererDistDir: options.rendererDistDir(),
      })
    ) {
      details.preventDefault();
      logger.warn("[spirit-desktop] blocked untrusted main-window redirect", { url });
    }
  });
}
