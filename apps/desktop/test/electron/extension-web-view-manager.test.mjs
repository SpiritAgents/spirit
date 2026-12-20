import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { beforeEach, expect, test, vi } from "vitest";

const electronMock = vi.hoisted(() => ({
  guests: new Map(),
  lastBuiltTemplate: null,
  popupCalls: 0,
  clipboardWrites: [],
}));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => null },
  Menu: {
    buildFromTemplate: (template) => {
      electronMock.lastBuiltTemplate = template;
      return {
        popup: () => {
          electronMock.popupCalls += 1;
        },
      };
    },
  },
  clipboard: {
    writeText: (text) => {
      electronMock.clipboardWrites.push(text);
    },
  },
  webContents: { fromId: (id) => electronMock.guests.get(id) },
}));

import {
  ExtensionWebViewManager,
  normalizeJsonScriptResult,
} from "../../electron/extension-web-view.ts";

class FakeGuest extends EventEmitter {
  constructor(id, host) {
    super();
    this.id = id;
    this.hostWebContents = host;
    this.url = "about:blank";
    this.destroyed = false;
    this.session = Object.assign(new EventEmitter(), { setPermissionRequestHandler: vi.fn() });
    this.debugger = Object.assign(new EventEmitter(), {
      attached: false,
      isAttached: () => this.debugger.attached,
      attach: vi.fn(() => {
        if (this.debugger.attached) throw new Error("Another debugger is already attached.");
        this.debugger.attached = true;
      }),
      detach: vi.fn(() => {
        this.debugger.attached = false;
      }),
      sendCommand: vi.fn(async (method) => ({ method })),
    });
    this.setBackgroundThrottling = vi.fn();
    this.navigationHistory = {
      canGoBack: vi.fn(() => false),
      canGoForward: vi.fn(() => false),
      goBack: vi.fn(),
      goForward: vi.fn(),
      clear: vi.fn(),
    };
    this.reload = vi.fn();
    this.setWindowOpenHandler = vi.fn();
    this.loadURL = vi.fn(async (url) => {
      this.url = url;
    });
    this.capturePage = vi.fn(async () => ({ toDataURL: () => "data:image/png;base64,AAAA" }));
    this.executeJavaScript = vi.fn(async () => ({ answer: 42 }));
    this.insertCSS = vi.fn(async () => "css-key-1");
    this.removeInsertedCSS = vi.fn(async () => undefined);
    this.devtoolsOpened = false;
    this.setDevToolsWebContents = vi.fn();
    this.isDevToolsOpened = vi.fn(() => this.devtoolsOpened);
    this.openDevTools = vi.fn(() => {
      this.devtoolsOpened = true;
    });
    this.closeDevTools = vi.fn(() => {
      this.devtoolsOpened = false;
    });
    this.close = vi.fn(() => {
      this.destroyed = true;
      this.emit("destroyed");
    });
  }

  getType() {
    return "webview";
  }

  isDestroyed() {
    return this.destroyed;
  }

  getURL() {
    return this.url;
  }

  getTitle() {
    return "Fixture";
  }

  isLoading() {
    return false;
  }
}

const owner = {
  extensionId: "personal/demo",
  contributionId: "browser",
  instanceId: "instance-1",
  channelId: "channel-1",
  capabilities: new Set([
    "desktop-webview-display",
    "desktop-webview-control",
    "desktop-webview-script",
    "desktop-webview-debugger",
  ]),
};

beforeEach(() => {
  electronMock.guests.clear();
  electronMock.lastBuiltTemplate = null;
  electronMock.popupCalls = 0;
  electronMock.clipboardWrites = [];
});

test("manager attaches only an owned webview guest and tears it down with its host", async () => {
  const host = { id: 7 };
  const guest = new FakeGuest(42, host);
  electronMock.guests.set(guest.id, guest);
  const publish = vi.fn();
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish,
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });

  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "http://127.0.0.1:4173/one",
    },
    "main",
  );
  const attached = await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });

  assert.equal(attached.url, "http://127.0.0.1:4173/one");
  assert.equal(attached.title, "Fixture");
  expect(guest.loadURL).toHaveBeenCalledWith("http://127.0.0.1:4173/one");
  expect(guest.setWindowOpenHandler).toHaveBeenCalledOnce();
  assert.deepEqual(guest.setWindowOpenHandler.mock.calls[0][0](), { action: "deny" });
  const permissionHandler = guest.session.setPermissionRequestHandler.mock.calls[0][0];
  const permissionCallback = vi.fn();
  permissionHandler(guest, "media", permissionCallback);
  expect(permissionCallback).toHaveBeenCalledWith(false);
  const clipboardCallback = vi.fn();
  permissionHandler(guest, "clipboard-sanitized-write", clipboardCallback);
  expect(clipboardCallback).toHaveBeenCalledWith(true);
  for (const eventName of ["will-navigate", "will-redirect"]) {
    const blocked = { url: "file:///etc/passwd", preventDefault: vi.fn() };
    guest.emit(eventName, blocked);
    expect(blocked.preventDefault).toHaveBeenCalledOnce();
  }
  const allowedRedirect = { url: "https://example.com/next", preventDefault: vi.fn() };
  guest.emit("will-redirect", allowedRedirect);
  expect(allowedRedirect.preventDefault).not.toHaveBeenCalled();

  assert.equal(
    await manager.captureBackend(owner.extensionId, created.viewId),
    "data:image/png;base64,AAAA",
  );
  assert.deepEqual(
    await manager.executeScriptBackend(owner.extensionId, created.viewId, "({ answer: 42 })"),
    { answer: 42 },
  );
  await assert.rejects(
    manager.getStateBackend("personal/other", created.viewId),
    /not owned by this extension/,
  );
  await assert.rejects(
    manager.handleRenderer({ id: 8 }, { operation: "getState", viewId: created.viewId }, "main"),
    /not owned by this renderer/,
  );

  manager.disposeAllForWebContents(host);
  expect(guest.close).toHaveBeenCalledWith({ waitForBeforeUnload: false });
  await assert.rejects(
    manager.getStateBackend(owner.extensionId, created.viewId),
    /not owned by this extension/,
  );
});

test("manager rejects a guest hosted by another renderer", async () => {
  const host = { id: 7 };
  const otherHost = { id: 8 };
  const guest = new FakeGuest(42, otherHost);
  electronMock.guests.set(guest.id, guest);
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish: () => {},
  });
  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "about:blank",
    },
    "main",
  );
  await assert.rejects(
    manager.handleRenderer(host, {
      operation: "attach",
      viewId: created.viewId,
      guestWebContentsId: guest.id,
    }),
    /Invalid browser guest webContents/,
  );
});

test("display-only attachment does not reveal loaded page state", async () => {
  const host = { id: 7 };
  const guest = new FakeGuest(42, host);
  guest.loadURL = vi.fn(async () => {
    guest.url = "file:///private";
  });
  electronMock.guests.set(guest.id, guest);
  const publish = vi.fn();
  const displayOwner = {
    ...owner,
    capabilities: new Set(["desktop-webview-display"]),
  };
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => displayOwner,
    publish,
  });
  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: displayOwner.extensionId,
      contributionId: displayOwner.contributionId,
      instanceId: displayOwner.instanceId,
      url: "http://127.0.0.1:4173/start",
    },
    "main",
  );
  const attached = await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });

  assert.deepEqual(attached, {
    viewId: created.viewId,
    url: "http://127.0.0.1:4173/start",
    title: "",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
  });
  expect(publish).not.toHaveBeenCalled();
  await assert.rejects(
    manager.handleRenderer(host, { operation: "getState", viewId: created.viewId }, "main"),
    /desktop-webview-control/,
  );
});

test("manager supports history, cropped capture, CSS injection, same-origin new-window, and embedded DevTools", async () => {
  const host = { id: 7 };
  const guest = new FakeGuest(42, host);
  const devtoolsGuest = new FakeGuest(43, host);
  guest.navigationHistory.canGoBack.mockReturnValue(true);
  guest.navigationHistory.canGoForward.mockReturnValue(true);
  electronMock.guests.set(guest.id, guest);
  electronMock.guests.set(devtoolsGuest.id, devtoolsGuest);
  const publish = vi.fn();
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish,
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });

  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "http://127.0.0.1:4173/start",
      partition: "tab-1",
      navigationPolicy: "same-origin",
    },
    "main",
  );
  await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });

  await manager.handleRenderer(host, { operation: "goBack", viewId: created.viewId }, "main");
  await manager.handleRenderer(host, { operation: "goForward", viewId: created.viewId }, "main");
  await manager.handleRenderer(host, { operation: "reload", viewId: created.viewId }, "main");
  expect(guest.navigationHistory.goBack).toHaveBeenCalledOnce();
  expect(guest.navigationHistory.goForward).toHaveBeenCalledOnce();
  expect(guest.reload).toHaveBeenCalledOnce();

  await manager.handleRenderer(
    host,
    { operation: "capture", viewId: created.viewId, rect: { x: 10, y: 20, width: 80, height: 40 } },
    "main",
  );
  expect(guest.capturePage).toHaveBeenCalledWith(
    { x: 10, y: 20, width: 80, height: 40 },
    { stayHidden: true },
  );

  const cssKey = await manager.handleRenderer(
    host,
    { operation: "insertCss", viewId: created.viewId, css: "* { cursor: crosshair; }" },
    "main",
  );
  assert.equal(cssKey, "css-key-1");
  await manager.handleRenderer(
    host,
    { operation: "removeCss", viewId: created.viewId, cssKey: "css-key-1" },
    "main",
  );
  expect(guest.removeInsertedCSS).toHaveBeenCalledWith("css-key-1");

  publish.mockClear();
  const crossOriginNav = { url: "https://other.example/page", preventDefault: vi.fn() };
  guest.emit("will-navigate", crossOriginNav);
  expect(crossOriginNav.preventDefault).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "new-window",
      viewId: created.viewId,
      url: "https://other.example/page",
    }),
  );

  publish.mockClear();
  const windowOpen = guest.setWindowOpenHandler.mock.calls[0][0];
  assert.deepEqual(windowOpen({ url: "https://popup.example" }), { action: "deny" });
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "new-window",
      viewId: created.viewId,
      url: "https://popup.example",
    }),
  );

  publish.mockClear();
  const f12Event = { preventDefault: vi.fn() };
  guest.emit("before-input-event", f12Event, { type: "keyDown", key: "F12" });
  expect(f12Event.preventDefault).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "devtools-toggle",
      viewId: created.viewId,
    }),
  );

  const attachedDt = await manager.handleRenderer(
    host,
    {
      operation: "attachDevTools",
      viewId: created.viewId,
      devtoolsGuestWebContentsId: devtoolsGuest.id,
    },
    "main",
  );
  assert.deepEqual(attachedDt, { opened: true });
  expect(guest.setDevToolsWebContents).toHaveBeenCalledWith(devtoolsGuest);
  expect(guest.openDevTools).toHaveBeenCalledWith({ mode: "detach", activate: true });

  await manager.handleRenderer(
    host,
    { operation: "closeDevTools", viewId: created.viewId },
    "main",
  );
  expect(guest.closeDevTools).toHaveBeenCalledOnce();
});

test("backend debugger sessions are page-scoped, shared, and end with the view", async () => {
  const host = { id: 8 };
  const guest = new FakeGuest(43, host);
  electronMock.guests.set(guest.id, guest);
  const publish = vi.fn();
  const automation = () =>
    publish.mock.calls.map(([event]) => event).filter((event) => event.kind === "automation");
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish,
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });
  const changes = [];
  manager.subscribeBackend(owner.extensionId, (change) => changes.push(change.kind));
  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "https://example.com/",
    },
    "main",
  );
  await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });
  assert.ok(changes.includes("attached"));
  const [listed] = await manager.listBackend(owner.extensionId);
  assert.equal(listed.instanceId, owner.instanceId);
  assert.deepEqual(await manager.listBackend("personal/other"), []);

  const first = await manager.attachDebuggerBackend(owner.extensionId, created.viewId);
  const second = await manager.attachDebuggerBackend(owner.extensionId, created.viewId);
  expect(guest.debugger.attach).toHaveBeenCalledOnce();
  expect(guest.setBackgroundThrottling).toHaveBeenCalledWith(false);
  assert.deepEqual(
    automation().map((event) => event.automated),
    [true],
  );
  assert.deepEqual(await first.send("Runtime.evaluate", { expression: "1" }), {
    method: "Runtime.evaluate",
  });
  for (const method of [
    "Page.navigate",
    "Target.createTarget",
    "Browser.close",
    "Storage.clearDataForOrigin",
    "Input.insertText",
    "Network.getAllCookies",
    "Network.getCookies",
    "Network.setUserAgentOverride",
  ]) {
    await assert.rejects(first.send(method), /not available to extension web views/);
  }
  const events = [];
  second.onEvent((method) => events.push(method));
  guest.debugger.emit("message", {}, "Runtime.consoleAPICalled", {});
  guest.debugger.emit("message", {}, "Runtime.consoleAPICalled", {}, "child-session");
  assert.deepEqual(events, ["Runtime.consoleAPICalled"]);

  await first.detach();
  assert.equal(guest.debugger.attached, true);
  const detached = vi.fn();
  second.onDetach(detached);
  guest.close();
  await Promise.resolve();
  await Promise.resolve();
  expect(detached).toHaveBeenCalledWith("target closed");
  assert.ok(changes.includes("destroyed"));
  // The partition session outlives the guest, so its download listener must still be removed.
  assert.equal(guest.session.listenerCount("will-download"), 0);
  assert.deepEqual(
    automation().map((event) => event.automated),
    [true, false],
  );
});

test("backend debugger sessions never release a debugger they did not attach", async () => {
  const host = { id: 9 };
  const guest = new FakeGuest(44, host);
  electronMock.guests.set(guest.id, guest);
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish: vi.fn(),
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });
  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "https://example.com/",
    },
    "main",
  );
  await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });
  guest.debugger.attached = true;
  await assert.rejects(
    manager.attachDebuggerBackend(owner.extensionId, created.viewId),
    /already attached/,
  );
  expect(guest.debugger.detach).not.toHaveBeenCalled();
  assert.equal(guest.session.listenerCount("will-download"), 0);

  guest.debugger.attached = false;
  const handle = await manager.attachDebuggerBackend(owner.extensionId, created.viewId);
  await handle.detach();
  expect(guest.debugger.detach).toHaveBeenCalledOnce();
});

test("did-fail-load ignores subframe failures and ERR_ABORTED while recording main-frame errors", async () => {
  const host = { id: 10 };
  const guest = new FakeGuest(45, host);
  electronMock.guests.set(guest.id, guest);
  const publish = vi.fn();
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish,
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });

  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "https://example.com/",
    },
    "main",
  );
  await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });

  publish.mockClear();
  // Subframe error must not overwrite main-frame error state.
  guest.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://ads.example/", false);
  expect(publish).not.toHaveBeenCalled();
  assert.equal((await manager.getStateBackend(owner.extensionId, created.viewId)).error, undefined);

  // Main-frame ERR_ABORTED (-3) from redirects/superseded loads must be ignored.
  guest.emit("did-fail-load", {}, -3, "ERR_ABORTED", "https://example.com/", true);
  expect(publish).not.toHaveBeenCalled();
  assert.equal((await manager.getStateBackend(owner.extensionId, created.viewId)).error, undefined);

  // Superseded navigate() throwing ERR_ABORTED must not pollute error state.
  guest.loadURL = vi.fn(async () => {
    const err = new Error("ERR_ABORTED (-3) loading 'https://example.com/superseded'");
    err.code = "ERR_ABORTED";
    err.errno = -3;
    throw err;
  });
  const afterAbortedNav = await manager.handleRenderer(
    host,
    { operation: "navigate", viewId: created.viewId, url: "https://example.com/superseded" },
    "main",
  );
  assert.equal(afterAbortedNav.error, undefined);

  // Real main-frame failure records error, and subsequent load clears it.
  guest.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", "https://example.com/", true);
  assert.equal(
    (await manager.getStateBackend(owner.extensionId, created.viewId)).error,
    "ERR_INTERNET_DISCONNECTED",
  );
  guest.emit("did-start-loading");
  assert.equal((await manager.getStateBackend(owner.extensionId, created.viewId)).error, undefined);
});

test("webview guest context-menu exposes link, navigation, and DevTools actions", async () => {
  const host = { id: 11 };
  const guest = new FakeGuest(46, host);
  guest.navigationHistory.canGoBack.mockReturnValue(true);
  electronMock.guests.set(guest.id, guest);
  const publish = vi.fn();
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish,
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });

  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "https://example.com/",
    },
    "main",
  );
  await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });

  publish.mockClear();
  guest.emit(
    "context-menu",
    {},
    {
      isEditable: false,
      selectionText: "hello",
      linkURL: "https://example.com/docs",
      editFlags: {
        canUndo: false,
        canRedo: false,
        canCut: false,
        canCopy: true,
        canPaste: false,
        canSelectAll: true,
      },
    },
  );

  assert.equal(electronMock.popupCalls, 1);
  assert.ok(Array.isArray(electronMock.lastBuiltTemplate));
  const copyLink = electronMock.lastBuiltTemplate.find(
    (item) => item.label === "Copy Link Address",
  );
  const openLink = electronMock.lastBuiltTemplate.find(
    (item) => item.label === "Open Link in New Tab",
  );
  assert.ok(copyLink && openLink);
  copyLink.click();
  assert.deepEqual(electronMock.clipboardWrites, ["https://example.com/docs"]);
  openLink.click();
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "new-window",
      viewId: created.viewId,
      url: "https://example.com/docs",
    }),
  );

  // Clicking Back/Forward/Reload after the guest closes while the menu is open must be a safe no-op.
  const backItem = electronMock.lastBuiltTemplate.find((item) => item.label === "Back");
  const forwardItem = electronMock.lastBuiltTemplate.find((item) => item.label === "Forward");
  const reloadItem = electronMock.lastBuiltTemplate.find((item) => item.label === "Reload");
  assert.ok(backItem && forwardItem && reloadItem);
  guest.close();
  assert.doesNotThrow(() => {
    backItem.click();
    forwardItem.click();
    reloadItem.click();
  });
  expect(guest.navigationHistory.goBack).not.toHaveBeenCalled();
  expect(guest.navigationHistory.goForward).not.toHaveBeenCalled();
  expect(guest.reload).not.toHaveBeenCalled();
});

test("publishState deduplicates unchanged guest state broadcasts and avoids double refreshState", async () => {
  const host = { id: 12 };
  const guest = new FakeGuest(47, host);
  let title = "Initial";
  let loading = false;
  const getTitleSpy = vi.fn(() => title);
  guest.getTitle = getTitleSpy;
  guest.isLoading = () => loading;
  electronMock.guests.set(guest.id, guest);

  const publish = vi.fn();
  const backendChanges = [];
  const manager = new ExtensionWebViewManager({
    resolveOwner: async () => owner,
    publish,
    downloadsDir: (viewId) => `/downloads/${viewId}`,
  });
  manager.subscribeBackend(owner.extensionId, (change) => backendChanges.push(change));

  const created = await manager.handleRenderer(
    host,
    {
      operation: "create",
      extensionId: owner.extensionId,
      contributionId: owner.contributionId,
      instanceId: owner.instanceId,
      url: "https://example.com/",
    },
    "main",
  );
  await manager.handleRenderer(host, {
    operation: "attach",
    viewId: created.viewId,
    guestWebContentsId: guest.id,
  });

  publish.mockClear();
  backendChanges.length = 0;
  getTitleSpy.mockClear();

  // Duplicate event with identical state should query guest once and emit zero broadcasts.
  guest.emit("page-title-updated");
  assert.equal(getTitleSpy.mock.calls.length, 1);
  assert.equal(publish.mock.calls.length, 0);
  assert.equal(backendChanges.length, 0);

  // Real state transition queries guest once (not twice via notifyBackend) and emits once.
  title = "Updated";
  loading = true;
  guest.emit("page-title-updated");
  assert.equal(getTitleSpy.mock.calls.length, 2);
  assert.equal(publish.mock.calls.length, 1);
  assert.equal(backendChanges.length, 1);
  assert.equal(publish.mock.calls[0][0].state.title, "Updated");
  assert.equal(backendChanges[0].view.state.title, "Updated");
});

test("normalizeJsonScriptResult returns pure JSON trees directly and preserves JSON edge-case semantics", () => {
  const pure = { ok: true, count: 3, nested: [{ label: "a", empty: null }] };
  assert.equal(normalizeJsonScriptResult(pure), pure);
  assert.equal(normalizeJsonScriptResult(undefined), null);
  assert.equal(normalizeJsonScriptResult(Number.NaN), null);
  assert.equal(normalizeJsonScriptResult(Number.POSITIVE_INFINITY), null);

  assert.deepEqual(normalizeJsonScriptResult({ a: 1, drop: undefined, list: [1, undefined] }), {
    a: 1,
    list: [1, null],
  });
  assert.equal(
    normalizeJsonScriptResult(new Date("2026-01-01T00:00:00.000Z")),
    "2026-01-01T00:00:00.000Z",
  );
  assert.throws(() => normalizeJsonScriptResult(1n), TypeError);
  assert.throws(() => normalizeJsonScriptResult(() => {}), /JSON-serializable/);
  assert.throws(() => normalizeJsonScriptResult(Symbol("x")), /JSON-serializable/);

  const cyclic = { name: "loop" };
  cyclic.self = cyclic;
  assert.throws(() => normalizeJsonScriptResult(cyclic), TypeError);

  // Small shared-reference DAG returns unaliased JSON copies.
  const shared = { count: 1 };
  const unaliased = normalizeJsonScriptResult({ a: shared, b: shared });
  assert.deepEqual(unaliased, { a: { count: 1 }, b: { count: 1 } });
  assert.notEqual(unaliased.a, unaliased.b);

  // Exponential shared-reference DAG falls back immediately instead of hanging in O(2^D).
  let dag = { v: 1 };
  for (let i = 0; i < 40; i += 1) {
    dag = { a: dag, b: dag };
  }
  assert.throws(() => normalizeJsonScriptResult(dag), RangeError);

  // Arrays with a custom toJSON method preserve JSON.stringify semantics.
  const arrayWithToJson = [1, 2, 3];
  arrayWithToJson.toJSON = () => "custom-array";
  assert.equal(normalizeJsonScriptResult(arrayWithToJson), "custom-array");
});
