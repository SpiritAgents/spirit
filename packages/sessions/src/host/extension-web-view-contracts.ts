import type { DesktopExtensionWebViewCaptureRect, DesktopExtensionWebViewState } from "../types.js";

export interface DesktopExtensionWebViews {
  navigate(viewId: string, url: string): Promise<DesktopExtensionWebViewState>;
  goBack(viewId: string): Promise<DesktopExtensionWebViewState>;
  goForward(viewId: string): Promise<DesktopExtensionWebViewState>;
  reload(viewId: string): Promise<DesktopExtensionWebViewState>;
  getState(viewId: string): Promise<DesktopExtensionWebViewState>;
  capture(viewId: string, rect?: DesktopExtensionWebViewCaptureRect): Promise<string>;
  executeScript(viewId: string, code: string): Promise<unknown>;
  insertCss(viewId: string, css: string): Promise<string>;
  removeCss(viewId: string, cssKey: string): Promise<void>;
}

export interface DesktopExtensionWebViewOwner {
  extensionId: string;
  contributionId: string;
  instanceId: string;
  channelId: string;
  capabilities: ReadonlySet<string>;
}
