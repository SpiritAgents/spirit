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

export interface SpiritDesktopActionHost {
  ui: SpiritDesktopViewHost;
  tabs: SpiritDesktopTabsHost;
  webViews: SpiritDesktopWebViewsHost;
  openExternal(url: string): Promise<void>;
  automationTriggers: SpiritDesktopAutomationTriggerHost;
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
  host: SpiritDesktopActionHost;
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

/**
 * Exported from `activate` as `mcpServers[name]` for each `contributes.mcp` entry whose
 * transport is `extension`. Called once per MCP client connection. `host` is not bound to a
 * window, so Desktop tab APIs default to the focused window.
 */
export type SpiritExtensionMcpServerFactory = (context: {
  host: SpiritDesktopActionHost;
}) => SpiritExtensionMcpServer;

export interface SpiritDesktopWindowBridge {
  page: SpiritDesktopPageApi;
  view?: SpiritDesktopViewPageApi;
  tab?: SpiritDesktopTabPageApi;
  webViews?: SpiritDesktopWebViewsPageApi;
}

export function getSpiritBridge<TBridge = SpiritDesktopWindowBridge>(
  target: unknown = globalThis,
): TBridge {
  if (typeof target !== "object" || target === null || !("spirit" in target)) {
    throw new Error("Spirit desktop bridge (window.spirit) is not available.");
  }
  const bridge = (target as { spirit?: unknown }).spirit;
  if (typeof bridge !== "object" || bridge === null) {
    throw new Error("Spirit desktop bridge (window.spirit) is not available.");
  }
  return bridge as TBridge;
}

export function getSpiritViewBridge(target?: unknown): SpiritDesktopViewPageApi {
  const bridge = getSpiritBridge(target);
  if (!bridge.view) {
    throw new Error("Spirit desktop view bridge (window.spirit.view) is not available.");
  }
  return bridge.view;
}

export function getSpiritTabBridge(target?: unknown): {
  tab: SpiritDesktopTabPageApi;
  webViews?: SpiritDesktopWebViewsPageApi;
} {
  const bridge = getSpiritBridge(target);
  if (!bridge.tab) {
    throw new Error("Spirit desktop tab bridge (window.spirit.tab) is not available.");
  }
  return {
    tab: bridge.tab,
    ...(bridge.webViews ? { webViews: bridge.webViews } : {}),
  };
}

export type PageI18nResources = Record<string, Record<string, string | Record<string, unknown>>>;

export interface PageI18nInstance {
  language: string;
  use(plugin: unknown): unknown;
  init(options: {
    resources: PageI18nResources;
    lng: string;
    fallbackLng: string;
    interpolation: { escapeValue: boolean };
  }): Promise<unknown>;
  changeLanguage(lng: string): Promise<unknown>;
}

export interface CreatePageI18nOptions<TInstance extends PageI18nInstance = PageI18nInstance> {
  instance: TInstance;
  resources: PageI18nResources;
  locale: string;
  fallbackLocale?: string;
  plugins?: readonly unknown[];
}

export async function createPageI18n<TInstance extends PageI18nInstance>(
  options: CreatePageI18nOptions<TInstance>,
): Promise<TInstance> {
  const { instance } = options;
  for (const plugin of options.plugins ?? []) {
    instance.use(plugin);
  }
  await instance.init({
    resources: options.resources,
    lng: options.locale,
    fallbackLng: options.fallbackLocale ?? "en-US",
    interpolation: { escapeValue: false },
  });
  return instance;
}

export interface SubscribePageContextOptions {
  /** Optional synchronous flush adapter (such as `flushSync` from `react-dom`). */
  flush?: (callback: () => void) => void;
}

export function subscribePageContext<TContext extends { locale: string }>(
  api: { onContextChange(listener: (context: TContext) => void): () => void },
  i18n: Pick<PageI18nInstance, "language" | "changeLanguage">,
  onContext: (context: TContext) => void,
  options: SubscribePageContextOptions = {},
): () => void {
  let registering = true;
  let unsubscribe: () => void;
  try {
    unsubscribe = api.onContextChange((context) => {
      const apply = () => {
        onContext(context);
        if (i18n.language !== context.locale) {
          void i18n.changeLanguage(context.locale);
        }
      };
      if (registering || !options.flush) {
        apply();
        return;
      }
      options.flush(apply);
    });
  } finally {
    registering = false;
  }
  return unsubscribe;
}

export type OAuthAuthorizationState =
  | { phase: "loading" }
  | { phase: "waiting"; authorizationUrl: string }
  | { phase: "connected"; accountLabel?: string }
  | { phase: "error"; message: string; canDisconnect?: boolean };

export interface OAuthAuthorizationViewModel {
  phase: OAuthAuthorizationState["phase"];
  authorizationUrl?: string;
  accountLabel?: string;
  errorMessage?: string;
  canDisconnect: boolean;
}

export function deriveOAuthAuthorizationViewModel(
  state: OAuthAuthorizationState,
  externalError?: string,
): OAuthAuthorizationViewModel {
  const errorMessage = state.phase === "error" ? state.message : externalError;
  const canDisconnect =
    state.phase === "connected" || (state.phase === "error" && state.canDisconnect === true);
  return {
    phase: state.phase,
    ...(state.phase === "waiting" ? { authorizationUrl: state.authorizationUrl } : {}),
    ...(state.phase === "connected" && state.accountLabel
      ? { accountLabel: state.accountLabel }
      : {}),
    ...(errorMessage ? { errorMessage } : {}),
    canDisconnect,
  };
}
