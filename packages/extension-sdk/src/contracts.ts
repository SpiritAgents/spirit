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

export interface SpiritModelRef {
  providerId: string;
  name: string;
}

export type SpiritModelEffort =
  | "default"
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

/** Provider-neutral display data suitable for the shared model picker. */
export interface SpiritPageModels {
  activeModel: SpiritModelRef;
  pickerModelsLoaded: boolean;
  pickerModels: {
    providerId: string;
    ref: SpiritModelRef;
    name: string;
    displayName?: string;
    effort?: SpiritModelEffort;
    modelCapabilities?: readonly {
      id: string;
      displayName: string;
      description: string;
    }[];
    profile?: {
      displayName?: string;
      description?: string;
      capabilities?: readonly string[];
      contextLength?: number;
      outputLimit?: number;
      effort?: { values: readonly SpiritModelEffort[]; default?: SpiritModelEffort };
    };
  }[];
  pickerProviders: {
    id: string;
    label?: string;
    displayName?: string;
    iconDataUrl?: string;
    iconMonochrome?: boolean;
    status?: "ready" | "unavailable";
  }[];
  pickerProviderCatalog: {
    id: string;
    label: string;
    featured?: boolean;
    iconDataUrl?: string;
    iconMonochrome?: boolean;
  }[];
}

/** Context for a main surface declared in `contributes.ui.pages`. */
export interface SpiritDesktopSidebarPageContext extends Omit<
  SpiritDesktopViewPageContext,
  "params"
> {
  /** The page's own location in host history. The empty string is the root. */
  route: string;
  /** Present with the "workspaces" capability. */
  workspaces?: {
    workspaceRoot: string;
    workspaceBinding: "project" | "none";
    userHomeDirectory: string;
    availableWorkspaces: SpiritWorkspaceEntry[];
    canAdd: boolean;
  };
  /** Present with the "models" capability. Does not include credentials or provider configuration. */
  models?: SpiritPageModels;
  /** Present with the "sessions" capability. */
  session?: { approvalLevel: "default" | "bypass-approval" };
}

/** Temporary permission to draw across the current Spirit window in the same sandbox. */
export interface SpiritWindowOverlay {
  /** Aborted on release or host revocation. Remove any overlay UI on abort. */
  readonly signal: AbortSignal;
  /** Release after the exit animation. Repeated calls only affect this grant. */
  release(): Promise<void>;
}

/** Common document bridge; bundle application dependencies with the extension page. */
export interface SpiritDesktopPageApi<TContext = SpiritDesktopTabPageContext> {
  ready(): Promise<TContext>;
  /** Call after the application has committed its first render. */
  mounted(): void;
  /**
   * Request exclusive use of the host window from a focused, visible Page, Tab or View
   * during a user gesture. Await the grant before rendering. Returns null if denied.
   */
  requestWindowOverlay(): Promise<SpiritWindowOverlay | null>;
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

export interface SpiritDesktopSidebarPageApi extends SpiritDesktopPageApi<SpiritDesktopSidebarPageContext> {
  /** Push a route into host navigation history, or replace the current entry. */
  navigate(route: string, options?: { replace?: boolean }): Promise<void>;
  /** Remove a deleted route from this page's history, returning to the root if necessary. */
  forgetRoute(route: string): Promise<void>;
  /** Start an unsent draft in a new thread. Requires "sessions". */
  newThread(composerSeed: string): Promise<void>;
  /** Open a conversation by its session ID. Requires "sessions". */
  openSession(sessionId: string): Promise<void>;
  /** Open the native folder chooser when workspaces.canAdd is true. Requires "workspaces". */
  addWorkspace(): Promise<void>;
  /** Open a marketplace entry. Defaults to this extension. */
  openExtensionDetails(extensionId?: string): Promise<void>;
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

export interface SpiritModelOptions {
  effort?: SpiritModelEffort;
  thinkingEnabled?: boolean;
  serviceTier?: string;
  mode?: string;
}

/** A snapshot of the effective model, including user profile overrides. */
export interface SpiritCatalogModel {
  id: string;
  ref: SpiritModelRef;
  providerDisplayName: string;
  preferences: SpiritModelOptions;
  operations?: readonly {
    id: string;
    displayName: string;
    description: string;
    /** jsPath is available only for a tool bound to this capability in the calling session. */
    tool: { server: string; name: string; jsPath?: string };
    output: "image" | "video";
    optionsSchema?: {
      type: "object";
      properties?: Readonly<
        Record<
          string,
          {
            type: string;
            enum?: readonly (string | number | boolean | null)[];
            default?: unknown;
            minLength?: number;
            maxLength?: number;
            minimum?: number;
            maximum?: number;
            pattern?: string;
            format?: string;
          }
        >
      >;
      required?: readonly string[];
      additionalProperties?: boolean;
    };
    referenceImages?: { argument: string; maxItems: number };
  }[];
  profile:
    | {
        name: string;
        source: "catalog" | "user" | "described";
        displayName?: string;
        description?: string;
        capabilities: readonly string[];
        contextLength?: number;
        outputLimit?: number;
        effort?: { values: readonly SpiritModelEffort[]; default?: SpiritModelEffort };
        thinking?:
          | { always: true }
          | {
              switchable: true;
              defaultState?: "on" | "off";
              blockedEfforts?: readonly SpiritModelEffort[];
            };
        serviceTiers?: readonly {
          id: string;
          displayName?: string;
          description?: string;
          maxInputTokens?: number;
        }[];
        modes?: readonly string[];
        applyPatch?: boolean;
        dataPolicy?: "standard" | "contributor";
        audioInputSupport?: "partial";
        pricing?: {
          inputPerTokenUsd?: string;
          outputPerTokenUsd?: string;
          cachedInputPerTokenUsd?: string;
          imagePerUnitUsd?: string;
          imagePerMegapixelUsd?: string;
          requestPerCallUsd?: string;
          imageInputPerTokenUsd?: string;
          pricePerMinuteUsd?: string;
          longContextPricing?: {
            thresholdTokens?: number;
            inputPerTokenUsd?: string;
            outputPerTokenUsd?: string;
            cachedInputPerTokenUsd?: string;
          };
          imagePricingTiers?: readonly {
            quality?: string;
            resolution?: string;
            priceUsd: string;
          }[];
          imageExamplePricing?: { priceUsd?: string; description?: string };
          videoExamplePricing?: { priceUsd?: string; description?: string };
          videoDurationPricing?: readonly {
            resolution: string;
            audio?: boolean;
            costPerSecondUsd?: string;
          }[];
        };
      }
    | undefined;
}

/** These fields mirror the approved MCP arguments so the daemon can verify the full call. */
export interface SpiritThreadModelSelection {
  model?: string;
  effort?: SpiritModelEffort;
  thinking?: boolean;
  service_tier?: string;
  generation_options?: import("./automation.js").JsonObject;
  mode?: string;
}

export interface SpiritThreadCreation extends SpiritThreadModelSelection {
  kind: "user" | "subagent";
  message: string;
  title?: string;
  worktree?: boolean;
}

export interface SpiritThreadMessage extends SpiritThreadModelSelection {
  thread_id: string;
  message: string;
}

export interface SpiritMessageTarget {
  sameTree: boolean;
  title?: string;
  /** Display labels for a connection change. The approval token binds the exact destination. */
  providerChange?: { provider: string; model: string };
  approvalToken?: string;
}

export interface SpiritHostSessions {
  /** Rename the calling thread with a single-use authorization. Requires "sessions". */
  setThreadTitle(senderId: string, callToken: string, title: string): Promise<void>;
  /** Start a new thread without waiting for a reply. Requires "sessions". */
  createThread(
    senderId: string,
    callToken: string,
    input: SpiritThreadCreation,
  ): Promise<SpiritSessionInfo>;
  /** Inspect a live or stored recipient before requesting per-call approval. */
  messageTarget(
    senderId: string,
    targetId: string,
    selection?: SpiritThreadModelSelection,
  ): Promise<SpiritMessageTarget>;
  /** Accept a message for the next safe model boundary. Requires "sessions". */
  sendMessage(senderId: string, callToken: string, input: SpiritThreadMessage): Promise<void>;
  /** Returns live session metadata by ID, or `undefined` when not found. Requires the `"sessions"` capability. */
  get(sessionId: string): Promise<SpiritSessionInfo | undefined>;
  /** Moves a live session to another existing workspace or to no-workspace. Requires the `"sessions"` capability. */
  moveWorkspace(
    sessionId: string,
    target: SpiritWorkspaceTarget,
  ): Promise<SpiritMoveSessionWorkspaceResult>;
}

/** Workspace-safe references to artifacts saved by the selected provider. */
export interface SpiritModelInvocationResult {
  model: string;
  assets: { ref: string; mimeType?: string; revisedPrompt?: string }[];
}

export interface SpiritHostModels {
  /** Invoke the calling extension's declared operation with the original authorized MCP arguments. */
  invoke(sessionId: string, callToken: string): Promise<SpiritModelInvocationResult>;
  /** Read ready providers without credentials. Resolving tool paths for a session also requires "sessions". */
  list(sessionId?: string): Promise<SpiritCatalogModel[]>;
  /** Resolve a live session's language model and effort. Requires "models" and "sessions". */
  getSessionModel(
    sessionId: string,
  ): Promise<{ modelRef: SpiritModelRef; effort?: SpiritModelEffort } | undefined>;
}

export interface SpiritBackgroundSessionRequest {
  /** A fresh UUID for this run. Existing sessions cannot be reused. */
  sessionId: string;
  workspaceRoot: string;
  title: string;
  prompt: string;
  /** Optional short user message to show in the conversation instead of the expanded prompt. */
  displayPrompt?: string;
  modelRef: SpiritModelRef;
  effort?: SpiritModelEffort;
  approvalLevel?: "default" | "bypass-approval";
  sessionKind?: "default" | "automation";
  origin?: { automationId?: string; automationRunId?: string; sourceSessionId?: string };
  signal?: AbortSignal;
}

export type SpiritBackgroundSessionResult =
  | { status: "completed"; finalReply: string }
  | { status: "blocked" }
  | { status: "failed"; error: string };

export interface SpiritHostBackground {
  /** Run one turn in a new persisted session. Interactive requests block a default-policy run. */
  start(
    request: SpiritBackgroundSessionRequest,
  ): Promise<{ result: Promise<SpiritBackgroundSessionResult> }>;
  /** Keep the daemon alive while work is scheduled. Returns an idempotent release function. */
  keepAlive(): () => void;
}

export interface SpiritNotification {
  title: string;
  body?: string;
  /** Replace an earlier notification with this tag from the same extension. */
  tag: string;
  /** Open a session when selected. Requires "sessions" and takes precedence over page. */
  sessionId?: string;
  /** Open one of this extension's sidebar pages when the notification is selected. */
  page?: { contributionId: string; route?: string };
}

export interface SpiritDesktopActionHost {
  /** Requires "storage". The shared data root is independent of the installation directory. */
  storage: { getDataDirectory(): string };
  /** Requires "background-sessions". Work and keep-alive handles end on deactivation. */
  background: SpiritHostBackground;
  models: SpiritHostModels;
  /** Requires "notifications". Resolves false when no client can display a notification. */
  notifications: { show(notification: SpiritNotification): Promise<boolean> };
  ui: SpiritDesktopViewHost;
  pages: {
    /** Broadcast a JSON event to this extension's open sidebar pages. Safe with no UI attached. */
    emit(event: string, params?: unknown): void;
  };
  tabs: SpiritDesktopTabsHost;
  webViews: SpiritDesktopWebViewsHost;
  openExternal(url: string): Promise<void>;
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
  /** Reads only a top-level file icon declared by this contributor on the named point. */
  resolveIcon(
    pointId: string,
    extensionId: string,
    path: string,
  ): Promise<{ type: "image"; dataUrl: string; monochrome?: boolean } | undefined>;
}

export interface SpiritExtensionApiConsumer {
  /** Identity of the consuming extension, supplied by Spirit. */
  readonly extensionId: string;
  /** Aborted when either side of this binding is deactivated. */
  readonly signal: AbortSignal;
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
  /**
   * Delivers the current binding immediately, then watches it across extension changes.
   * An optional API becomes undefined when its provider goes away. The subscription
   * ends when the consumer is deactivated or the returned function is called.
   */
  watch<T = unknown>(apiId: string, listener: (api: T | undefined) => void): () => void;
  /** Return this value in activate().exports to create a separate API for each consumer. */
  scoped<T>(create: (consumer: SpiritExtensionApiConsumer) => T): object;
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

/** One row of the quick picker. */
export interface SpiritSearchItem {
  /** Identifies the item when it is selected. Unique within a result. */
  id: string;
  title: string;
  /** Gray text after the title, such as where the item lives. */
  label?: string;
  /** Second line under the title. */
  description?: string;
  /** Current value, shown at the end of the row. */
  value?: string;
  /** Defaults to the icon of the contribution. */
  icon?: SpiritDesktopTabIcon;
  /**
   * Marks an option the user can choose. Selecting it keeps the quick picker open and queries
   * the list again, so the check mark can move.
   */
  checked?: boolean;
  disabled?: boolean;
  /** Selecting the item opens another list, queried with this item's id added to `path`. */
  submenu?: { placeholder?: string };
}

export interface SpiritSearchGroup {
  /** Without a name, results in All use the name of the contribution. */
  name?: string;
  items: SpiritSearchItem[];
}

export interface SpiritSearchResult {
  /** Shown in this order, except in All, where every group is sorted by name. */
  groups: SpiritSearchGroup[];
  /**
   * Requests the next page when the user scrolls to the end. Groups with a name that is already
   * listed continue it. All only shows the first page.
   */
  cursor?: string;
}

export interface SpiritSearchContext extends SpiritExtensionContext {
  /** Ids of the submenus that lead to this list. Empty at the top level. */
  path: readonly string[];
  /** Workspace the user is looking at, or an empty string. */
  workspaceRoot: string;
}

export interface SpiritSearchQueryContext extends SpiritSearchContext {
  /** What the user typed, trimmed. Empty before they type. */
  query: string;
  /** Whether the results appear among other sources in All, or in a tab. */
  scope: "all" | "tab";
  cursor?: string;
}

export interface SpiritSearchRunContext extends SpiritSearchContext {
  id: string;
}

/** Exported from `activate` as `search[id]` for each `contributes.ui.search` entry. */
export interface SpiritSearchProvider {
  /**
   * Answers a query. Spirit does not filter or sort the results. `signal` aborts when a newer
   * query replaces this one.
   */
  query?(context: SpiritSearchQueryContext): Promise<SpiritSearchResult> | SpiritSearchResult;
  /** Called when the user selects an item without a submenu. */
  run(context: SpiritSearchRunContext): Promise<void> | void;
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
