import { randomUUID } from "node:crypto";

import { webContents, type WebContents } from "electron";

import type {
  DesktopExtensionWebViewCaptureRect,
  DesktopExtensionWebViewEvent,
  DesktopExtensionWebViewNavigationPolicy,
  DesktopExtensionWebViewRequest,
  DesktopExtensionWebViewState,
} from "@spiritagent/api/types";
import type {
  DesktopExtensionWebViewChange,
  DesktopExtensionWebViewDebugger,
  DesktopExtensionWebViewListing,
  DesktopExtensionWebViewOwner,
} from "@spiritagent/sessions/host/extension-web-view-contracts";
import { popupWebViewContextMenu } from "./context-menu.js";
import { ExtensionWebViewDebuggerSession } from "./extension-web-view-debugger.js";
import { toggleBrowserWindowFullScreen } from "./window-fullscreen.js";

const WEBVIEW_PARTITION_KEY_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;
/** Chromium ERR_ABORTED: fired on normal redirects or superseded navigations, not load failures. */
const CHROMIUM_ERR_ABORTED = -3;

function isAbortedLoadError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const err = error as { code?: unknown; errno?: unknown; message?: unknown };
    if (err.code === "ERR_ABORTED" || err.errno === CHROMIUM_ERR_ABORTED) {
      return true;
    }
    if (typeof err.message === "string" && err.message.includes("ERR_ABORTED")) {
      return true;
    }
  }
  return false;
}

type WebViewRecord = {
  owner: DesktopExtensionWebViewOwner;
  windowId: string;
  host: WebContents;
  guest?: WebContents;
  devtoolsGuest?: WebContents;
  initialUrl: string;
  navigationPolicy: DesktopExtensionWebViewNavigationPolicy;
  state: DesktopExtensionWebViewState;
  lastPublishedState?: DesktopExtensionWebViewState;
  debuggerSession?: ExtensionWebViewDebuggerSession;
};

function isSameWebViewState(
  a: DesktopExtensionWebViewState,
  b: DesktopExtensionWebViewState,
): boolean {
  return (
    a.viewId === b.viewId &&
    a.url === b.url &&
    a.title === b.title &&
    a.isLoading === b.isLoading &&
    a.canGoBack === b.canGoBack &&
    a.canGoForward === b.canGoForward &&
    a.error === b.error
  );
}

const MAX_PURE_JSON_CHECK_DEPTH = 256;
const MAX_FALLBACK_EXPANDED_JSON_NODES = 1_000_000;

/**
 * Memoized O(unique objects) expanded-node count bound so shared-reference DAGs with
 * exponential expansion throw `RangeError` in microseconds instead of stalling `JSON.stringify`.
 */
function assertBoundedExpandedJsonSize(
  value: unknown,
  ancestors: Set<object>,
  memo: Map<object, number>,
): number {
  if (value === null || typeof value !== "object") {
    return 1;
  }
  if (ancestors.has(value)) {
    throw new TypeError("Converting circular structure to JSON");
  }
  const cached = memo.get(value);
  if (cached !== undefined) {
    return cached;
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return 1;
  }
  ancestors.add(value);
  let total = 1;
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        total += assertBoundedExpandedJsonSize(value[i], ancestors, memo);
        if (total > MAX_FALLBACK_EXPANDED_JSON_NODES) {
          throw new RangeError(
            "Extension web view script result is too large to serialize as JSON.",
          );
        }
      }
    } else {
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        total += assertBoundedExpandedJsonSize(record[key], ancestors, memo);
        if (total > MAX_FALLBACK_EXPANDED_JSON_NODES) {
          throw new RangeError(
            "Extension web view script result is too large to serialize as JSON.",
          );
        }
      }
    }
  } finally {
    ancestors.delete(value);
  }
  memo.set(value, total);
  return total;
}

/**
 * Single-pass structural check for values that are already pure JSON trees (plain objects,
 * arrays, strings, finite numbers, booleans, `null`) with no cycles, shared-reference DAGs,
 * or `toJSON` hooks. Throws immediately on `BigInt` or circular references, matching
 * `JSON.stringify`, and returns `false` on shared-reference DAGs so the bounded fallback
 * handles unaliased expansion and `RangeError` protection in linear time.
 */
function checkPureJsonTree(
  value: unknown,
  ancestors: Set<object>,
  seen: Set<object>,
  depth: number,
  state: { hasSharedRef: boolean },
): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value === "bigint") {
    throw new TypeError("Do not know how to serialize a BigInt");
  }
  if (typeof value !== "object") {
    return false;
  }
  if (depth >= MAX_PURE_JSON_CHECK_DEPTH) {
    return false;
  }
  if (ancestors.has(value)) {
    throw new TypeError("Converting circular structure to JSON");
  }
  if (seen.has(value)) {
    state.hasSharedRef = true;
    return false;
  }
  const isArray = Array.isArray(value);
  if (!isArray) {
    const proto = Object.getPrototypeOf(value) as object | null;
    if (proto !== Object.prototype && proto !== null) {
      return false;
    }
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return false;
  }
  seen.add(value);
  ancestors.add(value);
  try {
    if (isArray) {
      for (let i = 0; i < value.length; i += 1) {
        if (!(i in value) || !checkPureJsonTree(value[i], ancestors, seen, depth + 1, state)) {
          return false;
        }
      }
      return true;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!checkPureJsonTree(record[key], ancestors, seen, depth + 1, state)) {
        return false;
      }
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Validates and normalizes `executeJavaScript()` return values for JSON-safe IPC/RPC transport
 * without full-payload `JSON.parse(JSON.stringify(...))` round-tripping on pure JSON trees.
 */
export function normalizeJsonScriptResult(result: unknown): unknown {
  if (result === undefined || result === null) {
    return null;
  }
  if (typeof result === "string" || typeof result === "boolean") {
    return result;
  }
  if (typeof result === "number") {
    return Number.isFinite(result) ? result : null;
  }
  if (typeof result === "bigint") {
    throw new TypeError("Do not know how to serialize a BigInt");
  }
  if (typeof result === "function" || typeof result === "symbol") {
    throw new Error("Extension web view script result must be JSON-serializable.");
  }
  const state = { hasSharedRef: false };
  if (checkPureJsonTree(result, new Set(), new Set(), 0, state)) {
    return result;
  }
  if (state.hasSharedRef) {
    assertBoundedExpandedJsonSize(result, new Set(), new Map());
  }
  const serialized = JSON.stringify(result);
  if (serialized === undefined) {
    throw new Error("Extension web view script result must be JSON-serializable.");
  }
  return JSON.parse(serialized) as unknown;
}

function findOwnedWebviewGuest(host: WebContents, guestWebContentsId: number): WebContents | null {
  const guest = webContents.fromId(guestWebContentsId);
  if (!guest || guest.isDestroyed()) {
    return null;
  }
  if (guest.getType() !== "webview" || guest.hostWebContents?.id !== host.id) {
    throw new Error("Invalid browser guest webContents");
  }
  return guest;
}

function requireOwnedWebviewGuest(host: WebContents, guestWebContentsId: number): WebContents {
  const guest = findOwnedWebviewGuest(host, guestWebContentsId);
  if (!guest) {
    throw new Error("Invalid browser guest webContents");
  }
  return guest;
}

export function isExtensionWebViewUrlAllowed(value: string): boolean {
  if (value === "about:blank") {
    return true;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export class ExtensionWebViewManager {
  private readonly records = new Map<string, WebViewRecord>();
  private readonly backendListeners = new Map<
    string,
    Set<(change: DesktopExtensionWebViewChange) => void>
  >();

  constructor(
    private readonly deps: {
      resolveOwner: (input: {
        extensionId: string;
        instanceId: string;
        windowId: string;
      }) => Promise<DesktopExtensionWebViewOwner | null>;
      publish: (event: DesktopExtensionWebViewEvent) => void;
      /** Directory for downloads made while an extension debugger drives the view. */
      downloadsDir: (viewId: string) => string;
    },
  ) {}

  async handleRenderer(
    sender: WebContents,
    request: DesktopExtensionWebViewRequest,
    windowId: string,
  ): Promise<unknown> {
    if (request.operation === "create") {
      return this.create(sender, request, windowId);
    }
    if (request.operation === "attach") {
      return this.attach(sender, request);
    }
    if (request.operation === "destroy") {
      this.destroy(request.viewId, sender);
      return undefined;
    }
    if (request.operation === "navigate") {
      const record = this.requireRendererRecord(sender, request.viewId, "desktop-webview-control");
      return this.navigate(record, request.url);
    }
    if (request.operation === "goBack") {
      return this.goBack(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
      );
    }
    if (request.operation === "goForward") {
      return this.goForward(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
      );
    }
    if (request.operation === "reload") {
      return this.reload(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
      );
    }
    if (request.operation === "getState") {
      return this.getState(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
      );
    }
    if (request.operation === "capture") {
      return this.capture(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
        request.rect,
      );
    }
    if (request.operation === "insertCss") {
      return this.insertCss(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-script"),
        request.css,
      );
    }
    if (request.operation === "removeCss") {
      return this.removeCss(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-script"),
        request.cssKey,
      );
    }
    if (request.operation === "attachDevTools") {
      return this.attachDevTools(
        sender,
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
        request.devtoolsGuestWebContentsId,
      );
    }
    if (request.operation === "closeDevTools") {
      this.closeDevTools(
        this.requireRendererRecord(sender, request.viewId, "desktop-webview-control"),
      );
      return undefined;
    }
    const record = this.requireRendererRecord(sender, request.viewId, "desktop-webview-script");
    return this.executeScript(record, request.code);
  }

  async navigateBackend(
    extensionId: string,
    viewId: string,
    url: string,
  ): Promise<DesktopExtensionWebViewState> {
    return this.navigate(
      this.requireBackendRecord(extensionId, viewId, "desktop-webview-control"),
      url,
    );
  }

  async goBackBackend(extensionId: string, viewId: string): Promise<DesktopExtensionWebViewState> {
    return this.goBack(this.requireBackendRecord(extensionId, viewId, "desktop-webview-control"));
  }

  async goForwardBackend(
    extensionId: string,
    viewId: string,
  ): Promise<DesktopExtensionWebViewState> {
    return this.goForward(
      this.requireBackendRecord(extensionId, viewId, "desktop-webview-control"),
    );
  }

  async reloadBackend(extensionId: string, viewId: string): Promise<DesktopExtensionWebViewState> {
    return this.reload(this.requireBackendRecord(extensionId, viewId, "desktop-webview-control"));
  }

  async getStateBackend(
    extensionId: string,
    viewId: string,
  ): Promise<DesktopExtensionWebViewState> {
    return this.getState(this.requireBackendRecord(extensionId, viewId, "desktop-webview-control"));
  }

  async captureBackend(
    extensionId: string,
    viewId: string,
    rect?: DesktopExtensionWebViewCaptureRect,
  ): Promise<string> {
    return this.capture(
      this.requireBackendRecord(extensionId, viewId, "desktop-webview-control"),
      rect,
    );
  }

  async executeScriptBackend(extensionId: string, viewId: string, code: string): Promise<unknown> {
    return this.executeScript(
      this.requireBackendRecord(extensionId, viewId, "desktop-webview-script"),
      code,
    );
  }

  async insertCssBackend(extensionId: string, viewId: string, css: string): Promise<string> {
    return this.insertCss(
      this.requireBackendRecord(extensionId, viewId, "desktop-webview-script"),
      css,
    );
  }

  async removeCssBackend(extensionId: string, viewId: string, cssKey: string): Promise<void> {
    return this.removeCss(
      this.requireBackendRecord(extensionId, viewId, "desktop-webview-script"),
      cssKey,
    );
  }

  async listBackend(extensionId: string): Promise<DesktopExtensionWebViewListing[]> {
    return [...this.records.values()]
      .filter(
        (record) =>
          record.owner.extensionId === extensionId &&
          record.guest &&
          !record.guest.isDestroyed() &&
          record.owner.capabilities.has("desktop-webview-control"),
      )
      .map((record) => this.listing(record));
  }

  subscribeBackend(
    extensionId: string,
    listener: (change: DesktopExtensionWebViewChange) => void,
  ): () => void {
    let listeners = this.backendListeners.get(extensionId);
    if (!listeners) {
      listeners = new Set();
      this.backendListeners.set(extensionId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async attachDebuggerBackend(
    extensionId: string,
    viewId: string,
  ): Promise<DesktopExtensionWebViewDebugger> {
    const record = this.requireBackendRecord(extensionId, viewId, "desktop-webview-debugger");
    const guest = this.requireGuest(record);
    if (!record.debuggerSession) {
      const session = ExtensionWebViewDebuggerSession.attach(
        guest,
        this.deps.downloadsDir(viewId),
        () => {
          if (record.debuggerSession === session) record.debuggerSession = undefined;
          this.publishAutomation(record, false);
        },
      );
      record.debuggerSession = session;
      this.publishAutomation(record, true);
    }
    return record.debuggerSession.createHandle();
  }

  private listing(
    record: WebViewRecord,
    stateSnapshot?: DesktopExtensionWebViewState,
  ): DesktopExtensionWebViewListing {
    return {
      viewId: record.state.viewId,
      contributionId: record.owner.contributionId,
      instanceId: record.owner.instanceId,
      windowId: record.windowId,
      state: stateSnapshot ? { ...stateSnapshot } : this.getState(record),
    };
  }

  private notifyBackend(
    record: WebViewRecord,
    kind: DesktopExtensionWebViewChange["kind"],
    stateSnapshot?: DesktopExtensionWebViewState,
  ): void {
    if (!record.owner.capabilities.has("desktop-webview-control")) {
      return;
    }
    const listeners = this.backendListeners.get(record.owner.extensionId);
    if (!listeners?.size) {
      return;
    }
    const change = { kind, view: this.listing(record, stateSnapshot) };
    for (const listener of listeners) {
      listener(change);
    }
  }

  disposeAllForWebContents(host: WebContents): void {
    for (const record of this.records.values()) {
      if (record.host.id === host.id) {
        this.destroyRecord(record);
      }
    }
  }

  private async create(
    sender: WebContents,
    request: Extract<DesktopExtensionWebViewRequest, { operation: "create" }>,
    windowId: string,
  ): Promise<DesktopExtensionWebViewState> {
    const owner = await this.deps.resolveOwner({
      extensionId: request.extensionId,
      instanceId: request.instanceId,
      windowId,
    });
    if (!owner || owner.contributionId !== request.contributionId) {
      throw new Error("Extension web view identity does not match a live tab.");
    }
    requireExtensionWebViewCapability(owner, "desktop-webview-display");
    if (request.partition !== undefined && !WEBVIEW_PARTITION_KEY_PATTERN.test(request.partition)) {
      throw new Error("Invalid extension web view partition key.");
    }
    const navigationPolicy = request.navigationPolicy ?? "in-place";
    if (navigationPolicy !== "in-place" && navigationPolicy !== "same-origin") {
      throw new Error("Invalid extension web view navigation policy.");
    }
    const initialUrl = normalizeUrl(request.url);
    const viewId = randomUUID();
    const record: WebViewRecord = {
      owner,
      windowId,
      host: sender,
      initialUrl,
      navigationPolicy,
      state: {
        viewId,
        url: initialUrl,
        title: "",
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
      },
    };
    this.records.set(viewId, record);
    return this.getState(record);
  }

  private async attach(
    sender: WebContents,
    request: Extract<DesktopExtensionWebViewRequest, { operation: "attach" }>,
  ): Promise<DesktopExtensionWebViewState> {
    const record = this.requireRendererRecord(sender, request.viewId, "desktop-webview-display");
    if (record.guest) {
      throw new Error("Extension web view is already attached.");
    }
    const initialState = { ...record.state };
    const guest = requireOwnedWebviewGuest(sender, request.guestWebContentsId);
    record.guest = guest;
    guest.session.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(permission === "clipboard-sanitized-write"),
    );
    guest.setWindowOpenHandler((details) => {
      const targetUrl = typeof details?.url === "string" ? details.url.trim() : "";
      if (targetUrl && isHttpOrHttpsUrl(targetUrl)) {
        this.publishNewWindow(record, targetUrl);
      }
      return { action: "deny" };
    });
    const enforceNavigationPolicy = (
      event: { url: string; preventDefault: () => void },
      checkSameOrigin: boolean,
    ) => {
      if (!isExtensionWebViewUrlAllowed(event.url)) {
        event.preventDefault();
        return;
      }
      if (!checkSameOrigin || record.navigationPolicy !== "same-origin") {
        return;
      }
      const current = guest.getURL();
      if (!current || current === "about:blank" || !isHttpOrHttpsUrl(event.url)) {
        return;
      }
      try {
        if (new URL(current).origin !== new URL(event.url).origin) {
          event.preventDefault();
          this.publishNewWindow(record, event.url);
        }
      } catch {
        // Ignore malformed URLs
      }
    };
    guest.on("will-navigate", (event) => enforceNavigationPolicy(event, true));
    guest.on("will-redirect", (event) => enforceNavigationPolicy(event, false));
    guest.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") {
        return;
      }
      if (process.platform === "win32" && input.key === "F11") {
        event.preventDefault();
        toggleBrowserWindowFullScreen(record.host);
        return;
      }
      if (input.key === "F12" && record.owner.capabilities.has("desktop-webview-control")) {
        event.preventDefault();
        this.publishDevToolsToggle(record);
      }
    });
    const publish = () => this.publishState(record);
    const clearErrorAndPublish = () => {
      record.state.error = undefined;
      publish();
    };
    guest.on("did-start-loading", clearErrorAndPublish);
    guest.on("did-stop-loading", publish);
    guest.on("did-navigate", clearErrorAndPublish);
    guest.on("did-navigate-in-page", publish);
    guest.on("page-title-updated", publish);
    guest.on("did-fail-load", (_event, errorCode, description, _validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === CHROMIUM_ERR_ABORTED) {
        return;
      }
      record.state.error = description;
      record.state.isLoading = false;
      publish();
    });
    guest.on("context-menu", (_event, params) => {
      if (guest.isDestroyed()) {
        return;
      }
      const canControl = record.owner.capabilities.has("desktop-webview-control");
      popupWebViewContextMenu(record.host, guest, params, {
        canControl,
        canGoBack: guest.navigationHistory.canGoBack(),
        canGoForward: guest.navigationHistory.canGoForward(),
        goBack: () => {
          if (!guest.isDestroyed() && guest.navigationHistory.canGoBack()) {
            guest.navigationHistory.goBack();
          }
        },
        goForward: () => {
          if (!guest.isDestroyed() && guest.navigationHistory.canGoForward()) {
            guest.navigationHistory.goForward();
          }
        },
        reload: () => {
          if (!guest.isDestroyed()) {
            guest.reload();
          }
        },
        openLink: canControl ? (url) => this.publishNewWindow(record, url) : undefined,
        toggleDevTools: canControl ? () => this.publishDevToolsToggle(record) : undefined,
      });
    });
    guest.once("destroyed", () => {
      record.debuggerSession?.end("target closed");
      if (this.records.get(record.state.viewId) === record) {
        this.records.delete(record.state.viewId);
        this.notifyBackend(record, "destroyed");
      }
    });
    await this.navigate(record, record.initialUrl);
    if (record.initialUrl !== "about:blank") {
      // Clear the initial about:blank bootstrap entry unconditionally so Back from the first page returns to New Tab.
      guest.navigationHistory.clear();
      this.publishState(record);
    }
    const hasControl = record.owner.capabilities.has("desktop-webview-control");
    const finalState = hasControl ? { ...record.state } : initialState;
    this.notifyBackend(record, "attached", finalState);
    return finalState;
  }

  private async navigate(
    record: WebViewRecord,
    rawUrl: string,
  ): Promise<DesktopExtensionWebViewState> {
    const guest = this.requireGuest(record);
    const url = normalizeUrl(rawUrl);
    record.state.error = undefined;
    record.state.isLoading = true;
    this.publishState(record);
    try {
      await guest.loadURL(url);
    } catch (error) {
      if (!isAbortedLoadError(error)) {
        record.state.error = error instanceof Error ? error.message : String(error);
        record.state.isLoading = false;
      }
    }
    this.publishState(record);
    return { ...record.state };
  }

  private goBack(record: WebViewRecord): DesktopExtensionWebViewState {
    const guest = this.requireGuest(record);
    if (guest.navigationHistory.canGoBack()) {
      guest.navigationHistory.goBack();
    }
    this.publishState(record);
    return { ...record.state };
  }

  private goForward(record: WebViewRecord): DesktopExtensionWebViewState {
    const guest = this.requireGuest(record);
    if (guest.navigationHistory.canGoForward()) {
      guest.navigationHistory.goForward();
    }
    this.publishState(record);
    return { ...record.state };
  }

  private reload(record: WebViewRecord): DesktopExtensionWebViewState {
    const guest = this.requireGuest(record);
    guest.reload();
    this.publishState(record);
    return { ...record.state };
  }

  private getState(record: WebViewRecord): DesktopExtensionWebViewState {
    this.refreshState(record);
    return { ...record.state };
  }

  private async capture(
    record: WebViewRecord,
    rect?: DesktopExtensionWebViewCaptureRect,
  ): Promise<string> {
    const guest = this.requireGuest(record);
    const captureRect = rect ? normalizeCaptureRect(rect) : undefined;
    // stayHidden lets background tabs paint for the capture without becoming visible.
    const image = await guest.capturePage(captureRect, { stayHidden: true });
    return image.toDataURL();
  }

  private async executeScript(record: WebViewRecord, code: string): Promise<unknown> {
    if (typeof code !== "string") {
      throw new Error("Extension web view script must be a string.");
    }
    const result: unknown = await this.requireGuest(record).executeJavaScript(code, true);
    return normalizeJsonScriptResult(result);
  }

  private async insertCss(record: WebViewRecord, css: string): Promise<string> {
    if (typeof css !== "string") {
      throw new Error("Extension web view CSS must be a string.");
    }
    return this.requireGuest(record).insertCSS(css);
  }

  private async removeCss(record: WebViewRecord, cssKey: string): Promise<void> {
    if (typeof cssKey !== "string" || !cssKey) {
      throw new Error("Extension web view CSS key must be a non-empty string.");
    }
    await this.requireGuest(record).removeInsertedCSS(cssKey);
  }

  private attachDevTools(
    sender: WebContents,
    record: WebViewRecord,
    devtoolsGuestWebContentsId: number,
  ): { opened: boolean } {
    const guest = this.requireGuest(record);
    const devtools = requireOwnedWebviewGuest(sender, devtoolsGuestWebContentsId);
    guest.setDevToolsWebContents(devtools);
    record.devtoolsGuest = devtools;
    if (guest.isDevToolsOpened()) {
      return { opened: false };
    }
    guest.openDevTools({ mode: "detach", activate: true });
    return { opened: true };
  }

  private closeDevTools(record: WebViewRecord): void {
    const guest = record.guest;
    if (guest && !guest.isDestroyed() && guest.isDevToolsOpened()) {
      guest.closeDevTools();
    }
    record.devtoolsGuest = undefined;
  }

  private refreshState(record: WebViewRecord): void {
    const guest = record.guest;
    if (!guest || guest.isDestroyed()) {
      return;
    }
    record.state.url = guest.getURL() || record.state.url;
    record.state.title = guest.getTitle();
    record.state.isLoading = guest.isLoading();
    record.state.canGoBack = guest.navigationHistory.canGoBack();
    record.state.canGoForward = guest.navigationHistory.canGoForward();
  }

  private publishState(record: WebViewRecord): void {
    if (!record.owner.capabilities.has("desktop-webview-control")) {
      return;
    }
    this.refreshState(record);
    if (record.lastPublishedState && isSameWebViewState(record.lastPublishedState, record.state)) {
      return;
    }
    const snapshot: DesktopExtensionWebViewState = { ...record.state };
    record.lastPublishedState = snapshot;
    if (record.guest) {
      this.notifyBackend(record, "state", snapshot);
    }
    this.deps.publish({
      windowId: record.windowId,
      extensionId: record.owner.extensionId,
      contributionId: record.owner.contributionId,
      instanceId: record.owner.instanceId,
      channelId: record.owner.channelId,
      kind: "state",
      state: { ...snapshot },
    });
  }

  private publishNewWindow(record: WebViewRecord, url: string): void {
    if (!record.owner.capabilities.has("desktop-webview-control")) {
      return;
    }
    this.deps.publish({
      windowId: record.windowId,
      extensionId: record.owner.extensionId,
      contributionId: record.owner.contributionId,
      instanceId: record.owner.instanceId,
      channelId: record.owner.channelId,
      kind: "new-window",
      viewId: record.state.viewId,
      url,
    });
  }

  /**
   * Tells the renderer that an extension debugger drives the view, so a background view stays
   * painted (Chromium skips frames, and so captures, for hidden or clipped guests).
   */
  private publishAutomation(record: WebViewRecord, automated: boolean): void {
    this.deps.publish({
      windowId: record.windowId,
      extensionId: record.owner.extensionId,
      contributionId: record.owner.contributionId,
      instanceId: record.owner.instanceId,
      channelId: record.owner.channelId,
      kind: "automation",
      viewId: record.state.viewId,
      automated,
    });
  }

  private publishDevToolsToggle(record: WebViewRecord): void {
    if (!record.owner.capabilities.has("desktop-webview-control")) {
      return;
    }
    this.deps.publish({
      windowId: record.windowId,
      extensionId: record.owner.extensionId,
      contributionId: record.owner.contributionId,
      instanceId: record.owner.instanceId,
      channelId: record.owner.channelId,
      kind: "devtools-toggle",
      viewId: record.state.viewId,
    });
  }

  private requireRendererRecord(
    sender: WebContents,
    viewId: string,
    capability: "desktop-webview-display" | "desktop-webview-control" | "desktop-webview-script",
  ): WebViewRecord {
    const record = this.records.get(viewId);
    if (!record || record.host.id !== sender.id) {
      throw new Error("Extension web view is not owned by this renderer.");
    }
    requireExtensionWebViewCapability(record.owner, capability);
    return record;
  }

  private requireBackendRecord(
    extensionId: string,
    viewId: string,
    capability: "desktop-webview-control" | "desktop-webview-script" | "desktop-webview-debugger",
  ): WebViewRecord {
    const record = this.records.get(viewId);
    if (!record || record.owner.extensionId !== extensionId) {
      throw new Error("Extension web view is not owned by this extension.");
    }
    requireExtensionWebViewCapability(record.owner, capability);
    return record;
  }

  private requireGuest(record: WebViewRecord): WebContents {
    if (!record.guest || record.guest.isDestroyed()) {
      throw new Error("Extension web view is not attached to a live renderer guest.");
    }
    return record.guest;
  }

  private destroy(viewId: string, sender?: WebContents): void {
    const record = this.records.get(viewId);
    if (!record) {
      return;
    }
    if (sender && record.host.id !== sender.id) {
      throw new Error("Extension web view is not owned by this renderer.");
    }
    this.destroyRecord(record);
  }

  private destroyRecord(record: WebViewRecord): void {
    this.records.delete(record.state.viewId);
    record.debuggerSession?.end("target closed");
    if (record.guest) {
      this.notifyBackend(record, "destroyed", { ...record.state });
    }
    this.closeDevTools(record);
    if (record.guest && !record.guest.isDestroyed()) {
      record.guest.close({ waitForBeforeUnload: false });
    }
  }
}

export function requireExtensionWebViewCapability(
  owner: DesktopExtensionWebViewOwner,
  capability:
    | "desktop-webview-display"
    | "desktop-webview-control"
    | "desktop-webview-script"
    | "desktop-webview-debugger",
): void {
  if (!owner.capabilities.has(capability)) {
    throw new Error(`The extension does not declare ${capability}.`);
  }
  if (
    (capability === "desktop-webview-script" || capability === "desktop-webview-debugger") &&
    !owner.capabilities.has("desktop-webview-control")
  ) {
    throw new Error(`${capability} also requires desktop-webview-control.`);
  }
}

function normalizeUrl(rawUrl: string): string {
  const url = rawUrl.trim() || "about:blank";
  if (!isExtensionWebViewUrlAllowed(url)) {
    throw new Error("Extension web views only allow about:blank, http:, and https: URLs.");
  }
  return url;
}

function normalizeCaptureRect(
  rect: DesktopExtensionWebViewCaptureRect,
): DesktopExtensionWebViewCaptureRect {
  if (
    !rect ||
    typeof rect !== "object" ||
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    throw new Error("Extension web view capture rect must contain finite numbers.");
  }
  return {
    x: Math.max(0, Math.round(rect.x)),
    y: Math.max(0, Math.round(rect.y)),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}
