import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  installPreparedExtensionDirectory,
  type ExtensionStateStore,
} from "@spiritagent/extensions";
import {
  ALL_EXTENSION_HOST_CAPABILITIES,
  ExtensionHostBridgeClient,
  type ExtensionHostCapability,
  type ExtensionHostCapabilityAdapter,
} from "@spiritagent/sessions/host/extension-host-bridge-client";
import type {
  DesktopExtensionWebViewChange,
  DesktopExtensionWebViewDebugger,
  DesktopExtensionWebViewDownload,
  DesktopExtensionWebViewListing,
} from "@spiritagent/sessions/host/extension-web-view-contracts";
import type { DesktopExtensionViewSession } from "@spiritagent/sessions/host/extension-host-adapter";

import { readCurrentToken } from "../src/auth-token.js";
import { ServerRpcClient, ServerRpcError } from "../src/client.js";
import { startDaemon } from "../src/daemon.js";
import {
  ExtensionHostBridge,
  HostCapabilityUnavailableError,
} from "../src/extension-host-bridge.js";
import { DaemonExtensionRuntime } from "../src/extension-runtime.js";

function createMemoryStateStore(): {
  store: ExtensionStateStore;
  secrets: Map<string, string>;
  settings: Map<string, Record<string, string | number | boolean | null>>;
} {
  const secrets = new Map<string, string>();
  const settings = new Map<string, Record<string, string | number | boolean | null>>();
  return {
    secrets,
    settings,
    store: {
      async loadSettings(extensionId) {
        return { ...settings.get(extensionId) };
      },
      async saveSettings(extensionId, values) {
        settings.set(extensionId, { ...values });
      },
      async loadSecret(extensionId, key) {
        return secrets.get(`${extensionId}::${key}`);
      },
      async saveSecret(extensionId, key, value) {
        secrets.set(`${extensionId}::${key}`, value);
      },
      async deleteSecret(extensionId, key) {
        secrets.delete(`${extensionId}::${key}`);
      },
      async hasSecret(extensionId, key) {
        return secrets.has(`${extensionId}::${key}`);
      },
    },
  };
}

async function createTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

async function writeFixtureExtension(
  packageDir: string,
  options: {
    name: string;
    markerFile: string;
    withMcp?: boolean;
    withLinkHandlers?: Array<{ id: string; tab: string; origins: string[] }>;
    messages?: Record<string, Record<string, unknown>>;
    mainSource: string;
  },
): Promise<void> {
  await mkdir(path.join(packageDir, ".spirit"), { recursive: true });
  await mkdir(path.join(packageDir, "views"), { recursive: true });
  await mkdir(path.join(packageDir, "tabs"), { recursive: true });
  await mkdir(path.join(packageDir, "icons"), { recursive: true });
  await writeFile(
    path.join(packageDir, "package.json"),
    JSON.stringify({ name: options.name, version: "1.0.0", type: "module", main: "index.mjs" }),
  );
  await writeFile(path.join(packageDir, "views", "dialog.html"), "<h1>Dialog</h1>");
  await writeFile(path.join(packageDir, "tabs", "main.html"), "<h1>Tab</h1>");
  await writeFile(path.join(packageDir, "icons", "tab.svg"), "<svg></svg>");
  await writeFile(
    path.join(packageDir, "index.mjs"),
    options.mainSource.replaceAll("__MARKER_FILE__", JSON.stringify(options.markerFile)),
  );
  if (options.withMcp) {
    await writeFile(
      path.join(packageDir, "mcp.json"),
      JSON.stringify({
        servers: {
          [options.name]: {
            transport: {
              type: "extension",
              extensionId: `personal/${options.name}`,
              server: options.name,
            },
          },
        },
      }),
    );
  }
  await writeFile(
    path.join(packageDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: options.name,
      version: "1.0.0",
      sourceId: "personal",
      defaultLocale: "en-US",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      messages: options.messages ?? {
        "en-US": {
          metadata: { displayName: `Fixture ${options.name}`, description: "Fixture extension." },
          tabs: { main: { name: "Main Tab" } },
          views: { dialog: { title: "Dialog" } },
          mcp: { [options.name]: { displayName: `MCP ${options.name}` } },
        },
        "zh-Hans-CN": {
          metadata: { displayName: `测试扩展 ${options.name}`, description: "测试描述。" },
          tabs: { main: { name: "主标签页" } },
          views: { dialog: { title: "对话框" } },
          mcp: { [options.name]: { displayName: `MCP ${options.name}` } },
        },
      },
      manifest: {
        supportedHosts: ["desktop", "cli"],
        requestedCapabilities: [
          "ui",
          "settings",
          "secret-storage",
          "desktop-webview-display",
          "desktop-webview-control",
          "desktop-webview-script",
          "desktop-webview-debugger",
          ...(options.withMcp ? ["mcp"] : []),
        ],
        secretSlots: ["token"],
        settingsSchema: [
          {
            key: "mode",
            type: "string",
            title: { message: "metadata.displayName" },
            defaultValue: "default",
          },
        ],
        contributes: {
          authorizations: [
            {
              id: "ping-ui",
              displayName: { message: "metadata.displayName" },
              action: "ping-ui",
              secretSlots: ["token"],
            },
            {
              id: "probe-webviews",
              displayName: { message: "metadata.displayName" },
              action: "probe-webviews",
              secretSlots: ["token"],
            },
            {
              id: "read-settings",
              displayName: { message: "metadata.displayName" },
              action: "read-settings",
              secretSlots: ["token"],
            },
          ],
          ui: {
            views: [
              { id: "dialog", path: "views/dialog.html", title: { message: "views.dialog.title" } },
            ],
            tabs: [
              {
                id: "main",
                name: { message: "tabs.main.name" },
                path: "tabs/main.html",
                icon: { type: "file", path: "icons/tab.svg" },
              },
            ],
            ...(options.withLinkHandlers ? { linkHandlers: options.withLinkHandlers } : {}),
          },
          ...(options.withMcp
            ? {
                mcp: [
                  {
                    name: options.name,
                    displayName: { message: `mcp.${options.name}.displayName` },
                    transport: "extension",
                  },
                ],
              }
            : {}),
        },
      },
    }),
  );
}

interface FakeClientRecorder {
  openedUrls: string[];
  messageBoxes: unknown[];
  viewUpdates: unknown[];
  tabCalls: string[];
  triggerUpdates: Array<{ contributionId: string; patch: unknown }>;
  webViewCalls: string[];
  emitWebViewChange: (change: DesktopExtensionWebViewChange) => void;
  emitDebuggerEvent: (method: string, params: unknown) => void;
  emitDebuggerDetach: (reason: string) => void;
  setDebuggerDownloads: (downloads: DesktopExtensionWebViewDownload[]) => void;
  adapter: ExtensionHostCapabilityAdapter;
}

function createFakeHostAdapter(
  includeWebViews: boolean,
  viewAutoResolve: unknown = { accepted: true },
): FakeClientRecorder {
  const openedUrls: string[] = [];
  const messageBoxes: unknown[] = [];
  const viewUpdates: unknown[] = [];
  const tabCalls: string[] = [];
  const triggerUpdates: Array<{ contributionId: string; patch: unknown }> = [];
  const webViewCalls: string[] = [];
  const webViewListeners = new Set<(change: DesktopExtensionWebViewChange) => void>();
  const debuggerEventListeners = new Set<(method: string, params: unknown) => void>();
  const debuggerDetachListeners = new Set<(reason: string) => void>();
  let downloads: DesktopExtensionWebViewDownload[] = [];
  let viewSeq = 0;

  const baseState = (viewId: string, url = "https://example.test/") => ({
    viewId,
    url,
    title: "Example",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
  });

  const makeAdapter = (extensionId = ""): ExtensionHostCapabilityAdapter => {
    const base: ExtensionHostCapabilityAdapter = {
      async openExternal(url) {
        openedUrls.push(`${extensionId}:${url}`);
      },
      async showMessageBox(request) {
        messageBoxes.push({ extensionId, ...request });
      },
      ui: {
        async open(viewId, params): Promise<DesktopExtensionViewSession> {
          viewSeq += 1;
          const requestId = `view-req-${viewSeq}`;
          let resolveResult!: (value: unknown) => void;
          let settled = false;
          const result = new Promise<unknown>((resolve) => {
            resolveResult = resolve;
          });
          if (viewAutoResolve !== null) {
            queueMicrotask(() => {
              if (!settled) {
                settled = true;
                resolveResult({ viewId, params, resolved: viewAutoResolve });
              }
            });
          }
          return {
            requestId,
            result,
            update(nextParams) {
              viewUpdates.push({ requestId, params: nextParams });
            },
            close(closeResult) {
              if (!settled) {
                settled = true;
                resolveResult(closeResult);
              }
            },
          };
        },
      },
      automationTriggers: {
        async update(contributionId, patch) {
          triggerUpdates.push({ contributionId, patch });
        },
      },
      tabs: {
        async list() {
          tabCalls.push("list");
          return [
            {
              id: "tab-1",
              kind: "extension",
              extensionId,
              contributionId: "main",
              instanceId: "inst-1",
              channelId: "ch-1",
              scope: { kind: "window-shared" },
              windowId: "win-1",
              active: true,
            },
          ];
        },
        async open(request) {
          tabCalls.push(`open:${request.contributionId}`);
          return {
            id: "tab-new",
            kind: "extension",
            extensionId,
            contributionId: request.contributionId,
            instanceId: "inst-new",
            channelId: "ch-new",
            scope: { kind: "window-shared" },
          };
        },
        async focus(instanceId) {
          tabCalls.push(`focus:${instanceId}`);
        },
        async close(instanceId) {
          tabCalls.push(`close:${instanceId}`);
        },
        async update(instanceId, patch) {
          tabCalls.push(`update:${instanceId}:${patch.title ?? ""}`);
        },
        emit(instanceId, event, params) {
          tabCalls.push(`emit:${instanceId}:${event}:${JSON.stringify(params ?? null)}`);
        },
      },
      ...(includeWebViews
        ? {
            webViews: {
              async list(): Promise<DesktopExtensionWebViewListing[]> {
                webViewCalls.push("list");
                return [
                  {
                    viewId: "wv-1",
                    contributionId: "main",
                    instanceId: "inst-1",
                    windowId: "win-1",
                    state: baseState("wv-1"),
                  },
                ];
              },
              onChange(listener) {
                webViewCalls.push("onChange");
                webViewListeners.add(listener);
                return () => {
                  webViewCalls.push("onChange:unsub");
                  webViewListeners.delete(listener);
                };
              },
              async attachDebugger(viewId): Promise<DesktopExtensionWebViewDebugger> {
                webViewCalls.push(`attachDebugger:${viewId}`);
                return {
                  async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
                    webViewCalls.push(`debugger.send:${method}`);
                    return { echoed: method, params } as T;
                  },
                  onEvent(listener) {
                    debuggerEventListeners.add(listener);
                    return () => debuggerEventListeners.delete(listener);
                  },
                  onDetach(listener) {
                    debuggerDetachListeners.add(listener);
                    return () => debuggerDetachListeners.delete(listener);
                  },
                  downloads() {
                    return downloads.map((item) => ({ ...item }));
                  },
                  async detach() {
                    webViewCalls.push(`debugger.detach:${viewId}`);
                  },
                };
              },
              async navigate(viewId, url) {
                webViewCalls.push(`navigate:${viewId}:${url}`);
                return baseState(viewId, url);
              },
              async goBack(viewId) {
                webViewCalls.push(`goBack:${viewId}`);
                return baseState(viewId);
              },
              async goForward(viewId) {
                webViewCalls.push(`goForward:${viewId}`);
                return baseState(viewId);
              },
              async reload(viewId) {
                webViewCalls.push(`reload:${viewId}`);
                return baseState(viewId);
              },
              async getState(viewId) {
                webViewCalls.push(`getState:${viewId}`);
                return baseState(viewId);
              },
              async capture(viewId) {
                webViewCalls.push(`capture:${viewId}`);
                return "data:image/png;base64,AAAA";
              },
              async executeScript(viewId, code) {
                webViewCalls.push(`executeScript:${viewId}:${code}`);
                return { evaluated: code };
              },
              async insertCss(viewId, css) {
                webViewCalls.push(`insertCss:${viewId}:${css}`);
                return "css-key-1";
              },
              async removeCss(viewId, cssKey) {
                webViewCalls.push(`removeCss:${viewId}:${cssKey}`);
              },
            },
          }
        : {}),
      forExtension: (nextExtensionId) => makeAdapter(nextExtensionId) as never,
    };
    return base;
  };

  return {
    openedUrls,
    messageBoxes,
    viewUpdates,
    tabCalls,
    triggerUpdates,
    webViewCalls,
    emitWebViewChange: (change) => {
      for (const listener of webViewListeners) listener(change);
    },
    emitDebuggerEvent: (method, params) => {
      for (const listener of debuggerEventListeners) listener(method, params);
    },
    emitDebuggerDetach: (reason) => {
      for (const listener of debuggerDetachListeners) listener(reason);
    },
    setDebuggerDownloads: (next) => {
      downloads = next;
    },
    adapter: makeAdapter(),
  };
}

describe("ExtensionHostBridge capability routing", () => {
  it("routes all 6 capabilities on full client, rejects webViews on 5-capability client, and rejects headless", async () => {
    const bridge = new ExtensionHostBridge();
    const proxy = bridge.createHostProxy("personal/demo");

    // 1. Headless mode: every capability fails with HostCapabilityUnavailableError.
    await expect(proxy.openExternal("https://example.test")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof HostCapabilityUnavailableError &&
        err.code === "HOST_CAPABILITY_UNAVAILABLE" &&
        err.capability === "openExternal",
    );
    await expect(proxy.showMessageBox({ title: "Hi", message: "Msg" })).rejects.toBeInstanceOf(
      HostCapabilityUnavailableError,
    );
    await expect(proxy.ui.open("dialog")).rejects.toBeInstanceOf(HostCapabilityUnavailableError);
    await expect(proxy.tabs.list()).rejects.toBeInstanceOf(HostCapabilityUnavailableError);
    await expect(proxy.webViews.list()).rejects.toBeInstanceOf(HostCapabilityUnavailableError);
    expect(() => proxy.webViews.onChange(() => {})).toThrow(HostCapabilityUnavailableError);

    // 2. Wire a 5-capability client (no webViews) through ExtensionHostBridgeClient.
    const webRecorder = createFakeHostAdapter(false);
    const webCapabilities: ExtensionHostCapability[] = [
      "ui",
      "tabs",
      "showMessageBox",
      "openExternal",
      "automationTriggers",
    ];
    const webListeners = new Set<(n: { method: string; params?: unknown }) => void>();
    const webBridgeClient = new ExtensionHostBridgeClient({
      clientId: "web-client",
      capabilities: webCapabilities,
      resolveAdapter: () => webRecorder.adapter,
    });
    await webBridgeClient.attach({
      async call(method, params) {
        const record = (params ?? {}) as Record<string, unknown>;
        if (method === "extensionHost.attach") {
          bridge.attachClient(
            {
              clientId: "web-client",
              notify: (m, p) => {
                for (const listener of webListeners) listener({ method: m, params: p });
              },
            },
            record.capabilities as ExtensionHostCapability[],
          );
        } else if (method === "extensionHost.detach") {
          bridge.detachClient("web-client");
        } else if (method === "extensionHost.reply") {
          bridge.handleReply("web-client", record as never);
        } else if (method === "extensionHost.event") {
          bridge.handleClientEvent("web-client", record as never);
        }
        return null as never;
      },
      onNotification(listener) {
        webListeners.add(listener);
        return () => webListeners.delete(listener);
      },
      onDisconnect: () => () => {},
      close() {},
    });

    await proxy.openExternal("https://spirit.test");
    await proxy.showMessageBox({ title: "Notice", message: "Hello" });
    const viewSession = await proxy.ui.open("dialog", { step: 1 });
    expect(await viewSession.result).toEqual({
      viewId: "dialog",
      params: { step: 1 },
      resolved: { accepted: true },
    });
    const tabs = await proxy.tabs.list();
    expect(tabs).toHaveLength(1);
    await proxy.automationTriggers.update("trig-1", { name: "Updated" });
    expect(webRecorder.openedUrls).toEqual(["personal/demo:https://spirit.test"]);
    expect(webRecorder.messageBoxes).toHaveLength(1);
    expect(webRecorder.triggerUpdates).toEqual([
      { contributionId: "trig-1", patch: { name: "Updated" } },
    ]);

    // webViews must still throw HostCapabilityUnavailableError on the 5-cap client.
    await expect(proxy.webViews.list()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof HostCapabilityUnavailableError &&
        err.code === "HOST_CAPABILITY_UNAVAILABLE" &&
        err.capability === "webViews",
    );
    await expect(proxy.webViews.navigate("wv-1", "https://example.test")).rejects.toBeInstanceOf(
      HostCapabilityUnavailableError,
    );
    expect(() => proxy.webViews.onChange(() => {})).toThrow(HostCapabilityUnavailableError);

    // 3. Attach a 6-capability client (Desktop): webViews now succeeds; preferred client routing works.
    const desktopRecorder = createFakeHostAdapter(true, null);
    const desktopListeners = new Set<(n: { method: string; params?: unknown }) => void>();
    const desktopBridgeClient = new ExtensionHostBridgeClient({
      clientId: "desktop-client",
      capabilities: ALL_EXTENSION_HOST_CAPABILITIES,
      resolveAdapter: () => desktopRecorder.adapter,
    });
    await desktopBridgeClient.attach({
      async call(method, params) {
        const record = (params ?? {}) as Record<string, unknown>;
        if (method === "extensionHost.attach") {
          bridge.attachClient(
            {
              clientId: "desktop-client",
              notify: (m, p) => {
                for (const listener of desktopListeners) listener({ method: m, params: p });
              },
            },
            record.capabilities as ExtensionHostCapability[],
          );
        } else if (method === "extensionHost.detach") {
          bridge.detachClient("desktop-client");
        } else if (method === "extensionHost.reply") {
          bridge.handleReply("desktop-client", record as never);
        } else if (method === "extensionHost.event") {
          bridge.handleClientEvent("desktop-client", record as never);
        }
        return null as never;
      },
      onNotification(listener) {
        desktopListeners.add(listener);
        return () => desktopListeners.delete(listener);
      },
      onDisconnect: () => () => {},
      close() {},
    });

    // Preferring web-client still routes `openExternal` to web-client and falls back to desktop-client for `webViews`.
    const webPreferredProxy = bridge.createHostProxy("personal/demo", "web-client");
    await webPreferredProxy.openExternal("https://preferred.test");
    expect(webRecorder.openedUrls).toContain("personal/demo:https://preferred.test");
    expect(desktopRecorder.openedUrls).toEqual([]);

    const views = await webPreferredProxy.webViews.list();
    expect(views).toHaveLength(1);
    expect(views[0]?.viewId).toBe("wv-1");

    // Verify full webViews API including onChange, debugger send/onEvent/downloads/onDetach/detach, and view update/close.
    const desktopProxy = bridge.createHostProxy("personal/demo", "desktop-client");
    const manualView = await desktopProxy.ui.open("dialog", { step: "start" });
    manualView.update({ step: "loading" });
    manualView.close({ ok: "closed-by-daemon" });
    expect(await manualView.result).toEqual({ ok: "closed-by-daemon" });
    expect(desktopRecorder.viewUpdates).toEqual([
      { requestId: manualView.requestId, params: { step: "loading" } },
    ]);

    const receivedChanges: DesktopExtensionWebViewChange[] = [];
    const unsubscribe = desktopProxy.webViews.onChange((change) => receivedChanges.push(change));
    await expect.poll(() => desktopRecorder.webViewCalls.includes("onChange")).toBe(true);
    desktopRecorder.emitWebViewChange({
      kind: "state",
      view: views[0]!,
    });
    await expect.poll(() => receivedChanges.length).toBe(1);
    unsubscribe();
    await expect.poll(() => desktopRecorder.webViewCalls.includes("onChange:unsub")).toBe(true);

    const dbg = await desktopProxy.webViews.attachDebugger("wv-1");
    const dbgEvents: Array<{ method: string; params: unknown }> = [];
    const detachReasons: string[] = [];
    dbg.onEvent((method, params) => dbgEvents.push({ method, params }));
    dbg.onDetach((reason) => detachReasons.push(reason));

    desktopRecorder.setDebuggerDownloads([
      {
        id: "d1",
        url: "https://example.test/file.txt",
        filename: "file.txt",
        path: "/tmp/file.txt",
        mimeType: "text/plain",
        state: "completed",
        receivedBytes: 12,
        totalBytes: 12,
        startedAtMs: 1,
      },
    ]);
    const sendResult = await dbg.send<{ echoed: string }>("Runtime.evaluate", {
      expression: "1+1",
    });
    expect(sendResult.echoed).toBe("Runtime.evaluate");
    expect(dbg.downloads()).toHaveLength(1);
    expect(dbg.downloads()[0]?.filename).toBe("file.txt");

    desktopRecorder.emitDebuggerEvent("Page.loadEventFired", { timestamp: 42 });
    await expect.poll(() => dbgEvents.length).toBe(1);
    expect(dbgEvents[0]).toEqual({ method: "Page.loadEventFired", params: { timestamp: 42 } });

    desktopRecorder.emitDebuggerDetach("target_closed");
    await expect.poll(() => detachReasons).toEqual(["target_closed"]);

    expect((await desktopProxy.webViews.navigate("wv-1", "https://nav.test")).url).toBe(
      "https://nav.test",
    );
    expect((await desktopProxy.webViews.goBack("wv-1")).viewId).toBe("wv-1");
    expect((await desktopProxy.webViews.goForward("wv-1")).viewId).toBe("wv-1");
    expect((await desktopProxy.webViews.reload("wv-1")).viewId).toBe("wv-1");
    expect((await desktopProxy.webViews.getState("wv-1")).viewId).toBe("wv-1");
    expect(await desktopProxy.webViews.capture("wv-1")).toBe("data:image/png;base64,AAAA");
    expect(await desktopProxy.webViews.executeScript("wv-1", "1+1")).toEqual({ evaluated: "1+1" });
    expect(await desktopProxy.webViews.insertCss("wv-1", "body{}")).toBe("css-key-1");
    await desktopProxy.webViews.removeCss("wv-1", "css-key-1");

    await desktopBridgeClient.detach();
    await webBridgeClient.detach();
    bridge.dispose();
  });
});

describe("Daemon persistent HostExtensionManager + reverse Host RPC + extension MCP", () => {
  it("reuses a single HostExtensionManager across RPC & MCP, routes reverse RPC by capability, and deactivates cleanly on shutdown", async () => {
    const dataDir = await createTempDir("spirit-daemon-ext-data-");
    const workspaceRoot = await createTempDir("spirit-daemon-ext-ws-");
    const packageRoot = await createTempDir("spirit-daemon-ext-pkg-");
    const markerFile = path.join(dataDir, "lifecycle-events.log");
    const { store, secrets } = createMemoryStateStore();

    try {
      const pkgDir = path.join(packageRoot, "probe");
      await writeFixtureExtension(pkgDir, {
        name: "probe",
        markerFile,
        withMcp: true,
        withLinkHandlers: [{ id: "exact-gh", tab: "main", origins: ["https://github.com"] }],
        mainSource: `
import { appendFileSync } from "node:fs";
const MARKER = __MARKER_FILE__;
function log(line) { appendFileSync(MARKER, line + "\\n", "utf8"); }

export function activate(ctx) {
  log("activate:" + ctx.extension.id);
  return {
    actions: {
      "ping-ui": async (actionCtx) => {
        const session = await actionCtx.host.ui.open("dialog", { from: "action" });
        const result = await session.result;
        return { uiResult: result };
      },
      "probe-webviews": async (actionCtx) => {
        const views = await actionCtx.host.webViews.list();
        return { count: views.length, firstViewId: views[0]?.viewId };
      },
      "read-settings": async (actionCtx) => {
        return actionCtx.settings.getAll();
      },
    },
    async onTabRequest(req) {
      return { tabMethod: req.method, workspaceRoot: req.context.workspaceRoot };
    },
    async onViewRequest(req) {
      return { viewMethod: req.method, instanceId: req.instanceId };
    },
    async onOpenLink(req) {
      log("openLink:" + req.url);
      return req.url.includes("/pull/");
    },
    async onWebViewEvent(event) {
      log("webViewEvent:" + event.state.viewId + ":" + event.state.url);
    },
    mcpServers: {
      probe({ host }) {
        let transport;
        return {
          async connect(next) {
            transport = next;
            next.onmessage = async (raw) => {
              const reply = (payload) => void next.send({ jsonrpc: "2.0", id: raw.id, ...payload });
              if (raw.method === "initialize") {
                reply({
                  result: {
                    protocolVersion: raw.params?.protocolVersion,
                    capabilities: { tools: {} },
                    serverInfo: { name: "probe", version: "1.0.0" },
                  },
                });
                return;
              }
              if (raw.method === "tools/list") {
                reply({
                  result: {
                    tools: [
                      {
                        name: "list_webviews",
                        description: "List attached webviews via reverse RPC.",
                        inputSchema: { type: "object", properties: {} },
                      },
                    ],
                  },
                });
                return;
              }
              if (raw.method === "tools/call") {
                try {
                  const views = await host.webViews.list();
                  reply({
                    result: {
                      content: [{ type: "text", text: JSON.stringify({ views: views.map((v) => v.viewId) }) }],
                    },
                  });
                } catch (err) {
                  reply({
                    result: {
                      isError: true,
                      content: [
                        {
                          type: "text",
                          text: JSON.stringify({
                            code: err?.code ?? err?.domainError?.code ?? "ERROR",
                            message: err instanceof Error ? err.message : String(err),
                          }),
                        },
                      ],
                    },
                  });
                }
                return;
              }
              if (raw.id !== undefined) reply({ result: {} });
            };
            await next.start();
          },
          async close() {
            await transport?.close();
          },
        };
      },
    },
    dispose() {
      log("dispose:" + ctx.extension.id);
    },
  };
}
`,
      });

      await installPreparedExtensionDirectory(
        { spiritDataDir: dataDir },
        { preparedDirectoryPath: pkgDir },
      );
      secrets.set("personal/probe::token", "super-secret-value");

      // Create an empty built-in registry fixture so daemon startup doesn't copy real bundled extensions into tempDir.
      const builtInRoot = await createTempDir("spirit-daemon-empty-builtin-");
      await mkdir(path.join(builtInRoot, ".spirit"), { recursive: true });
      await writeFile(
        path.join(builtInRoot, ".spirit", "marketplace.json"),
        JSON.stringify({
          schemaVersion: 1,
          name: "built-in",
          displayName: "Built-in",
          extensions: [],
        }),
      );

      const extensionRuntime = new DaemonExtensionRuntime({
        spiritDataDir: dataDir,
        stateStore: store,
        builtInRegistryRoot: builtInRoot,
      });

      const daemon = await startDaemon({
        dataDir,
        version: "0.0.0-test",
        idleExitGraceMs: null,
        extensionRuntime,
        log: () => {},
      });

      const token = await readCurrentToken(dataDir);
      assert.ok(token);

      const clientA = new ServerRpcClient({ url: daemon.url, token });
      const clientB = new ServerRpcClient({ url: daemon.url, token });
      await clientA.connect();
      await clientB.connect();
      await clientA.call("server.initialize", { clientKind: "web", clientId: "client-a" });
      await clientB.call("server.initialize", { clientKind: "desktop", clientId: "client-b" });

      try {
        // Ensure hosted MCP targets are refreshed.
        await clientA.call("host.refreshExtensions", {});

        // Per-client localization without hostKind branching.
        const enList = (await clientA.call("host.listExtensions", { locale: "en-US" })) as Array<{
          id: string;
          displayName: string;
        }>;
        const zhList = (await clientA.call("host.listExtensions", {
          locale: "zh-Hans-CN",
        })) as Array<{
          id: string;
          displayName: string;
        }>;
        expect(enList.find((item) => item.id === "personal/probe")?.displayName).toBe(
          "Fixture probe",
        );
        expect(zhList.find((item) => item.id === "personal/probe")?.displayName).toBe(
          "测试扩展 probe",
        );

        // Resolve UI assets from Daemon's unified extension tree.
        const viewAsset = (await clientA.call("host.resolveExtensionUiAsset", {
          kind: "view",
          extensionId: "personal/probe",
          id: "dialog",
        })) as { filePath: string; extensionRoot: string } | null;
        expect(viewAsset?.filePath.endsWith(path.join("views", "dialog.html"))).toBe(true);

        const tabAsset = (await clientA.call("host.resolveExtensionUiAsset", {
          kind: "tab",
          extensionId: "personal/probe",
          id: "main",
        })) as { filePath: string; extensionRoot: string } | null;
        expect(tabAsset?.filePath.endsWith(path.join("tabs", "main.html"))).toBe(true);

        const iconAsset = (await clientA.call("host.resolveExtensionUiAsset", {
          kind: "icon",
          extensionId: "personal/probe",
          path: "icons/tab.svg",
        })) as { filePath: string; extensionRoot: string } | null;
        expect(iconAsset?.filePath.endsWith(path.join("icons", "tab.svg"))).toBe(true);

        // Headless action calling ui.open fails cleanly with HOST_CAPABILITY_UNAVAILABLE.
        await expect(
          clientA.call("host.invokeExtensionAction", {
            extensionId: "personal/probe",
            actionId: "ping-ui",
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof ServerRpcError &&
            err.domainError?.code === "HOST_CAPABILITY_UNAVAILABLE",
        );

        // Attach clientA with 5 capabilities (no webViews): ping-ui succeeds, probe-webviews fails with HOST_CAPABILITY_UNAVAILABLE.
        const recorderA = createFakeHostAdapter(false, { via: "client-a" });
        const bridgeClientA = new ExtensionHostBridgeClient({
          clientId: "client-a",
          capabilities: ["ui", "tabs", "showMessageBox", "openExternal", "automationTriggers"],
          resolveAdapter: () => recorderA.adapter,
        });
        await bridgeClientA.attach(clientA);

        const uiOutcome = (await clientA.call("host.invokeExtensionAction", {
          extensionId: "personal/probe",
          actionId: "ping-ui",
        })) as { uiResult: { resolved: { via: string } } };
        expect(uiOutcome.uiResult.resolved).toEqual({ via: "client-a" });

        await expect(
          clientA.call("host.invokeExtensionAction", {
            extensionId: "personal/probe",
            actionId: "probe-webviews",
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof ServerRpcError &&
            err.domainError?.code === "HOST_CAPABILITY_UNAVAILABLE",
        );

        // Extension-hosted MCP server runs directly in Daemon and fails cleanly with HOST_CAPABILITY_UNAVAILABLE when no webViews client is attached.
        const headlessMcpResult = (await clientA.call("host.mcp", {
          workspaceRoot,
          action: "callMcpTool",
          params: { server: "probe", tool: "list_webviews", argsJson: "{}" },
        })) as { content?: Array<{ text?: string }>; isError?: boolean };
        expect(JSON.stringify(headlessMcpResult)).toContain("HOST_CAPABILITY_UNAVAILABLE");

        // Attach clientB with all 6 capabilities (including webViews): both action and MCP tool succeed via reverse RPC!
        const recorderB = createFakeHostAdapter(true, { via: "client-b" });
        const bridgeClientB = new ExtensionHostBridgeClient({
          clientId: "client-b",
          capabilities: ALL_EXTENSION_HOST_CAPABILITIES,
          resolveAdapter: () => recorderB.adapter,
        });
        await bridgeClientB.attach(clientB);

        const webViewOutcome = (await clientB.call("host.invokeExtensionAction", {
          extensionId: "personal/probe",
          actionId: "probe-webviews",
        })) as { count: number; firstViewId: string };
        expect(webViewOutcome).toEqual({ count: 1, firstViewId: "wv-1" });

        const mcpResult = (await clientB.call("host.mcp", {
          workspaceRoot,
          action: "callMcpTool",
          params: { server: "probe", tool: "list_webviews", argsJson: "{}" },
        })) as unknown;
        expect(JSON.stringify(mcpResult)).toContain("wv-1");

        // Tab request, View request, Settings update, OpenLink, WebView event all run on the SAME single activated extension instance!
        const tabReply = await clientB.call("host.invokeExtensionTabRequest", {
          extensionId: "personal/probe",
          contributionId: "main",
          instanceId: "inst-1",
          method: "hello",
          context: { workspaceRoot, sessionKey: "s1", branch: "main" },
        });
        expect(tabReply).toEqual({ tabMethod: "hello", workspaceRoot });

        const viewReply = await clientB.call("host.invokeExtensionViewRequest", {
          extensionId: "personal/probe",
          viewId: "dialog",
          requestId: "req-1",
          method: "submit",
          context: { workspaceRoot, sessionKey: "s1", branch: "main" },
        });
        expect(viewReply).toEqual({ viewMethod: "submit", instanceId: "req-1" });

        await clientB.call("host.updateExtensionSettings", {
          id: "personal/probe",
          values: { mode: "custom" },
        });
        const settingsValues = await clientB.call("host.invokeExtensionAction", {
          extensionId: "personal/probe",
          actionId: "read-settings",
        });
        expect(settingsValues).toEqual({ mode: "custom" });

        expect(
          await clientB.call("host.openExtensionLink", {
            url: "https://github.com/SpiritAgents/spirit/pull/42",
          }),
        ).toBe(true);
        expect(
          await clientB.call("host.openExtensionLink", {
            url: "https://github.com/SpiritAgents/spirit",
          }),
        ).toBe(false);

        await clientB.call("host.dispatchExtensionWebViewEvent", {
          event: {
            extensionId: "personal/probe",
            contributionId: "main",
            instanceId: "inst-1",
            state: {
              viewId: "wv-1",
              url: "https://event.test/",
              title: "Event",
              isLoading: false,
              canGoBack: false,
              canGoForward: false,
            },
          },
        });

        // Verify the extension was activated ONLY ONCE across all RPC + MCP calls!
        const eventsBeforeShutdown = (await readFile(markerFile, "utf8")).trim().split("\n");
        expect(
          eventsBeforeShutdown.filter((line) => line === "activate:personal/probe"),
        ).toHaveLength(1);
        expect(eventsBeforeShutdown).toContain("webViewEvent:wv-1:https://event.test/");

        await bridgeClientA.detach();
        await bridgeClientB.detach();
      } finally {
        clientA.close();
        clientB.close();
        await daemon.close();
      }

      // Daemon shutdown cleanly called manager.deactivateAll() -> dispose() ran!
      const eventsAfterShutdown = (await readFile(markerFile, "utf8")).trim().split("\n");
      expect(eventsAfterShutdown.filter((line) => line === "dispose:personal/probe")).toHaveLength(
        1,
      );

      // Restart daemon and verify host.deleteExtension deactivates and deletes keyring secrets.
      const extensionRuntime2 = new DaemonExtensionRuntime({
        spiritDataDir: dataDir,
        stateStore: store,
        builtInRegistryRoot: builtInRoot,
      });
      const daemon2 = await startDaemon({
        dataDir,
        version: "0.0.0-test",
        idleExitGraceMs: null,
        extensionRuntime: extensionRuntime2,
        log: () => {},
      });
      const token2 = await readCurrentToken(dataDir);
      assert.ok(token2);
      const client2 = new ServerRpcClient({ url: daemon2.url, token: token2 });
      await client2.connect();
      try {
        await client2.call("host.invokeExtensionAction", {
          extensionId: "personal/probe",
          actionId: "read-settings",
        });
        expect(secrets.has("personal/probe::token")).toBe(true);
        await client2.call("host.deleteExtension", { id: "personal/probe" });
        expect(secrets.has("personal/probe::token")).toBe(false);
        const eventsAfterDelete = (await readFile(markerFile, "utf8")).trim().split("\n");
        expect(eventsAfterDelete.filter((line) => line === "dispose:personal/probe")).toHaveLength(
          2,
        );
      } finally {
        client2.close();
        await daemon2.close();
        await rm(builtInRoot, { recursive: true, force: true });
      }
    } finally {
      await Promise.all(
        [dataDir, workspaceRoot, packageRoot].map((dir) =>
          rm(dir, { recursive: true, force: true }),
        ),
      );
    }
  });

  it("guards detachClient by channel identity, preserves same-channel reattach, registers debugger in onReply, and enforces non-interactive timeouts (#10.6)", async () => {
    const bridge = new ExtensionHostBridge(() => {}, { callTimeoutMs: 40 });
    const sentA: Array<{ method: string; params: unknown }> = [];
    const sentB: Array<{ method: string; params: unknown }> = [];
    const channelA = {
      clientId: "desktop-1",
      notify(method: string, params: unknown) {
        sentA.push({ method, params });
      },
    };
    const channelB = {
      clientId: "desktop-1",
      notify(method: string, params: unknown) {
        sentB.push({ method, params });
      },
    };

    // 1. Reconnect race: channelB attaches with the same clientId before channelA closes
    bridge.attachClient(channelA, ["openExternal", "webViews", "showMessageBox"]);
    bridge.attachClient(channelB, ["openExternal", "webViews", "showMessageBox"]);
    // Closing channelA must NOT detach channelB
    bridge.detachClient("desktop-1", channelA);
    assert.equal(bridge.hasCapability("openExternal", "desktop-1"), true);

    // 2. attachDebugger registers synchronously in onReply so immediate detach is not lost
    const proxy = bridge.createHostProxy("personal/test", "desktop-1");
    const attachPromise = proxy.webViews.attachDebugger("view-1");
    const attachCall = sentB.find(
      (entry) => (entry.params as { method?: string })?.method === "webViews.attachDebugger",
    );
    assert.ok(attachCall);
    const attachCallId = (attachCall.params as { callId: string }).callId;
    bridge.handleReply("desktop-1", {
      callId: attachCallId,
      ok: true,
      result: { debuggerId: "dbg-early", downloads: [] },
    });
    // Emit immediate detach synchronously right after handleReply before awaiting attachPromise
    bridge.handleClientEvent("desktop-1", {
      kind: "webViews.debugger.detach",
      debuggerId: "dbg-early",
      reason: "target-closed",
    });
    const dbg = await attachPromise;
    await assert.rejects(() => dbg.send("Runtime.evaluate"), /detached/);

    // 3. Same-channel re-attach preserves live subscriptions/sessions
    const changes: DesktopExtensionWebViewChange[] = [];
    const unsub = proxy.webViews.onChange((change) => changes.push(change));
    const subCall = sentB.find(
      (entry) => (entry.params as { method?: string })?.method === "webViews.subscribe",
    );
    assert.ok(subCall);
    const subId = (subCall.params as { params: { subscriptionId: string } }).params.subscriptionId;
    bridge.handleReply("desktop-1", {
      callId: (subCall.params as { callId: string }).callId,
      ok: true,
      result: null,
    });
    bridge.attachClient(channelB, ["openExternal", "webViews", "showMessageBox"]);
    bridge.handleClientEvent("desktop-1", {
      kind: "webViews.change",
      subscriptionId: subId,
      change: {
        kind: "destroyed",
        view: {
          viewId: "view-1",
          contributionId: "main",
          instanceId: "inst-1",
          windowId: "win-1",
          state: {
            viewId: "view-1",
            url: "https://example.test/",
            title: "Example",
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
          },
        },
      },
    });
    assert.equal(changes.length, 1);
    unsub();

    // 4. Non-interactive call (openExternal) times out while interactive showMessageBox stays open until disconnect
    await assert.rejects(() => proxy.openExternal("https://example.test/"), /timed out/);

    const msgBoxPromise = proxy.showMessageBox({ title: "Confirm", message: "Confirm?" });
    await new Promise((resolve) => setTimeout(resolve, 70));
    // Still pending (did not time out), now detaching channelB rejects it with HostCapabilityUnavailableError
    bridge.detachClient("desktop-1", channelB);
    await assert.rejects(() => msgBoxPromise, HostCapabilityUnavailableError);
  });

  it("exposes Daemon domain host APIs (workspaces, sessions) without any attached UI client", async () => {
    const bridge = new ExtensionHostBridge();
    const proxy = bridge.createHostProxy("built-in/spirit");
    assert.ok(proxy.workspaces);
    assert.ok(proxy.sessions);

    // Before domainHost is registered, calls reject with HOST_CAPABILITY_UNAVAILABLE.
    await assert.rejects(() => proxy.workspaces!.list(), /workspaces/);
    await assert.rejects(() => proxy.sessions!.get("s1"), /sessions/);

    // Register Daemon domain host — works with zero UI clients attached.
    let listener: ((entries: Array<{ path: string; label: string }>) => void) | undefined;
    bridge.setDomainHost({
      workspaces: {
        list: async () => [{ path: "/ws/a", label: "a" }],
        onChange: (cb) => {
          listener = cb;
          return () => {
            listener = undefined;
          };
        },
      },
      sessions: {
        get: async (sessionId) => ({
          sessionId,
          sessionKind: "default",
          workspaceRoot: "/ws/a",
          workspaceBinding: "workspace",
          workLocation: "local",
        }),
        moveWorkspace: async (sessionId, target) => ({
          unchanged: false,
          previousWorkspaceRoot: "/ws/a",
          previousWorkspaceBinding: "workspace",
          session: {
            sessionId,
            sessionKind: "default",
            workspaceRoot: target.kind === "workspace" ? target.workspaceRoot : "/home/user",
            workspaceBinding: target.kind,
            workLocation: "local",
          },
        }),
      },
    });

    assert.deepEqual(await proxy.workspaces!.list(), [{ path: "/ws/a", label: "a" }]);
    const observed: Array<Array<{ path: string; label: string }>> = [];
    const unsub = proxy.workspaces!.onChange((entries) => observed.push(entries));
    listener?.([{ path: "/ws/b", label: "b" }]);
    assert.deepEqual(observed, [[{ path: "/ws/b", label: "b" }]]);
    unsub();

    const info = await proxy.sessions!.get("sess-1");
    assert.equal(info?.workspaceRoot, "/ws/a");
    const moved = await proxy.sessions!.moveWorkspace("sess-1", { kind: "none" });
    assert.equal(moved.session.workspaceBinding, "none");
  });
});
