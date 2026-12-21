import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  installPreparedExtensionDirectory,
  type ExtensionStateStore,
} from "@spiritagent/extensions";
import {
  ALL_EXTENSION_HOST_CAPABILITIES,
  WEB_EXTENSION_HOST_CAPABILITIES,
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
import { closeSessionStore } from "./daemon-data.js";

function createMemoryStateStore(): {
  store: ExtensionStateStore;
  secrets: Map<string, string>;
} {
  const secrets = new Map<string, string>();
  const settings = new Map<string, Record<string, string | number | boolean | null>>();
  return {
    secrets,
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
  markerFile: string,
  mainSource: string,
): Promise<void> {
  await mkdir(path.join(packageDir, ".spirit"), { recursive: true });
  await mkdir(path.join(packageDir, "views"), { recursive: true });
  await mkdir(path.join(packageDir, "tabs"), { recursive: true });
  await mkdir(path.join(packageDir, "icons"), { recursive: true });
  await writeFile(
    path.join(packageDir, "package.json"),
    JSON.stringify({ name: "probe", version: "1.0.0", type: "module", main: "index.mjs" }),
  );
  await writeFile(path.join(packageDir, "views", "dialog.html"), "<h1>Dialog</h1>");
  await writeFile(path.join(packageDir, "tabs", "main.html"), "<h1>Tab</h1>");
  await writeFile(path.join(packageDir, "icons", "tab.svg"), "<svg></svg>");
  await writeFile(
    path.join(packageDir, "index.mjs"),
    mainSource.replaceAll("__MARKER_FILE__", JSON.stringify(markerFile)),
  );
  await writeFile(
    path.join(packageDir, "mcp.json"),
    JSON.stringify({
      servers: {
        probe: { transport: { type: "extension", extensionId: "personal/probe", server: "probe" } },
      },
    }),
  );
  await writeFile(
    path.join(packageDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "probe",
      version: "1.0.0",
      sourceId: "personal",
      defaultLocale: "en-US",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      messages: {
        "en-US": {
          metadata: { displayName: "Fixture probe", description: "Fixture extension." },
          tabs: { main: { name: "Main Tab" } },
          views: { dialog: { title: "Dialog" } },
          mcp: { probe: { displayName: "MCP probe" } },
        },
        "zh-Hans-CN": {
          metadata: { displayName: "测试扩展 probe", description: "测试描述。" },
          tabs: { main: { name: "主标签页" } },
          views: { dialog: { title: "对话框" } },
          mcp: { probe: { displayName: "MCP probe" } },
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
          "mcp",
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
          authorizations: ["ping-ui", "probe-webviews", "read-settings"].map((action) => ({
            id: action,
            action,
            displayName: { message: "metadata.displayName" },
            secretSlots: ["token"],
          })),
          ui: {
            views: [
              { id: "dialog", path: "views/dialog.html", title: { message: "views.dialog.title" } },
            ],
            pages: [
              {
                id: "overview",
                name: { message: "metadata.displayName" },
                path: "views/dialog.html",
                icon: { type: "spirit", name: "globe" },
              },
            ],
            tabs: [
              {
                id: "main",
                name: { message: "tabs.main.name" },
                path: "tabs/main.html",
                icon: { type: "file", path: "icons/tab.svg" },
              },
            ],
            linkHandlers: [{ id: "exact-gh", tab: "main", origins: ["https://github.com"] }],
          },
          mcp: [
            {
              name: "probe",
              displayName: { message: "mcp.probe.displayName" },
              transport: "extension",
            },
          ],
        },
      },
    }),
  );
}

interface FakeClientRecorder {
  openedUrls: string[];
  messageBoxes: unknown[];
  viewUpdates: unknown[];
  pageEvents: unknown[];
  activeWebViewListeners: () => number;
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
  const pageEvents: unknown[] = [];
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
      pages: {
        emit(event, params) {
          pageEvents.push({ extensionId, event, params });
        },
      },
      tabs: {
        async list() {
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
        async focus() {},
        async close() {},
        async update() {},
        emit() {},
      },
      ...(includeWebViews
        ? {
            webViews: {
              async list(): Promise<DesktopExtensionWebViewListing[]> {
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
                webViewListeners.add(listener);
                return () => {
                  webViewListeners.delete(listener);
                };
              },
              async attachDebugger(): Promise<DesktopExtensionWebViewDebugger> {
                return {
                  async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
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
                  async detach() {},
                };
              },
              async navigate(viewId, url) {
                return baseState(viewId, url);
              },
              goBack: async (id) => baseState(id, "https://back.test/"),
              goForward: async (id) => baseState(id, "https://forward.test/"),
              reload: async (id) => baseState(id, "https://reload.test/"),
              getState: async (id) => baseState(id),
              async capture() {
                return "data:image/png;base64,AAAA";
              },
              async executeScript(_viewId, code) {
                return { evaluated: code };
              },
              async insertCss() {
                return "css-key-1";
              },
              async removeCss() {},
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
    pageEvents,
    activeWebViewListeners: () => webViewListeners.size,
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

async function attachClient(
  bridge: ExtensionHostBridge,
  clientId: string,
  capabilities: readonly ExtensionHostCapability[],
  adapter: ExtensionHostCapabilityAdapter,
) {
  const listeners = new Set<(n: { method: string; params?: unknown }) => void>();
  const client = new ExtensionHostBridgeClient({
    clientId,
    capabilities,
    resolveAdapter: () => adapter,
  });
  await client.attach({
    async call(method, params) {
      const record = (params ?? {}) as Record<string, unknown>;
      if (method === "extensionHost.attach") {
        bridge.attachClient(
          {
            clientId,
            notify: (m, p) => {
              for (const listener of listeners) listener({ method: m, params: p });
            },
          },
          record.capabilities as ExtensionHostCapability[],
        );
      } else if (method === "extensionHost.detach") {
        bridge.detachClient(clientId);
      } else if (method === "extensionHost.reply") {
        bridge.handleReply(clientId, record as never);
      } else if (method === "extensionHost.event") {
        bridge.handleClientEvent(clientId, record as never);
      }
      return null as never;
    },
    onNotification(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDisconnect: () => () => {},
    close() {},
  });

  return client;
}

describe("ExtensionHostBridge capability routing", () => {
  it("prefers the requesting client and routes native web views to a capable desktop", async () => {
    const bridge = new ExtensionHostBridge();
    const proxy = bridge.createHostProxy("personal/demo");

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

    proxy.pages.emit("unobserved");
    const webRecorder = createFakeHostAdapter(false);
    const webBridgeClient = await attachClient(
      bridge,
      "web-client",
      WEB_EXTENSION_HOST_CAPABILITIES,
      webRecorder.adapter,
    );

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
    expect(webRecorder.openedUrls).toEqual(["personal/demo:https://spirit.test"]);
    expect(webRecorder.messageBoxes).toHaveLength(1);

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

    const desktopRecorder = createFakeHostAdapter(true, null);
    const desktopBridgeClient = await attachClient(
      bridge,
      "desktop-client",
      ALL_EXTENSION_HOST_CAPABILITIES,
      desktopRecorder.adapter,
    );

    proxy.pages.emit("refresh", { revision: 1 });
    const expectedEvents = [
      { extensionId: "personal/demo", event: "refresh", params: { revision: 1 } },
    ];
    expect(webRecorder.pageEvents).toEqual(expectedEvents);
    expect(desktopRecorder.pageEvents).toEqual(expectedEvents);

    const webPreferredProxy = bridge.createHostProxy("personal/demo", "web-client");
    await webPreferredProxy.openExternal("https://preferred.test");
    expect(webRecorder.openedUrls).toContain("personal/demo:https://preferred.test");
    expect(desktopRecorder.openedUrls).toEqual([]);

    const views = await webPreferredProxy.webViews.list();
    expect(views).toHaveLength(1);
    expect(views[0]?.viewId).toBe("wv-1");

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
    await expect.poll(desktopRecorder.activeWebViewListeners).toBe(1);
    desktopRecorder.emitWebViewChange({
      kind: "state",
      view: views[0]!,
    });
    await expect.poll(() => receivedChanges.length).toBe(1);
    unsubscribe();
    await expect.poll(desktopRecorder.activeWebViewListeners).toBe(0);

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
    expect((await desktopProxy.webViews.goBack("wv-1")).url).toBe("https://back.test/");
    expect((await desktopProxy.webViews.goForward("wv-1")).url).toBe("https://forward.test/");
    expect((await desktopProxy.webViews.reload("wv-1")).url).toBe("https://reload.test/");
    expect((await desktopProxy.webViews.getState("wv-1")).url).toBe("https://example.test/");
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
      await writeFixtureExtension(
        pkgDir,
        markerFile,
        `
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
    async onPageRequest(req) {
      req.host.pages.emit("changed", { id: req.contributionId });
      return { pageMethod: req.method, instanceId: req.instanceId };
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
      );

      await installPreparedExtensionDirectory(
        { spiritDataDir: dataDir },
        { preparedDirectoryPath: pkgDir },
      );
      secrets.set("personal/probe::token", "super-secret-value");

      // Create an empty built-in registry fixture so daemon startup doesn't copy real bundled extensions into tempDir.
      const builtInRoot = path.join(packageRoot, "built-in");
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

      async function withHost(run: (connect: () => Promise<ServerRpcClient>) => Promise<void>) {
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

        const clients: ServerRpcClient[] = [];
        try {
          const token = await readCurrentToken(dataDir);
          assert.ok(token);
          await run(async () => {
            const client = new ServerRpcClient({ url: daemon.url, token });
            clients.push(client);
            await client.connect();
            return client;
          });
        } finally {
          for (const client of clients) client.close();
          await daemon.close();
          closeSessionStore(dataDir);
        }
      }

      await withHost(async (connect) => {
        const clientA = await connect();
        const clientB = await connect();
        await clientA.call("server.initialize", { clientKind: "web", clientId: "client-a" });
        await clientB.call("server.initialize", { clientKind: "desktop", clientId: "client-b" });

        await clientA.call("host.refreshExtensions", {});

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

        for (const [asset, relativePath] of [
          [{ kind: "page", id: "overview" }, "views/dialog.html"],
          [{ kind: "view", id: "dialog" }, "views/dialog.html"],
          [{ kind: "tab", id: "main" }, "tabs/main.html"],
          [{ kind: "icon", path: "icons/tab.svg" }, "icons/tab.svg"],
        ] as const) {
          const resolved = await clientA.call<{ filePath: string; extensionRoot: string }>(
            "host.resolveExtensionUiAsset",
            { ...asset, extensionId: "personal/probe" },
          );
          expect(resolved.filePath).toBe(path.join(resolved.extensionRoot, relativePath));
        }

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

        const affectedClients: string[] = [];
        const recorderA = createFakeHostAdapter(false, { via: "client-a" });
        const bridgeClientA = new ExtensionHostBridgeClient({
          clientId: "client-a",
          capabilities: WEB_EXTENSION_HOST_CAPABILITIES,
          resolveAdapter: () => recorderA.adapter,
          onExtensionsChanged: () => affectedClients.push("client-a"),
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

        const headlessMcpResult = (await clientA.call("host.mcp", {
          workspaceRoot,
          action: "callMcpTool",
          params: { server: "probe", tool: "list_webviews", argsJson: "{}" },
        })) as { content?: Array<{ text?: string }>; isError?: boolean };
        expect(JSON.stringify(headlessMcpResult)).toContain("HOST_CAPABILITY_UNAVAILABLE");

        const recorderB = createFakeHostAdapter(true, { via: "client-b" });
        const bridgeClientB = new ExtensionHostBridgeClient({
          clientId: "client-b",
          capabilities: ALL_EXTENSION_HOST_CAPABILITIES,
          resolveAdapter: () => recorderB.adapter,
          onExtensionsChanged: () => affectedClients.push("client-b"),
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

        const pageReply = await clientB.call("host.invokeExtensionPageRequest", {
          kind: "page",
          extensionId: "personal/probe",
          contributionId: "overview",
          instanceId: "page-1",
          method: "refresh",
          context: { workspaceRoot, sessionKey: "s1", branch: "main" },
        });
        expect(pageReply).toEqual({ pageMethod: "refresh", instanceId: "page-1" });
        expect(recorderB.pageEvents).toEqual([
          { extensionId: "personal/probe", event: "changed", params: { id: "overview" } },
        ]);

        const tabReply = await clientB.call("host.invokeExtensionPageRequest", {
          kind: "tab",
          extensionId: "personal/probe",
          contributionId: "main",
          instanceId: "inst-1",
          method: "hello",
          context: { workspaceRoot, sessionKey: "s1", branch: "main" },
        });
        expect(tabReply).toEqual({ tabMethod: "hello", workspaceRoot });

        const viewReply = await clientB.call("host.invokeExtensionPageRequest", {
          kind: "view",
          extensionId: "personal/probe",
          contributionId: "dialog",
          instanceId: "req-1",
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

        const eventsBeforeShutdown = (await readFile(markerFile, "utf8")).trim().split("\n");
        expect(
          eventsBeforeShutdown.filter((line) => line === "activate:personal/probe"),
        ).toHaveLength(1);
        expect(eventsBeforeShutdown).toContain("webViewEvent:wv-1:https://event.test/");

        await clientB.call("host.setExtensionEnabled", { id: "personal/probe", enabled: false });
        await vi.waitFor(() => expect(affectedClients).toEqual(["client-a"]));
        await clientA.call("host.setExtensionEnabled", { id: "personal/probe", enabled: true });
        await vi.waitFor(() => expect(affectedClients).toEqual(["client-a", "client-b"]));

        await bridgeClientA.detach();
        await bridgeClientB.detach();
      });

      const eventsAfterShutdown = (await readFile(markerFile, "utf8")).trim().split("\n");
      const activationsAfterShutdown = eventsAfterShutdown.filter(
        (line) => line === "activate:personal/probe",
      );
      const disposesAfterShutdown = eventsAfterShutdown.filter(
        (line) => line === "dispose:personal/probe",
      );
      // Re-enabling triggers a background MCP refresh that may reactivate the extension
      // before daemon shutdown; every activation must be matched by a clean dispose.
      expect(disposesAfterShutdown.length).toBeGreaterThanOrEqual(1);
      expect(disposesAfterShutdown).toHaveLength(activationsAfterShutdown.length);

      await withHost(async (connect) => {
        const client = await connect();
        await client.call("host.invokeExtensionAction", {
          extensionId: "personal/probe",
          actionId: "read-settings",
        });
        expect(secrets.has("personal/probe::token")).toBe(true);
        await client.call("host.deleteExtension", { id: "personal/probe" });
        expect(secrets.has("personal/probe::token")).toBe(false);
        const eventsAfterDelete = (await readFile(markerFile, "utf8")).trim().split("\n");
        expect(eventsAfterDelete.filter((line) => line === "dispose:personal/probe")).toHaveLength(
          disposesAfterShutdown.length + 1,
        );
      });
    } finally {
      await Promise.all(
        [dataDir, workspaceRoot, packageRoot].map((dir) =>
          rm(dir, { recursive: true, force: true }),
        ),
      );
    }
  });

  it("guards detachClient by channel identity, preserves same-channel reattach, registers debugger in onReply, and enforces non-interactive timeouts", async () => {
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

    // A reconnect can claim the same client ID before the stale channel closes.
    bridge.attachClient(channelA, ["openExternal", "webViews", "showMessageBox"]);
    bridge.attachClient(channelB, ["openExternal", "webViews", "showMessageBox"]);
    bridge.detachClient("desktop-1", channelA);
    assert.equal(bridge.hasCapability("openExternal", "desktop-1"), true);

    // A debugger detach can arrive before the caller resumes from awaiting attach.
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
    bridge.handleClientEvent("desktop-1", {
      kind: "webViews.debugger.detach",
      debuggerId: "dbg-early",
      reason: "target-closed",
    });
    const dbg = await attachPromise;
    await assert.rejects(() => dbg.send("Runtime.evaluate"), /detached/);

    // A same-channel reconnect keeps live subscriptions.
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

    // Only non-interactive calls have a deadline.
    await assert.rejects(() => proxy.openExternal("https://example.test/"), /timed out/);

    const msgBoxPromise = proxy.showMessageBox({ title: "Confirm", message: "Confirm?" });
    await new Promise((resolve) => setTimeout(resolve, 70));
    bridge.detachClient("desktop-1", channelB);
    await assert.rejects(() => msgBoxPromise, HostCapabilityUnavailableError);
  });

  it("uses newly registered workspace subscriptions without an attached UI client", async () => {
    const bridge = new ExtensionHostBridge();
    const proxy = bridge.createHostProxy("built-in/spirit");
    await assert.rejects(() => proxy.workspaces!.list(), /workspaces/);
    await assert.rejects(() => proxy.sessions!.get("s1"), /sessions/);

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
    });

    assert.deepEqual(await proxy.workspaces!.list(), [{ path: "/ws/a", label: "a" }]);
    const observed: Array<Array<{ path: string; label: string }>> = [];
    const unsub = proxy.workspaces!.onChange((entries) => observed.push(entries));
    listener?.([{ path: "/ws/b", label: "b" }]);
    assert.deepEqual(observed, [[{ path: "/ws/b", label: "b" }]]);
    unsub();
  });
});
