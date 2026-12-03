import type { WebPreferences } from "electron";

/**
 * Partitions the renderer's extension web view bridge assigns (`useExtensionWebViewBridge`):
 * persistent per-extension partitions, and in-memory per-view ones for pages and DevTools.
 * None of them is the default session the Spirit renderer itself uses.
 */
const EXTENSION_WEBVIEW_PARTITION =
  /^(?:persist:spirit-ext-[A-Za-z0-9._-]+|extension-webview-[A-Za-z0-9._-]+)$/u;

/**
 * Gates every <webview> the Spirit renderer attaches. The renderer controls the tag's attributes,
 * so a compromised renderer could otherwise ask for a preload, Node.js, or a disabled sandbox.
 * Only the bridge's shape is accepted: an about:blank start (the main process navigates it after
 * attach) in an extension partition, with the guest's preferences pinned to the hardened set.
 * Returns false when the webview must not attach.
 */
export function applyWebviewAttachPolicy(
  webPreferences: WebPreferences & { preloadURL?: string },
  params: Record<string, string>,
): boolean {
  if (params.src !== "about:blank" || !EXTENSION_WEBVIEW_PARTITION.test(params.partition ?? "")) {
    return false;
  }
  delete webPreferences.preload;
  delete webPreferences.preloadURL;
  delete webPreferences.enableBlinkFeatures;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.nodeIntegrationInWorker = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.experimentalFeatures = false;
  webPreferences.webviewTag = false;
  return true;
}
