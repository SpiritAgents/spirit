export type SpiritDesktopTabScope = "window-shared" | "workspace" | "session";
export type SpiritDesktopTabIcon =
  | { type: "spirit"; name: string }
  | { type: "file"; path: string; monochrome?: boolean }
  | { type: "image"; dataUrl: string; monochrome?: boolean };

export interface SpiritDesktopTabOpenRequest {
  preferInstanceId?: string;
  contributionId: string;
  scope?:
    | { kind: "window-shared" }
    | { kind: "workspace"; workspaceRoot?: string }
    | { kind: "session"; sessionKey?: string };
  initialParams?: unknown;
  reuse: "new" | "context" | "vacant";
  windowId?: string;
  /** Select the tab in its window. Defaults to true; false opens it in the background. */
  activate?: boolean;
}

export interface SpiritDesktopTabInstance {
  id: string;
  kind: "extension";
  extensionId: string;
  contributionId: string;
  instanceId: string;
  channelId: string;
  scope: unknown;
  initialParams?: unknown;
  tabTitle?: string;
  tabDirty?: boolean;
}

export interface SpiritDesktopTabChromePatch {
  title?: string;
  icon?: SpiritDesktopTabIcon;
  dirty?: boolean;
  /** Updates persisted initialParams without bumping navigationRevision; null clears it. */
  params?: unknown;
}

/** A live tab of this extension in any Desktop window. */
export interface SpiritDesktopTabListing extends SpiritDesktopTabInstance {
  windowId: string;
  /** Whether the tab is the selected tab of its window. */
  active: boolean;
}

export interface SpiritDesktopTabsHost {
  /** Lists this extension's tabs across all Desktop windows. */
  list(): Promise<SpiritDesktopTabListing[]>;
  open(request: SpiritDesktopTabOpenRequest): Promise<SpiritDesktopTabInstance>;
  focus(instanceId: string): Promise<void>;
  close(instanceId: string): Promise<void>;
  update(instanceId: string, patch: SpiritDesktopTabChromePatch): Promise<void>;
  emit(instanceId: string, event: string, params?: unknown): void;
}

export interface SpiritDesktopWebViewCaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SpiritDesktopWebViewNavigationPolicy = "in-place" | "same-origin";

export interface SpiritDesktopWebViewState {
  viewId: string;
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
}

/** A live web view created by one of this extension's tabs. */
export interface SpiritDesktopWebViewListing {
  viewId: string;
  contributionId: string;
  /** Tab instance that created the view. */
  instanceId: string;
  windowId: string;
  state: SpiritDesktopWebViewState;
}

export interface SpiritDesktopWebViewChange {
  kind: "attached" | "state" | "destroyed";
  view: SpiritDesktopWebViewListing;
}

export interface SpiritDesktopWebViewDownload {
  id: string;
  url: string;
  filename: string;
  /** Host-managed local path; the file is complete only when `state` is `completed`. */
  path: string;
  mimeType: string;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  receivedBytes: number;
  totalBytes: number;
  startedAtMs: number;
}

/**
 * Chrome DevTools Protocol session for one web view (`desktop-webview-debugger`). Commands are
 * limited to page-scoped domains; navigation goes through `navigate` so the URL policy applies.
 * While attached, the view keeps rendering in the background and downloads are saved to
 * host-managed storage instead of prompting.
 */
export interface SpiritDesktopWebViewDebugger {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  onEvent(listener: (method: string, params: unknown) => void): () => void;
  /** Called once when the session ends: the view was destroyed or the user's DevTools took over. */
  onDetach(listener: (reason: string) => void): () => void;
  downloads(): SpiritDesktopWebViewDownload[];
  detach(): Promise<void>;
}

export interface SpiritDesktopWebViewsHost {
  /** Lists this extension's live web views across all Desktop windows. */
  list(): Promise<SpiritDesktopWebViewListing[]>;
  onChange(listener: (change: SpiritDesktopWebViewChange) => void): () => void;
  attachDebugger(viewId: string): Promise<SpiritDesktopWebViewDebugger>;
  navigate(viewId: string, url: string): Promise<SpiritDesktopWebViewState>;
  goBack(viewId: string): Promise<SpiritDesktopWebViewState>;
  goForward(viewId: string): Promise<SpiritDesktopWebViewState>;
  reload(viewId: string): Promise<SpiritDesktopWebViewState>;
  getState(viewId: string): Promise<SpiritDesktopWebViewState>;
  capture(viewId: string, rect?: SpiritDesktopWebViewCaptureRect): Promise<string>;
  executeScript(viewId: string, code: string): Promise<unknown>;
  insertCss(viewId: string, css: string): Promise<string>;
  removeCss(viewId: string, cssKey: string): Promise<void>;
}

export interface SpiritDesktopTabPageContext {
  extensionId: string;
  contributionId: string;
  instanceId: string;
  channelId: string;
  initialParams?: unknown;
  navigationRevision?: number;
  scope: unknown;
  workspaceRoot: string;
  workspace: { isRepository: boolean; branch: string };
  authorizationConfigured?: boolean;
  sessionKey: string;
  visible: boolean;
  locale: string;
  dir?: "ltr" | "rtl";
  theme: {
    htmlClassName: string;
    htmlStyle: string;
    cssText: string;
    useTranslucency?: boolean;
  };
}

export interface SpiritDesktopViewPageContext {
  extensionId: string;
  contributionId: string;
  instanceId: string;
  channelId: string;
  params?: unknown;
  visible: boolean;
  locale: string;
  dir?: "ltr" | "rtl";
  theme: SpiritDesktopTabPageContext["theme"];
}

/** Common document bridge; bundle application dependencies with the extension page. */
export interface SpiritDesktopPageApi<TContext = SpiritDesktopTabPageContext> {
  ready(): Promise<TContext>;
  /** Call after the application has committed its first render. */
  mounted(): void;
  fail(error: unknown): void;
  openExternal(url: string): Promise<void>;
  openExtensionDetails(): Promise<void>;
  /** Inserts a chip into the owning conversation; never sends a message. Tabs only. */
  addAttachment(attachment: SpiritComposerAttachment): Promise<void>;
  request(method: string, params?: unknown): Promise<unknown>;
  onEvent(listener: (event: { event: string; params?: unknown }) => void): () => void;
  onContextChange(listener: (context: TContext) => void): () => void;
}

export type SpiritComposerAttachment =
  | {
      kind: "prDiff";
      prUrl: string;
      filename: string;
      lineStart: number;
      lineEnd: number;
      diffText: string;
      status: "open" | "closed" | "merged" | "draft";
    }
  | {
      kind: "fileSnippet";
      filePath: string;
      lineStart: number;
      lineEnd: number;
      selectedText: string;
    }
  | {
      kind: "terminalSnippet";
      terminalName: string;
      lineStart: number;
      lineEnd: number;
      selectedText: string;
    }
  | {
      kind: "browserElement";
      tagName: string;
      outerHtml: string;
      screenshotDataUrl: string;
      pageUrl: string;
    };

export interface SpiritDesktopTabPageApi extends SpiritDesktopPageApi {
  setChrome(patch: SpiritDesktopTabChromePatch): void;
}

export interface SpiritDesktopViewPageApi extends SpiritDesktopPageApi<SpiritDesktopViewPageContext> {
  close(result?: unknown): void;
}

export interface SpiritDesktopWebViewPageApi {
  viewId: string;
  navigate(url: string): Promise<SpiritDesktopWebViewState>;
  goBack(): Promise<SpiritDesktopWebViewState>;
  goForward(): Promise<SpiritDesktopWebViewState>;
  reload(): Promise<SpiritDesktopWebViewState>;
  getState(): Promise<SpiritDesktopWebViewState>;
  capture(rect?: SpiritDesktopWebViewCaptureRect): Promise<string>;
  executeScript(code: string): Promise<unknown>;
  insertCss(css: string): Promise<string>;
  removeCss(cssKey: string): Promise<void>;
  openDevTools(region: Element): Promise<void>;
  closeDevTools(): Promise<void>;
  setInteractive(interactive: boolean): void;
  destroy(): Promise<void>;
  onEvent(listener: (state: SpiritDesktopWebViewState) => void): () => void;
  onNewWindow(listener: (url: string) => void): () => void;
  onDevToolsToggle(listener: () => void): () => void;
}

export interface SpiritDesktopWebViewsPageApi {
  create(
    region: Element,
    options?: {
      url?: string;
      partition?: string;
      navigationPolicy?: SpiritDesktopWebViewNavigationPolicy;
    },
  ): Promise<SpiritDesktopWebViewPageApi>;
}

export interface SpiritDesktopViewSession {
  readonly requestId: string;
  readonly result: Promise<unknown>;
  update(params: unknown): void;
  close(result?: unknown): void;
}

export interface SpiritDesktopViewHost {
  open(viewId: string, params?: unknown): Promise<SpiritDesktopViewSession>;
}

export interface SpiritDesktopAutomationTriggerHost {
  update(
    contributionId: string,
    patch: { name?: string; icon?: SpiritDesktopTabIcon },
  ): Promise<void>;
}

export interface SpiritExtensionProductInfo {
  readonly name: string;
}

/** An existing workspace directory known to Spirit (excluding the home / no-workspace root). */
export interface SpiritWorkspaceEntry {
  /** Canonical absolute directory path of an existing workspace root. */
  path: string;
  /** Display label for the workspace (directory basename). */
  label: string;
}

export interface SpiritHostWorkspaces {
  /** Lists existing workspaces known to Spirit. Requires the `"workspaces"` capability. */
  list(): Promise<SpiritWorkspaceEntry[]>;
  /** Subscribes to changes in the workspace list; returns an unsubscribe callback. Requires the `"workspaces"` capability. */
  onChange(listener: (workspaces: SpiritWorkspaceEntry[]) => void): () => void;
}

export type SpiritSessionKind =
  | "default"
  | "subagent"
  | "dream-collector"
  | "automation"
  | "side-chat";

export type SpiritWorkspaceTarget = { kind: "workspace"; workspaceRoot: string } | { kind: "none" };

export interface SpiritSessionInfo {
  sessionId: string;
  sessionKind: SpiritSessionKind;
  /** Effective workspace root (user home directory when `workspaceBinding === "none"`). */
  workspaceRoot: string;
  workspaceBinding: "workspace" | "none";
  workLocation: "local" | "worktree";
  worktreePath?: string;
  worktreeBranch?: string;
}

export interface SpiritMoveSessionWorkspaceResult {
  /** True when the session was already in the requested target workspace and no change occurred. */
  unchanged: boolean;
  previousWorkspaceRoot: string;
  previousWorkspaceBinding: "workspace" | "none";
  session: SpiritSessionInfo;
  /** True when the target workspace had untrusted hooks or workspace MCPs that the user denied. */
  untrustedCapabilitiesSkipped?: boolean;
}

export interface SpiritHostSessions {
  /** Returns live session metadata by ID, or `undefined` when not found. Requires the `"sessions"` capability. */
  get(sessionId: string): Promise<SpiritSessionInfo | undefined>;
  /** Moves a live session to another existing workspace or to no-workspace. Requires the `"sessions"` capability. */
  moveWorkspace(
    sessionId: string,
    target: SpiritWorkspaceTarget,
  ): Promise<SpiritMoveSessionWorkspaceResult>;
}

export interface SpiritDesktopActionHost {
  ui: SpiritDesktopViewHost;
  tabs: SpiritDesktopTabsHost;
  webViews: SpiritDesktopWebViewsHost;
  openExternal(url: string): Promise<void>;
  automationTriggers: SpiritDesktopAutomationTriggerHost;
  workspaces: SpiritHostWorkspaces;
  sessions: SpiritHostSessions;
}

export type SpiritContributionPointMode = "list" | "declarative";

export type SpiritContributionPointIcon =
  | { type: "spirit"; name: string }
  | { type: "file"; path: string; monochrome?: boolean }
  | { type: "image"; dataUrl: string; monochrome?: boolean };

export interface SpiritContributionPointDefinition {
  readonly id: string;
  readonly mode: SpiritContributionPointMode;
  readonly displayName: string;
  readonly description?: string;
  readonly icon?: SpiritContributionPointIcon;
  readonly ownerExtensionId: string;
  readonly ownerExtensionName: string;
}

export interface SpiritContributionPointEntry<T = unknown> {
  readonly extensionId: string;
  readonly extensionName: string;
  readonly value: T;
}

export interface SpiritContributionPointsRegistry {
  list<T = unknown>(pointId: string): readonly SpiritContributionPointEntry<T>[];
  onDidChange<T = unknown>(
    pointId: string,
    listener: (entries: readonly SpiritContributionPointEntry<T>[]) => void,
  ): () => void;
  getDefinition(pointId: string): SpiritContributionPointDefinition | undefined;
  listDefinitions(): readonly SpiritContributionPointDefinition[];
}

/** Accessor for versioned runtime APIs declared under `manifest.consumes`. */
export interface SpiritExtensionApis {
  /**
   * Synchronously returns the resolved exported API declared in `manifest.consumes`,
   * or `undefined` when an optional dependency is absent.
   * Throws if `apiId` is not declared in `manifest.consumes`.
   */
  get<T = unknown>(apiId: string): T | undefined;
  /**
   * Resolves a declared `manifest.consumes` API on demand, activating a compatible
   * enabled provider if needed (for example, an optional provider enabled later).
   * Throws if `apiId` is not declared in `manifest.consumes`.
   */
  resolve<T = unknown>(apiId: string): Promise<T | undefined>;
  /**
   * Returns the resolved provider's exported semver version for a declared
   * `manifest.consumes` API, or `undefined` when an optional dependency is absent.
   * Throws if `apiId` is not declared in `manifest.consumes`.
   */
  getVersion(apiId: string): string | undefined;
}

export interface SpiritExtensionContext {
  extension: {
    id: string;
    name: string;
    version: string;
    directoryPath: string;
    manifestPath: string;
    main: string;
  };
  /** Host product branding info (for example `product.name === "Spirit"`). */
  product: SpiritExtensionProductInfo;
  /** Current resolved BCP 47 UI locale (for example `"en-US"`, `"zh-Hans-CN"`). */
  readonly locale: string;
  host: SpiritDesktopActionHost;
  /** Live registry of self-registered extension contribution points and enabled contributors. */
  contributionPoints: SpiritContributionPointsRegistry;
  /** Versioned APIs exposed by other extensions and declared under `manifest.consumes`. */
  apis: SpiritExtensionApis;
  /** Aborted when this activated extension is disabled, removed, or replaced. */
  signal: AbortSignal;
  log(message: string): void;
  settings: {
    get(key: string): Promise<string | number | boolean | null | undefined>;
    getAll(): Promise<Record<string, string | number | boolean | null>>;
    set(key: string, value: string | number | boolean | null): Promise<void>;
    setAll(
      values: Record<string, string | number | boolean | null>,
    ): Promise<Record<string, string | number | boolean | null>>;
  };
  secrets: {
    get(key: string): Promise<string | undefined>;
    has(key: string): Promise<boolean>;
    set(key: string, value: string): Promise<void>;
    /** Atomically reads and writes a declared Secret across extension-host processes. */
    update(
      key: string,
      updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
    ): Promise<string | undefined>;
    delete(key: string): Promise<void>;
  };
}

export interface SpiritDesktopActionContext extends SpiritExtensionContext {
  actionId: string;
  params?: unknown;
}

export interface SpiritDesktopPageRequestContext extends SpiritExtensionContext {
  contributionId: string;
  instanceId: string;
  method: string;
  params?: unknown;
  /** Resolved by the host from the live page, never supplied by the iframe. */
  context: { workspaceRoot: string; sessionKey: string; branch: string };
}

export interface SpiritDesktopOpenLinkContext extends SpiritExtensionContext {
  actionId: string;
  url: string;
  sourceTabId?: string;
}

/** One JSON-RPC message between Spirit and an extension-hosted MCP server. */
export type SpiritMcpJsonRpcMessage = Record<string, unknown> & { jsonrpc: "2.0" };

/**
 * Transport handed to an extension-hosted MCP server, shaped like the MCP SDK `Transport`, so an
 * SDK `McpServer` connects to it directly. Spirit opens one transport per MCP client connection.
 */
export interface SpiritMcpServerTransport {
  start(): Promise<void>;
  send(message: SpiritMcpJsonRpcMessage): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: SpiritMcpJsonRpcMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

export interface SpiritExtensionMcpServer {
  connect(transport: SpiritMcpServerTransport): Promise<void>;
  close(): Promise<void>;
}

export interface SpiritExtensionMcpServerContext {
  host: SpiritDesktopActionHost;
  /** Host product branding info (for example `product.name === "Spirit"`). */
  product: SpiritExtensionProductInfo;
  /** Current resolved BCP 47 UI locale (always reflects the latest host locale). */
  readonly locale: string;
  /** Aborted when this activated extension is disabled, removed, or replaced. */
  signal: AbortSignal;
}

/**
 * Exported from `activate` as `mcpServers[name]` for each `contributes.mcp` entry whose
 * transport is `extension`. Called once per MCP client connection. `host` is not bound to a
 * window, so Desktop tab APIs default to the focused window.
 */
export type SpiritExtensionMcpServerFactory = (
  context: SpiritExtensionMcpServerContext,
) => SpiritExtensionMcpServer;

export interface SpiritDesktopWindowBridge {
  page: SpiritDesktopPageApi;
  view?: SpiritDesktopViewPageApi;
  tab?: SpiritDesktopTabPageApi;
  webViews?: SpiritDesktopWebViewsPageApi;
}
