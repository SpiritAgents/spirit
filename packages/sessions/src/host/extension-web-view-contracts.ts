import type {
  DesktopExtensionWebViewCaptureRect,
  DesktopExtensionWebViewState,
} from "@spiritagent/api/types";

export interface DesktopExtensionWebViewListing {
  viewId: string;
  contributionId: string;
  instanceId: string;
  windowId: string;
  state: DesktopExtensionWebViewState;
}

export interface DesktopExtensionWebViewChange {
  kind: "attached" | "state" | "destroyed";
  view: DesktopExtensionWebViewListing;
}

export interface DesktopExtensionWebViewDownload {
  id: string;
  url: string;
  filename: string;
  path: string;
  mimeType: string;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  receivedBytes: number;
  totalBytes: number;
  startedAtMs: number;
}

/** Page-scoped CDP session handle; see `desktop-webview-debugger`. */
export interface DesktopExtensionWebViewDebugger {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  onEvent(listener: (method: string, params: unknown) => void): () => void;
  onDetach(listener: (reason: string) => void): () => void;
  downloads(): DesktopExtensionWebViewDownload[];
  detach(): Promise<void>;
}

export interface DesktopExtensionWebViews {
  list(): Promise<DesktopExtensionWebViewListing[]>;
  onChange(listener: (change: DesktopExtensionWebViewChange) => void): () => void;
  attachDebugger(viewId: string): Promise<DesktopExtensionWebViewDebugger>;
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
