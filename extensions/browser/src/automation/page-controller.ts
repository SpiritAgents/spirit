import {
  describeCdpException,
  type CdpAXNode,
  type CdpClient,
  type CdpEvaluateResult,
  type CdpFrameTree,
  type CdpRemoteObject,
} from "./cdp.js";
import { parseKeyChord, type KeyModifier } from "./keys.js";
import {
  BoundedLog,
  clipConsoleText,
  consoleLevelAtLeast,
  consoleLevelFromApiType,
  consoleLevelFromLogEntry,
  formatConsoleArguments,
  headersRecord,
  MAX_CONSOLE_ENTRIES,
  MAX_NETWORK_ENTRIES,
  type ConsoleEntry,
  type ConsoleLevel,
  type NetworkEntry,
} from "./page-diagnostics.js";
import { pageInput } from "./page-input.js";
import {
  ElementRefs,
  findInAccessibilitySnapshot,
  renderAccessibilitySnapshot,
  type ElementRefTarget,
} from "./snapshot.js";

const PAGE_INPUT_SOURCE = pageInput.toString();

export interface PageState {
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
}

export interface PageDownload {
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

/** Host operations for one page; navigation goes through the host so its URL policy applies. */
export interface PageHost {
  cdp: CdpClient;
  navigate(url: string): Promise<PageState>;
  goBack(): Promise<PageState>;
  goForward(): Promise<PageState>;
  reload(): Promise<PageState>;
  getState(): Promise<PageState>;
  /** PNG data URL of the viewport, or of a viewport rect in CSS pixels. */
  capture(rect?: { x: number; y: number; width: number; height: number }): Promise<string>;
  downloads(): readonly PageDownload[];
}

export interface PageDialog {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultPrompt?: string;
  url: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface WaitCondition {
  text?: string;
  textGone?: string;
  selector?: string;
  ref?: string;
  state?: "visible" | "hidden";
  url?: string;
  delayMs?: number;
  timeoutMs?: number;
}

const DEFAULT_WAIT_TIMEOUT_MS = 10_000;
const MAX_WAIT_TIMEOUT_MS = 30_000;
const WAIT_POLL_MS = 100;
const LOAD_TIMEOUT_MS = 30_000;
/** How long a history step or reload may take to start navigating before the load is awaited. */
const NAVIGATION_START_MS = 2_000;
/** Ancestor levels searched for the file input of a button or wrapper that opens a chooser. */
const FILE_INPUT_ANCESTOR_LEVELS = 3;
const MAX_EVALUATE_RESULT_CHARS = 50_000;
const MAX_BODY_CHARS = 20_000;
const MAX_SCREENSHOT_EDGE = 16_384;
const DIALOG_OPEN_MESSAGE =
  "A dialog is open in this tab and blocks the page. Answer it with dialog first.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Script source as an async expression, or as a function body when it uses statements. */
function wrapScript(script: string, kind: "expression" | "body"): string {
  return kind === "expression" ? `(async () => (${script}\n))()` : `(async () => {${script}\n})()`;
}

/**
 * Drives one Desktop browser tab over CDP. Console and network capture start when Spirit starts
 * using the tab and cover the current document; element refs reset on navigation.
 */
export class PageController {
  readonly refs = new ElementRefs();
  private readonly consoleLog = new BoundedLog<ConsoleEntry>(MAX_CONSOLE_ENTRIES);
  private readonly networkLog = new BoundedLog<NetworkEntry>(MAX_NETWORK_ENTRIES);
  private readonly executionContexts = new Map<string, number>();
  private mainFrameId: string | undefined;
  private dialogStore: PageDialog | undefined;
  private consoleSequence = 0;
  private readonly dialogListeners = new Set<() => void>();
  private readonly navigationListeners = new Set<() => void>();
  private readonly loadListeners = new Set<() => void>();
  private readonly disposeListeners = new Set<() => void>();
  private disposed = false;
  /** Main-frame navigations, including same-document ones; history steps wait for the next. */
  private mainNavigations = 0;
  private readonly unsubscribe: () => void;

  constructor(private readonly host: PageHost) {
    this.unsubscribe = host.cdp.onEvent((method, params) => {
      this.handleEvent(method, params as Record<string, unknown>);
    });
  }

  async initialize(): Promise<void> {
    const { cdp } = this.host;
    await Promise.all([
      cdp.send("Page.enable"),
      cdp.send("Runtime.enable"),
      cdp.send("Log.enable"),
      cdp.send("Network.enable", { maxPostDataSize: 65_536 }),
      cdp.send("DOM.enable"),
      cdp.send("Accessibility.enable"),
    ]);
    const tree = await cdp.send<{ frameTree: CdpFrameTree }>("Page.getFrameTree");
    this.mainFrameId = tree.frameTree.frame.id;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    for (const listener of this.disposeListeners) listener();
    this.disposeListeners.clear();
    this.navigationListeners.clear();
    this.loadListeners.clear();
    this.dialogListeners.clear();
  }

  get dialog(): PageDialog | undefined {
    return this.dialogStore;
  }

  private handleEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "Page.frameNavigated": {
        const frame = params.frame as { id: string; parentId?: string } | undefined;
        if (frame && !frame.parentId) {
          this.mainNavigations += 1;
          this.mainFrameId = frame.id;
          this.refs.reset();
          this.consoleLog.clear();
          this.networkLog.clear();
          this.dialogStore = undefined;
          for (const listener of this.navigationListeners) listener();
        }
        return;
      }
      case "Page.navigatedWithinDocument":
        if (params.frameId === this.mainFrameId) {
          this.mainNavigations += 1;
          for (const listener of this.navigationListeners) listener();
        }
        return;
      case "Page.loadEventFired":
        for (const listener of this.loadListeners) listener();
        return;
      case "Page.frameStoppedLoading":
        if (!params.frameId || params.frameId === this.mainFrameId) {
          for (const listener of this.loadListeners) listener();
        }
        return;
      case "Page.javascriptDialogOpening":
        this.dialogStore = {
          type: (params.type as PageDialog["type"]) ?? "alert",
          message: String(params.message ?? ""),
          ...(typeof params.defaultPrompt === "string" && params.type === "prompt"
            ? { defaultPrompt: params.defaultPrompt }
            : {}),
          url: String(params.url ?? ""),
        };
        for (const listener of this.dialogListeners) listener();
        return;
      case "Page.javascriptDialogClosed":
        this.dialogStore = undefined;
        return;
      case "Runtime.executionContextCreated": {
        const context = params.context as
          | { id: number; auxData?: { frameId?: string; isDefault?: boolean } }
          | undefined;
        if (context?.auxData?.isDefault && context.auxData.frameId) {
          this.executionContexts.set(context.auxData.frameId, context.id);
        }
        return;
      }
      case "Runtime.executionContextDestroyed": {
        const id = params.executionContextId;
        for (const [frameId, contextId] of this.executionContexts) {
          if (contextId === id) this.executionContexts.delete(frameId);
        }
        return;
      }
      case "Runtime.executionContextsCleared":
        this.executionContexts.clear();
        return;
      case "Runtime.consoleAPICalled": {
        const args = (params.args as CdpRemoteObject[] | undefined) ?? [];
        const frame = (params.stackTrace as { callFrames?: Array<Record<string, unknown>> })
          ?.callFrames?.[0];
        this.pushConsole(
          consoleLevelFromApiType(String(params.type ?? "log")),
          args,
          frame,
          params.timestamp,
        );
        return;
      }
      case "Runtime.exceptionThrown": {
        const details = params.exceptionDetails as
          | {
              text: string;
              url?: string;
              lineNumber?: number;
              columnNumber?: number;
              exception?: CdpRemoteObject;
            }
          | undefined;
        if (!details) return;
        this.pushConsole(
          "error",
          details.exception?.description ?? details.text,
          details.url
            ? {
                url: details.url,
                lineNumber: details.lineNumber,
                columnNumber: details.columnNumber,
              }
            : undefined,
          params.timestamp,
        );
        return;
      }
      case "Log.entryAdded": {
        const entry = params.entry as
          | { level: string; text: string; url?: string; lineNumber?: number; timestamp?: number }
          | undefined;
        if (!entry) return;
        this.pushConsole(
          consoleLevelFromLogEntry(entry.level),
          entry.text,
          entry.url ? { url: entry.url, lineNumber: entry.lineNumber, columnNumber: 0 } : undefined,
          entry.timestamp,
        );
        return;
      }
      case "Network.requestWillBeSent": {
        const request = params.request as
          | { url: string; method: string; headers?: unknown; hasPostData?: boolean }
          | undefined;
        if (!request) return;
        const id = String(params.requestId);
        const previous = this.networkLog.get(id);
        if (previous && params.redirectResponse) {
          // A redirect reuses the request id; keep the final hop under it.
          const redirect = params.redirectResponse as { status?: number };
          previous.status = redirect.status;
        }
        this.networkLog.upsert({
          id,
          method: request.method,
          url: request.url,
          ...(typeof params.type === "string" ? { resourceType: params.type } : {}),
          startedAtMs:
            typeof params.wallTime === "number" ? Math.round(params.wallTime * 1000) : Date.now(),
          state: "pending",
          ...(headersRecord(request.headers)
            ? { requestHeaders: headersRecord(request.headers) }
            : {}),
          ...(request.hasPostData ? { hasPostData: true } : {}),
        });
        return;
      }
      case "Network.responseReceived": {
        const entry = this.networkLog.get(String(params.requestId));
        const response = params.response as
          | { status: number; statusText?: string; mimeType?: string; headers?: unknown }
          | undefined;
        if (!entry || !response) return;
        entry.status = response.status;
        if (response.statusText) entry.statusText = response.statusText;
        if (response.mimeType) entry.mimeType = response.mimeType;
        const headers = headersRecord(response.headers);
        if (headers) entry.responseHeaders = headers;
        return;
      }
      case "Network.loadingFinished": {
        const entry = this.networkLog.get(String(params.requestId));
        if (!entry) return;
        entry.state = "completed";
        entry.durationMs = Math.max(0, Date.now() - entry.startedAtMs);
        if (typeof params.encodedDataLength === "number") {
          entry.encodedBytes = params.encodedDataLength;
        }
        return;
      }
      case "Network.loadingFailed": {
        const entry = this.networkLog.get(String(params.requestId));
        if (!entry) return;
        entry.state = "failed";
        entry.failure = String(params.errorText ?? "failed");
        entry.durationMs = Math.max(0, Date.now() - entry.startedAtMs);
        return;
      }
    }
  }

  private pushConsole(
    level: ConsoleLevel,
    message: string | readonly CdpRemoteObject[],
    frame: Record<string, unknown> | undefined,
    timestamp: unknown,
  ): void {
    const { text, truncated } =
      typeof message === "string" ? clipConsoleText(message) : formatConsoleArguments(message);
    this.consoleSequence += 1;
    this.consoleLog.upsert({
      id: `c${this.consoleSequence}`,
      timestampMs: typeof timestamp === "number" ? Math.round(timestamp) : Date.now(),
      level,
      text,
      textTruncated: truncated,
      ...(typeof frame?.url === "string" && frame.url
        ? {
            source: {
              url: frame.url,
              line: Number(frame.lineNumber ?? 0),
              column: Number(frame.columnNumber ?? 0),
            },
          }
        : {}),
    });
  }

  /**
   * Runs page script. A JavaScript dialog blocks the page until it is answered, so a call that
   * opens one resolves as `dialog` instead of hanging; with a dialog already open, script cannot
   * run at all.
   */
  private async runScript(
    method: "Runtime.evaluate" | "Runtime.callFunctionOn",
    params: Record<string, unknown>,
    options: { allowDialog?: boolean } = {},
  ): Promise<CdpEvaluateResult> {
    if (this.dialogStore) throw new Error(DIALOG_OPEN_MESSAGE);
    let release = () => {};
    const opened = new Promise<"dialog">((resolve) => {
      const listener = () => resolve("dialog");
      this.dialogListeners.add(listener);
      release = () => this.dialogListeners.delete(listener);
    });
    const call = this.host.cdp.send<CdpEvaluateResult>(method, params);
    try {
      const outcome = await Promise.race([call, opened]);
      if (outcome !== "dialog") return outcome;
      call.catch(() => undefined);
      if (options.allowDialog) return { result: { type: "undefined" } };
      throw new Error(
        "The page opened a dialog while running the script. Answer it with dialog; the script continues after that.",
      );
    } finally {
      release();
    }
  }

  state(): Promise<PageState> {
    return this.host.getState();
  }

  /** Waits until any listener set notifies, dispose runs, or `maxMs` elapses. */
  private waitForSignal(
    sources: readonly Set<() => void>[],
    maxMs: number,
  ): Promise<"event" | "timeout" | "disposed"> {
    if (this.disposed) return Promise.resolve("disposed");
    if (maxMs <= 0) return Promise.resolve("timeout");
    return new Promise((resolve) => {
      let settled = false;
      const cleanups: Array<() => void> = [];
      const done = (reason: "event" | "timeout" | "disposed") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const cleanup of cleanups) cleanup();
        resolve(reason);
      };
      const onEvent = () => done("event");
      const onDispose = () => done("disposed");
      for (const source of sources) {
        source.add(onEvent);
        cleanups.push(() => source.delete(onEvent));
      }
      this.disposeListeners.add(onDispose);
      cleanups.push(() => this.disposeListeners.delete(onDispose));
      const timer = setTimeout(() => done("timeout"), maxMs);
      timer.unref?.();
    });
  }

  async waitForLoad(timeoutMs = LOAD_TIMEOUT_MS): Promise<PageState> {
    const deadline = Date.now() + timeoutMs;
    let state = await this.host.getState();
    while (state.isLoading && !this.disposed) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const reason = await this.waitForSignal([this.loadListeners], Math.min(remaining, 250));
      if (reason === "disposed") break;
      state = await this.host.getState();
    }
    return state;
  }

  navigate(url: string): Promise<PageState> {
    return this.host.navigate(url);
  }

  back(): Promise<PageState> {
    return this.navigateAndLoad(() => this.host.goBack());
  }

  forward(): Promise<PageState> {
    return this.navigateAndLoad(() => this.host.goForward());
  }

  reload(ignoreCache: boolean): Promise<PageState> {
    return this.navigateAndLoad(() =>
      ignoreCache ? this.host.cdp.send("Page.reload", { ignoreCache: true }) : this.host.reload(),
    );
  }

  /**
   * History steps and reloads only start a navigation, and the old document still reports as
   * loaded until it commits, so wait for the main frame to navigate before awaiting the load.
   */
  private async navigateAndLoad(start: () => Promise<unknown>): Promise<PageState> {
    const before = this.mainNavigations;
    await start();
    const deadline = Date.now() + NAVIGATION_START_MS;
    while (this.mainNavigations === before && !this.disposed) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const reason = await this.waitForSignal([this.navigationListeners], remaining);
      if (reason === "disposed") break;
    }
    return this.waitForLoad();
  }

  async stop(): Promise<PageState> {
    await this.host.cdp.send("Page.stopLoading");
    return this.host.getState();
  }

  async frames(): Promise<
    Array<{ frameId: string; parentFrameId?: string; name?: string; url: string }>
  > {
    const { frameTree } = await this.host.cdp.send<{ frameTree: CdpFrameTree }>(
      "Page.getFrameTree",
    );
    const frames: Array<{ frameId: string; parentFrameId?: string; name?: string; url: string }> =
      [];
    const visit = (node: CdpFrameTree) => {
      frames.push({
        frameId: node.frame.id,
        ...(node.frame.parentId ? { parentFrameId: node.frame.parentId } : {}),
        ...(node.frame.name ? { name: node.frame.name } : {}),
        url: node.frame.url + (node.frame.urlFragment ?? ""),
      });
      for (const child of node.childFrames ?? []) visit(child);
    };
    visit(frameTree);
    return frames;
  }

  private requireFrameId(requested: string | undefined): string {
    const frameId = requested ?? this.mainFrameId;
    if (!frameId) throw new Error("The tab has no loaded document yet.");
    return frameId;
  }

  async snapshot(options: {
    frameId?: string;
    interactive?: boolean;
    ref?: string;
    maxChars: number;
  }): Promise<{ snapshot: string; truncated: boolean }> {
    const scoped = options.ref ? this.requireRef(options.ref) : undefined;
    const frameId = scoped?.frameId ?? this.requireFrameId(options.frameId);
    let nodes: CdpAXNode[];
    try {
      ({ nodes } = await this.host.cdp.send<{ nodes: CdpAXNode[] }>(
        "Accessibility.getFullAXTree",
        frameId === this.mainFrameId ? {} : { frameId },
      ));
    } catch (error) {
      throw new Error(
        `Cannot read frame ${frameId}: ${error instanceof Error ? error.message : String(error)}. Cross-origin frames may need navigate to their URL.`,
      );
    }
    const childFrames = await this.childFramesByOwner(nodes);
    const rendered = renderAccessibilitySnapshot(nodes, {
      refs: this.refs,
      frameId,
      maxChars: options.maxChars,
      childFrames,
      ...(options.interactive ? { interactive: true } : {}),
      ...(scoped ? { rootBackendNodeId: scoped.backendNodeId } : {}),
    });
    if (scoped && !rendered.rootFound) {
      throw new Error(`Ref ${options.ref} is no longer in the page. Take a new snapshot.`);
    }
    return { snapshot: rendered.text, truncated: rendered.truncated };
  }

  private async childFramesByOwner(nodes: readonly CdpAXNode[]): Promise<Map<number, string>> {
    const owners = nodes.filter(
      (node) => node.role?.value === "Iframe" && node.backendDOMNodeId !== undefined,
    );
    const map = new Map<number, string>();
    await Promise.all(
      owners.map(async (node) => {
        try {
          const { node: described } = await this.host.cdp.send<{ node: { frameId?: string } }>(
            "DOM.describeNode",
            { backendNodeId: node.backendDOMNodeId },
          );
          if (described.frameId) map.set(node.backendDOMNodeId!, described.frameId);
        } catch {
          // The iframe was removed between reading the tree and describing it.
        }
      }),
    );
    return map;
  }

  async find(options: {
    text: string;
    frameId?: string;
    interactive?: boolean;
    maxChars: number;
  }): Promise<{ matches: string[]; truncated: boolean }> {
    const frameId = this.requireFrameId(options.frameId);
    let nodes: CdpAXNode[];
    try {
      ({ nodes } = await this.host.cdp.send<{ nodes: CdpAXNode[] }>(
        "Accessibility.getFullAXTree",
        frameId === this.mainFrameId ? {} : { frameId },
      ));
    } catch (error) {
      throw new Error(
        `Cannot read frame ${frameId}: ${error instanceof Error ? error.message : String(error)}. Cross-origin frames may need navigate to their URL.`,
      );
    }
    const childFrames = await this.childFramesByOwner(nodes);
    return findInAccessibilitySnapshot(nodes, {
      refs: this.refs,
      frameId,
      text: options.text,
      maxChars: options.maxChars,
      childFrames,
      ...(options.interactive ? { interactive: true } : {}),
    });
  }

  /**
   * Captures through the host: CDP Page.captureScreenshot waits for a new frame, which a
   * background tab never paints, while the host capture paints it for the capture only.
   */
  async screenshot(options: {
    ref?: string;
    fullPage?: boolean;
  }): Promise<{ data: string; width: number; height: number }> {
    const { cdp } = this.host;
    const layoutMetrics = () =>
      cdp.send<{
        cssVisualViewport: { clientWidth: number; clientHeight: number };
        cssContentSize: { width: number; height: number };
      }>("Page.getLayoutMetrics");
    const pngOf = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);
    if (options.ref) {
      const target = this.requireRef(options.ref);
      await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: target.backendNodeId });
      const { model } = await cdp.send<{ model: { border: number[] } }>("DOM.getBoxModel", {
        backendNodeId: target.backendNodeId,
      });
      const {
        cssVisualViewport: { clientWidth, clientHeight },
      } = await layoutMetrics();
      const xs = [model.border[0]!, model.border[2]!, model.border[4]!, model.border[6]!];
      const ys = [model.border[1]!, model.border[3]!, model.border[5]!, model.border[7]!];
      const x = Math.max(0, Math.min(...xs));
      const y = Math.max(0, Math.min(...ys));
      const width = Math.min(clientWidth, Math.max(...xs)) - x;
      const height = Math.min(clientHeight, Math.max(...ys)) - y;
      if (width < 1 || height < 1) throw new Error(`Ref ${options.ref} is not visible.`);
      const data = pngOf(await this.host.capture({ x, y, width, height }));
      return { data, width: Math.round(width), height: Math.round(height) };
    }
    if (!options.fullPage) {
      const {
        cssVisualViewport: { clientWidth, clientHeight },
      } = await layoutMetrics();
      return {
        data: pngOf(await this.host.capture()),
        width: Math.round(clientWidth),
        height: Math.round(clientHeight),
      };
    }
    const {
      cssVisualViewport: { clientWidth },
      cssContentSize,
    } = await layoutMetrics();
    const height = Math.min(MAX_SCREENSHOT_EDGE, Math.ceil(cssContentSize.height));
    const width = Math.round(clientWidth);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 0,
      mobile: false,
    });
    try {
      await sleep(WAIT_POLL_MS);
      return { data: pngOf(await this.host.capture()), width, height };
    } finally {
      await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    }
  }

  async evaluate(options: { script: string; frameId?: string; ref?: string }): Promise<{
    value: unknown;
    truncated: boolean;
  }> {
    let response: CdpEvaluateResult;
    if (options.ref) {
      const objectId = await this.resolveObjectId(this.requireRef(options.ref));
      const declaration = this.pickScriptShape(
        (kind) =>
          `(function () { const element = this; return ${wrapScript(options.script, kind)}; })`,
        true,
      );
      response = await this.runScript("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: declaration,
        awaitPromise: true,
        returnByValue: true,
      });
    } else {
      const contextId = this.executionContextFor(options.frameId);
      const expression = this.pickScriptShape((kind) => wrapScript(options.script, kind), false);
      response = await this.runScript("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        ...(contextId !== undefined ? { contextId } : {}),
      });
    }
    if (response.exceptionDetails) {
      throw new Error(`Page script threw: ${describeCdpException(response.exceptionDetails)}`);
    }
    return this.boundedValue(response.result);
  }

  private executionContextFor(frameId: string | undefined): number | undefined {
    if (!frameId || frameId === this.mainFrameId) return undefined;
    const contextId = this.executionContexts.get(frameId);
    if (contextId === undefined) {
      throw new Error(`Frame ${frameId} has no script context. List frames again with frames.`);
    }
    return contextId;
  }

  /**
   * Parses without executing via V8's local parser to choose between expression and statement
   * forms without paying a `Runtime.compileScript` CDP round-trip on every evaluate.
   */
  private pickScriptShape(
    build: (kind: "expression" | "body") => string,
    asExpressionValue: boolean,
  ): string {
    const expression = build("expression");
    try {
      // Constructing a Function validates V8 syntax without invoking the code.
      Function(asExpressionValue ? `return ${expression}` : expression);
      return expression;
    } catch {
      return build("body");
    }
  }

  private boundedValue(result: CdpRemoteObject): { value: unknown; truncated: boolean } {
    let value: unknown = result.value;
    if (result.unserializableValue !== undefined) value = result.unserializableValue;
    else if (result.type === "undefined") value = null;
    else if (result.value === undefined && result.description) value = result.description;
    const serialized = JSON.stringify(value) ?? "null";
    if (serialized.length <= MAX_EVALUATE_RESULT_CHARS) return { value, truncated: false };
    return { value: serialized.slice(0, MAX_EVALUATE_RESULT_CHARS), truncated: true };
  }

  async wait(
    condition: WaitCondition,
  ): Promise<{ met: boolean; waited: string; elapsedMs: number }> {
    const startedAt = Date.now();
    const timeoutMs = Math.min(
      MAX_WAIT_TIMEOUT_MS,
      Math.max(0, condition.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
    );
    if (condition.delayMs !== undefined) {
      const delayMs = Math.min(MAX_WAIT_TIMEOUT_MS, Math.max(0, condition.delayMs));
      await sleep(delayMs);
      return { met: true, waited: `${delayMs}ms`, elapsedMs: Date.now() - startedAt };
    }
    const hidden = condition.state === "hidden";
    if (condition.text !== undefined || condition.textGone !== undefined) {
      const text = condition.text ?? condition.textGone!;
      const present = condition.text !== undefined;
      const waited = present ? `text ${JSON.stringify(text)}` : `text gone ${JSON.stringify(text)}`;
      const met = await this.waitWithObserver(
        startedAt,
        timeoutMs,
        (remainingMs) => `(() => {
          const target = ${JSON.stringify(text)};
          const wantPresent = ${present};
          const check = () => {
            const has = (document.body?.innerText ?? "").includes(target);
            return wantPresent ? has : !has;
          };
          if (check()) return true;
          if (${remainingMs} <= 0) return "timeout";
          return new Promise((resolve) => {
            let done = false;
            let coalesceTimer;
            let observer;
            const finish = (value) => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              clearTimeout(coalesceTimer);
              observer?.disconnect();
              window.removeEventListener("pagehide", onUnload);
              resolve(value);
            };
            const onUnload = () => finish("navigated");
            const evaluate = () => {
              coalesceTimer = undefined;
              if (done) return;
              if (check()) finish(true);
            };
            const schedule = () => {
              if (done || coalesceTimer !== undefined) return;
              // Coalesce with setTimeout instead of rAF because background tabs never paint.
              coalesceTimer = setTimeout(evaluate, 16);
            };
            const root = document.documentElement || document;
            if (typeof MutationObserver === "function" && root) {
              observer = new MutationObserver(schedule);
              observer.observe(root, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true,
              });
            }
            window.addEventListener("pagehide", onUnload, { once: true });
            const timer = setTimeout(() => finish(check() ? true : "timeout"), ${remainingMs});
          });
        })()`,
      );
      return { met, waited, elapsedMs: Date.now() - startedAt };
    }
    if (condition.selector !== undefined) {
      const waited = `${hidden ? "hidden" : "visible"} ${condition.selector}`;
      const selector = JSON.stringify(condition.selector);
      const met = await this.waitWithObserver(
        startedAt,
        timeoutMs,
        (remainingMs) => `(() => {
          const wantHidden = ${hidden};
          const check = () => {
            const el = document.querySelector(${selector});
            if (!el) return wantHidden;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            const visible = r.width > 0 && r.height > 0 && s.visibility !== "hidden";
            return wantHidden ? !visible : visible;
          };
          if (check()) return true;
          if (${remainingMs} <= 0) return "timeout";
          return new Promise((resolve) => {
            let done = false;
            let coalesceTimer;
            let observer;
            let resizeObserver;
            let observedEl = null;
            const syncResizeTarget = () => {
              if (!resizeObserver) return;
              const el = document.querySelector(${selector});
              if (el !== observedEl) {
                if (observedEl) resizeObserver.unobserve(observedEl);
                observedEl = el;
                if (observedEl) resizeObserver.observe(observedEl);
              }
            };
            const finish = (value) => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              clearTimeout(coalesceTimer);
              observer?.disconnect();
              resizeObserver?.disconnect();
              document.removeEventListener("transitionend", schedule, true);
              document.removeEventListener("animationend", schedule, true);
              window.removeEventListener("pagehide", onUnload);
              resolve(value);
            };
            const onUnload = () => finish("navigated");
            const evaluate = () => {
              coalesceTimer = undefined;
              if (done) return;
              if (check()) finish(true);
              else syncResizeTarget();
            };
            const schedule = () => {
              if (done || coalesceTimer !== undefined) return;
              coalesceTimer = setTimeout(evaluate, 16);
            };
            const root = document.documentElement || document;
            if (typeof MutationObserver === "function" && root) {
              observer = new MutationObserver(schedule);
              observer.observe(root, { childList: true, subtree: true, attributes: true });
            }
            if (typeof ResizeObserver === "function") {
              resizeObserver = new ResizeObserver(schedule);
              syncResizeTarget();
            }
            document.addEventListener("transitionend", schedule, true);
            document.addEventListener("animationend", schedule, true);
            window.addEventListener("pagehide", onUnload, { once: true });
            const timer = setTimeout(() => finish(check() ? true : "timeout"), ${remainingMs});
          });
        })()`,
      );
      return { met, waited, elapsedMs: Date.now() - startedAt };
    }
    if (condition.ref !== undefined) {
      const waited = `${hidden ? "hidden" : "visible"} ${condition.ref}`;
      const target = this.requireRef(condition.ref);
      const checkBoxModel = async (): Promise<boolean> => {
        try {
          const { model } = await this.host.cdp.send<{ model: { width: number; height: number } }>(
            "DOM.getBoxModel",
            { backendNodeId: target.backendNodeId },
          );
          const visible = model.width > 0 && model.height > 0;
          return hidden ? !visible : visible;
        } catch {
          return hidden;
        }
      };
      if (await checkBoxModel()) {
        return { met: true, waited, elapsedMs: Date.now() - startedAt };
      }
      while (!this.disposed) {
        const remaining = timeoutMs - (Date.now() - startedAt);
        if (remaining <= 0) {
          return { met: false, waited, elapsedMs: Date.now() - startedAt };
        }
        const navBefore = this.mainNavigations;
        let objectId: string | undefined;
        try {
          objectId = await this.resolveObjectId(target);
        } catch {
          return { met: hidden, waited, elapsedMs: Date.now() - startedAt };
        }
        const outcome = await this.runWaitScript(
          "Runtime.callFunctionOn",
          {
            objectId,
            functionDeclaration: `function (wantHidden, remainingMs) {
              const check = () => {
                if (!this.isConnected) return wantHidden;
                const r = this.getBoundingClientRect();
                const visible = r.width > 0 && r.height > 0;
                return wantHidden ? !visible : visible;
              };
              if (check()) return true;
              if (remainingMs <= 0) return "timeout";
              return new Promise((resolve) => {
                let done = false;
                let coalesceTimer;
                let observer;
                let resizeObserver;
                const doc = this.ownerDocument || document;
                const win = doc.defaultView || window;
                const finish = (value) => {
                  if (done) return;
                  done = true;
                  clearTimeout(timer);
                  clearTimeout(coalesceTimer);
                  observer?.disconnect();
                  resizeObserver?.disconnect();
                  win.removeEventListener("pagehide", onUnload);
                  resolve(value);
                };
                const onUnload = () => finish("navigated");
                const evaluate = () => {
                  coalesceTimer = undefined;
                  if (done) return;
                  if (check()) finish(true);
                };
                const schedule = () => {
                  if (done || coalesceTimer !== undefined) return;
                  coalesceTimer = setTimeout(evaluate, 16);
                };
                const root = doc.documentElement || doc;
                if (typeof win.MutationObserver === "function" && root) {
                  observer = new win.MutationObserver(schedule);
                  observer.observe(root, { childList: true, subtree: true, attributes: true });
                }
                if (typeof win.ResizeObserver === "function") {
                  resizeObserver = new win.ResizeObserver(schedule);
                  resizeObserver.observe(this);
                }
                win.addEventListener("pagehide", onUnload, { once: true });
                const timer = setTimeout(() => finish(check() ? true : "timeout"), remainingMs);
              });
            }`,
            arguments: [{ value: hidden }, { value: remaining }],
            awaitPromise: true,
            returnByValue: true,
          },
          remaining,
        );
        if (outcome === true) {
          return { met: true, waited, elapsedMs: Date.now() - startedAt };
        }
        if (outcome === "timeout" || outcome === "disposed") {
          return { met: false, waited, elapsedMs: Date.now() - startedAt };
        }
        if (outcome === "navigated" || this.mainNavigations !== navBefore) {
          return { met: hidden, waited, elapsedMs: Date.now() - startedAt };
        }
        if (await checkBoxModel()) {
          return { met: true, waited, elapsedMs: Date.now() - startedAt };
        }
        await sleep(Math.min(WAIT_POLL_MS, Math.max(0, timeoutMs - (Date.now() - startedAt))));
      }
      return { met: false, waited, elapsedMs: Date.now() - startedAt };
    }
    if (condition.url !== undefined) {
      const waited = `url ${condition.url}`;
      const pattern = condition.url.includes("*")
        ? new RegExp(
            `^${condition.url
              .split("*")
              .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"))
              .join(".*")}$`,
            "u",
          )
        : undefined;
      const matchesUrl = async () => {
        const { url } = await this.host.getState();
        return pattern ? pattern.test(url) : url.includes(condition.url!);
      };
      while (!this.disposed) {
        if (await matchesUrl().catch(() => false)) {
          return { met: true, waited, elapsedMs: Date.now() - startedAt };
        }
        const remaining = timeoutMs - (Date.now() - startedAt);
        if (remaining <= 0) {
          return { met: false, waited, elapsedMs: Date.now() - startedAt };
        }
        // Wake immediately on CDP navigation events; keep a relaxed fallback in case a host
        // updates URL state without emitting CDP navigation notifications.
        const reason = await this.waitForSignal(
          [this.navigationListeners, this.loadListeners],
          Math.min(remaining, 500),
        );
        if (reason === "disposed") break;
      }
      return { met: false, waited, elapsedMs: Date.now() - startedAt };
    }
    const waited = "load";
    const isLoaded = async () => {
      const state = await this.host.getState();
      if (state.isLoading) return false;
      const { value } = await this.evaluateQuiet("document.readyState");
      return value === "complete";
    };
    while (!this.disposed) {
      if (await isLoaded().catch(() => false)) {
        return { met: true, waited, elapsedMs: Date.now() - startedAt };
      }
      const remaining = timeoutMs - (Date.now() - startedAt);
      if (remaining <= 0) {
        return { met: false, waited, elapsedMs: Date.now() - startedAt };
      }
      const reason = await this.waitForSignal([this.loadListeners], Math.min(remaining, 250));
      if (reason === "disposed") break;
    }
    return { met: false, waited, elapsedMs: Date.now() - startedAt };
  }

  private async waitWithObserver(
    startedAt: number,
    timeoutMs: number,
    buildExpression: (remainingMs: number) => string,
  ): Promise<boolean> {
    while (!this.disposed) {
      const remaining = Math.max(0, timeoutMs - (Date.now() - startedAt));
      const outcome = await this.runWaitScript(
        "Runtime.evaluate",
        {
          expression: buildExpression(remaining),
          awaitPromise: true,
          returnByValue: true,
        },
        remaining,
      );
      if (outcome === true) return true;
      if (outcome === "timeout" || outcome === "disposed") return false;
      const afterRemaining = timeoutMs - (Date.now() - startedAt);
      if (afterRemaining <= 0) return false;
      if (outcome === "navigated" || outcome === "error") {
        // Wait briefly for the next document to commit/load before reinstalling the observer.
        const reason = await this.waitForSignal(
          [this.navigationListeners, this.loadListeners],
          Math.min(afterRemaining, WAIT_POLL_MS),
        );
        if (reason === "disposed") return false;
      } else {
        await sleep(Math.min(WAIT_POLL_MS, afterRemaining));
      }
    }
    return false;
  }

  private async runWaitScript(
    method: "Runtime.evaluate" | "Runtime.callFunctionOn",
    params: Record<string, unknown>,
    remainingMs: number,
  ): Promise<unknown> {
    if (this.disposed) return "disposed";
    const guardMs = remainingMs + 250;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onDispose: (() => void) | undefined;
    const guard = new Promise<"timeout" | "disposed">((resolve) => {
      onDispose = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve("disposed");
      };
      this.disposeListeners.add(onDispose);
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve("timeout");
      }, guardMs);
      timer.unref?.();
    });
    const scriptCall = this.runScript(method, params)
      .then((response) => (response.exceptionDetails ? "error" : response.result.value))
      .catch(() => "error");
    try {
      const outcome = await Promise.race([scriptCall, guard]);
      settled = true;
      return outcome;
    } finally {
      clearTimeout(timer);
      if (onDispose) this.disposeListeners.delete(onDispose);
    }
  }

  private async evaluateQuiet(expression: string): Promise<{ value: unknown }> {
    const response = await this.runScript("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    return { value: response.exceptionDetails ? undefined : response.result.value };
  }

  consoleMessages(options: { level?: ConsoleLevel; limit: number }): {
    messages: ConsoleEntry[];
    truncated: boolean;
    dropped: number;
  } {
    const matching = this.consoleLog
      .values()
      .filter((entry) => !options.level || consoleLevelAtLeast(entry.level, options.level));
    return {
      messages: matching.slice(-options.limit),
      truncated: matching.length > options.limit,
      dropped: this.consoleLog.dropped,
    };
  }

  networkRequests(options: { urlContains?: string; limit: number }): {
    requests: Array<Omit<NetworkEntry, "requestHeaders" | "responseHeaders" | "hasPostData">>;
    truncated: boolean;
    dropped: number;
  } {
    const matching = this.networkLog
      .values()
      .filter((entry) => !options.urlContains || entry.url.includes(options.urlContains));
    return {
      requests: matching
        .slice(-options.limit)
        .map(
          ({ requestHeaders: _request, responseHeaders: _response, hasPostData: _post, ...rest }) =>
            rest,
        ),
      truncated: matching.length > options.limit,
      dropped: this.networkLog.dropped,
    };
  }

  async networkRequest(options: {
    requestId: string;
    includeRequestBody: boolean;
    includeResponseBody: boolean;
    maxBodyChars?: number;
  }): Promise<Record<string, unknown>> {
    const entry = this.networkLog.get(options.requestId);
    if (!entry) {
      throw new Error(
        `Unknown request ${options.requestId} for this tab's current document. List requests again with network.list.`,
      );
    }
    const maxChars = Math.min(MAX_BODY_CHARS, Math.max(1, options.maxBodyChars ?? MAX_BODY_CHARS));
    const clipBody = (body: string) =>
      body.length > maxChars
        ? { text: body.slice(0, maxChars), truncated: true, totalChars: body.length }
        : { text: body, truncated: false, totalChars: body.length };
    const result: Record<string, unknown> = { ...entry };
    delete result.hasPostData;
    if (options.includeRequestBody && entry.hasPostData) {
      try {
        const { postData } = await this.host.cdp.send<{ postData: string }>(
          "Network.getRequestPostData",
          { requestId: entry.id },
        );
        result.requestBody = clipBody(postData);
      } catch (error) {
        result.requestBody = {
          unavailable: error instanceof Error ? error.message : String(error),
        };
      }
    }
    if (options.includeResponseBody && entry.state === "completed") {
      try {
        const body = await this.host.cdp.send<{ body: string; base64Encoded: boolean }>(
          "Network.getResponseBody",
          { requestId: entry.id },
        );
        result.responseBody = body.base64Encoded
          ? { base64: true, bytes: Math.floor((body.body.length * 3) / 4) }
          : clipBody(body.body);
      } catch (error) {
        result.responseBody = {
          unavailable: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return result;
  }

  downloads(): readonly PageDownload[] {
    return this.host.downloads();
  }

  async handleDialog(action: "accept" | "dismiss", promptText?: string): Promise<PageDialog> {
    const dialog = this.dialogStore;
    if (!dialog) throw new Error("No dialog is open in this tab.");
    await this.host.cdp.send("Page.handleJavaScriptDialog", {
      accept: action === "accept",
      ...(promptText !== undefined ? { promptText } : {}),
    });
    this.dialogStore = undefined;
    return dialog;
  }

  requireRef(ref: string): ElementRefTarget {
    const target = this.refs.resolve(ref);
    if (!target) {
      throw new Error(
        `Unknown ref ${ref} for this tab's current document. Take a new snapshot and use its refs.`,
      );
    }
    return target;
  }

  private async resolveObjectId(target: ElementRefTarget): Promise<string> {
    try {
      const { object } = await this.host.cdp.send<{ object: CdpRemoteObject }>("DOM.resolveNode", {
        backendNodeId: target.backendNodeId,
      });
      if (!object.objectId) throw new Error("no object id");
      return object.objectId;
    } catch {
      throw new Error("The element is no longer in the page. Take a new snapshot.");
    }
  }

  private async callOn<T>(
    target: ElementRefTarget,
    functionDeclaration: string,
    args: unknown[] = [],
  ): Promise<T> {
    const objectId = await this.resolveObjectId(target);
    const response = await this.runScript("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration,
      arguments: args.map((value) => ({ value })),
      awaitPromise: true,
      returnByValue: true,
    });
    if (response.exceptionDetails) {
      throw new Error(describeCdpException(response.exceptionDetails).replace(/^Error: /u, ""));
    }
    return response.result.value as T;
  }

  private async input<T = unknown>(
    ref: string,
    action: string,
    options: Record<string, unknown> = {},
    extraObjects: Record<string, string> = {},
  ): Promise<T> {
    const objectId = await this.resolveObjectId(this.requireRef(ref));
    const keys = Object.keys(extraObjects);
    // Element arguments arrive as objectIds and are merged into the options object in the page.
    const declaration = `function (action, options, ...elements) {
      const keys = ${JSON.stringify(keys)};
      keys.forEach((key, index) => { options[key] = elements[index]; });
      return (${PAGE_INPUT_SOURCE})(this, action, options);
    }`;
    const response = await this.runScript(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: declaration,
        arguments: [
          { value: action },
          { value: options },
          ...keys.map((key) => ({ objectId: extraObjects[key] })),
        ],
        awaitPromise: true,
        returnByValue: true,
      },
      { allowDialog: true },
    );
    if (response.exceptionDetails) {
      throw new Error(describeCdpException(response.exceptionDetails).replace(/^Error: /u, ""));
    }
    return response.result.value as T;
  }

  /** Lets navigation or rendering started by an input settle before the result is read. */
  private async settle(): Promise<void> {
    await sleep(WAIT_POLL_MS);
    await this.waitForLoad(LOAD_TIMEOUT_MS);
  }

  async click(
    ref: string,
    options: { button?: "left" | "right" | "middle"; count?: 1 | 2; modifiers?: KeyModifier[] },
  ): Promise<void> {
    await this.input(ref, "click", {
      ...(options.button ? { button: options.button } : {}),
      ...(options.count ? { count: options.count } : {}),
      ...(options.modifiers ? { modifiers: options.modifiers } : {}),
    });
    await this.settle();
  }

  async hover(ref: string): Promise<void> {
    await this.input(ref, "hover");
  }

  async drag(fromRef: string, toRef: string): Promise<boolean> {
    const toObject = await this.resolveObjectId(this.requireRef(toRef));
    const outcome = await this.input<{ dropped: boolean }>(fromRef, "drag", {}, { to: toObject });
    await this.settle();
    return outcome.dropped;
  }

  async scroll(options: { deltaX: number; deltaY: number; ref?: string }): Promise<Point> {
    const outcome = options.ref
      ? await this.input<Point>(options.ref, "scroll", {
          deltaX: options.deltaX,
          deltaY: options.deltaY,
          atElement: true,
        })
      : await this.scrollPage(options.deltaX, options.deltaY);
    await sleep(WAIT_POLL_MS);
    return outcome;
  }

  private async scrollPage(deltaX: number, deltaY: number): Promise<Point> {
    const response = await this.runScript(
      "Runtime.evaluate",
      {
        expression: `(${PAGE_INPUT_SOURCE})(document.documentElement, "scroll", ${JSON.stringify({ deltaX, deltaY })})`,
        returnByValue: true,
      },
      { allowDialog: true },
    );
    if (response.exceptionDetails) {
      throw new Error(describeCdpException(response.exceptionDetails));
    }
    return response.result.value as Point;
  }

  async press(keyChord: string, ref?: string): Promise<void> {
    const chord = parseKeyChord(keyChord);
    const options = { key: chord.key.key, code: chord.key.code, modifiers: chord.modifiers };
    if (ref) {
      await this.input(ref, "press", { ...options, focus: true });
    } else {
      const response = await this.runScript(
        "Runtime.evaluate",
        {
          expression: `(${PAGE_INPUT_SOURCE})(document.activeElement ?? document.body, "press", ${JSON.stringify(options)})`,
          returnByValue: true,
        },
        { allowDialog: true },
      );
      if (response.exceptionDetails) {
        throw new Error(describeCdpException(response.exceptionDetails));
      }
    }
    await this.settle();
  }

  async type(text: string, ref?: string): Promise<void> {
    if (ref) {
      await this.input(ref, "type", { text, focus: true });
    } else {
      const response = await this.runScript(
        "Runtime.evaluate",
        {
          expression: `(${PAGE_INPUT_SOURCE})(document.activeElement ?? document.body, "type", ${JSON.stringify({ text })})`,
          returnByValue: true,
        },
        { allowDialog: true },
      );
      if (response.exceptionDetails) {
        throw new Error(describeCdpException(response.exceptionDetails));
      }
    }
    await this.settle();
  }

  async fill(ref: string, value: string): Promise<void> {
    await this.input(ref, "fill", { value });
  }

  async select(ref: string, values: string[]): Promise<string[]> {
    return this.callOn<string[]>(
      this.requireRef(ref),
      `function (values) {
        if (this.tagName !== "SELECT") throw new Error("The element is not a dropdown (select).");
        if (values.length > 1 && !this.multiple) throw new Error("This dropdown accepts one value.");
        const options = [...this.options];
        const chosen = values.map((wanted) => {
          const option = options.find((item) => item.value === wanted) ?? options.find((item) => item.label.trim() === wanted);
          if (!option) throw new Error("No option with value or label " + JSON.stringify(wanted) + ". Options: " + JSON.stringify(options.slice(0, 50).map((item) => item.value)));
          return option;
        });
        for (const option of options) option.selected = chosen.includes(option);
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return chosen.map((option) => option.value);
      }`,
      [values],
    );
  }

  async check(ref: string, checked: boolean): Promise<boolean> {
    const target = this.requireRef(ref);
    const readChecked = () =>
      this.callOn<boolean | null>(
        target,
        `function () {
          if (this.tagName === "INPUT" && (this.type === "checkbox" || this.type === "radio")) return this.checked;
          const aria = this.getAttribute("aria-checked");
          return aria === null ? null : aria === "true";
        }`,
      );
    const current = await readChecked();
    if (current === null)
      throw new Error("The element is not a checkbox, radio button, or switch.");
    if (current === checked) return current;
    if (!checked) {
      const isRadio = await this.callOn<boolean>(
        target,
        `function () { return this.type === "radio" || this.getAttribute("role") === "radio"; }`,
      );
      if (isRadio) throw new Error("A radio button cannot be unchecked; check another option.");
    }
    await this.click(ref, {});
    const after = await readChecked();
    if (after !== checked) throw new Error(`Clicking ${ref} did not change its checked state.`);
    return after;
  }

  async uploadFiles(ref: string, paths: string[]): Promise<void> {
    const target = this.requireRef(ref);
    // A button or label that opens a file chooser needs a trusted click, so its file input is
    // located instead: the element itself, a label's control, or a file input inside or next to it.
    const input = await this.callOnObject(
      target,
      `function () {
        const isFile = (node) => node instanceof HTMLInputElement && node.type === "file";
        if (isFile(this)) return this;
        if (this instanceof HTMLLabelElement && isFile(this.control)) return this.control;
        const inside = this.querySelector?.("input[type=file]");
        if (inside) return inside;
        let node = this.parentElement;
        for (let level = 0; node && level < ${FILE_INPUT_ANCESTOR_LEVELS}; level += 1, node = node.parentElement) {
          const near = node.querySelectorAll("input[type=file]");
          if (near.length === 1) return near[0];
          if (near.length > 1) break;
        }
        throw new Error("No file input belongs to this element. Use the ref of an input[type=file] or its label.");
      }`,
    );
    const { node } = await this.host.cdp.send<{ node: { backendNodeId: number } }>(
      "DOM.describeNode",
      { objectId: input.objectId },
    );
    const multiple = await this.callOn<boolean>(
      { backendNodeId: node.backendNodeId, frameId: target.frameId },
      "function () { return this.multiple; }",
    );
    if (paths.length > 1 && !multiple) throw new Error("This file input accepts one file.");
    await this.host.cdp.send("DOM.setFileInputFiles", {
      files: paths,
      backendNodeId: node.backendNodeId,
    });
  }

  private async callOnObject(
    target: ElementRefTarget,
    functionDeclaration: string,
  ): Promise<CdpRemoteObject & { objectId: string }> {
    const objectId = await this.resolveObjectId(target);
    const response = await this.runScript("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration,
      returnByValue: false,
    });
    if (response.exceptionDetails || !response.result.objectId) {
      throw new Error(
        response.exceptionDetails
          ? describeCdpException(response.exceptionDetails).replace(/^Error: /u, "")
          : "The element returned nothing.",
      );
    }
    return response.result as CdpRemoteObject & { objectId: string };
  }

  async dropFiles(ref: string, files: Array<{ name: string; type: string; base64: string }>) {
    await this.input(ref, "drop-files", { files });
    await this.settle();
  }
}
