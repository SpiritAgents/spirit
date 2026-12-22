import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { test } from "vitest";

const source = stripTypeScriptTypes(
  await readFile(
    new URL(
      "../../../../packages/extensions/src/extension-ui-kit/page-runtime.ts",
      import.meta.url,
    ),
    "utf8",
  ),
);

function runtime(
  pathname = "/view/personal%2Fdemo/authorize/instance-1/index.html",
  schedule = (fn) => fn(),
) {
  const listeners = new Map();
  const messages = [];
  const shortcuts = [];
  let resize;
  let shortcutPort;
  const parent = {
    postMessage(message, _origin, ports) {
      messages.push(message);
      if (ports?.length) shortcutPort = ports[0];
    },
  };
  const document = {
    documentElement: {
      setAttribute() {},
      style: {
        setProperty(name, value) {
          this[name] = value;
        },
        removeProperty(name) {
          delete this[name];
        },
      },
    },
    body: { getBoundingClientRect: () => ({ height: 200 }) },
    getElementById: () => undefined,
    querySelector: () => null,
    createElement: () => ({}),
    head: { appendChild() {} },
  };
  const window = {
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
  };
  vm.runInNewContext(source, {
    window,
    document,
    parent,
    MessageChannel: class {
      port1 = { postMessage: (action) => shortcuts.push(action), close() {} };
      port2 = { configure: (data) => this.port1.onmessage({ data }) };
    },
    AbortController,
    URLSearchParams,
    Element: EventTarget,
    setTimeout: schedule,
    crypto: { randomUUID: () => "rpc-1" },
    location: {
      pathname,
      search: "?channelId=channel-1",
    },
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe() {
        resize = this.callback;
      }
      disconnect() {
        resize = undefined;
      }
    },
  });
  const identity = {
    extensionId: "personal/demo",
    contributionId: "authorize",
    instanceId: "instance-1",
    channelId: "channel-1",
  };
  const send = (data) =>
    listeners
      .get("message")
      .forEach((listener) => listener({ source: parent, data: { ...identity, ...data } }));
  const fire = (type, event = {}) =>
    listeners.get(type)?.forEach((listener) => listener({ target: window, ...event }));
  const resizeBody = (height) => {
    document.body.getBoundingClientRect = () => ({ height });
    resize?.();
  };
  return {
    messages,
    page: window.spirit.page,
    send,
    document,
    fire,
    shortcuts,
    shortcutPort,
    resizeBody,
  };
}

test("a scoped sidebar page retains viewport metrics across locale changes and requests local routes", async () => {
  const { page, send, messages, document } = runtime(
    "/api/extension-ui/s/grant/page/personal%2Fdemo/authorize/instance-1/index.html",
  );
  send({
    type: "spirit-extension-page-viewport",
    inset: "40px 210px 0px 0px",
    width: 1200,
    height: 800,
  });
  const context = {
    type: "spirit-extension-page-context",
    locale: "ar",
    route: "item",
    theme: { htmlClassName: "", htmlStyle: "", cssText: "" },
  };
  send(context);
  assert.equal((await page.ready()).route, "item");
  assert.equal(document.documentElement.dir, "rtl");
  const pending = page.navigate("selection", { replace: true });
  const request = messages.at(-1);
  assert.equal(request.method, "host.navigate");
  assert.equal(request.params.route, "selection");
  assert.equal(request.params.replace, true);
  send({ type: "spirit-extension-page-result", requestId: request.requestId, ok: true });
  await pending;
  send({ ...context, locale: "en-US" });
  assert.equal(document.documentElement.style["--spirit-page-inset"], "40px 210px 0px 0px");
  assert.equal(document.documentElement.style["--spirit-page-window-width"], "1200px");
  send({ type: "spirit-extension-page-viewport", width: 1200, height: 800 });
  assert.equal(document.documentElement.style["--spirit-page-inset"], undefined);
});

async function requestOverlay({ page, send, messages }, id) {
  const pending = page.requestWindowOverlay();
  const request = messages.at(-1);
  assert.equal(request.method, "host.requestWindowOverlay");
  send({
    type: "spirit-extension-page-result",
    requestId: request.requestId,
    ok: true,
    method: request.method,
    result: id,
  });
  return pending;
}

for (const surface of ["page", "view", "tab"]) {
  test(surface + " handles denial, revocation, stale and duplicate releases", async () => {
    const bridge = runtime("/" + surface + "/personal%2Fdemo/authorize/instance-1/index.html");
    const { send, messages, page } = bridge;
    assert.equal(await requestOverlay(bridge, null), null);
    const first = await requestOverlay(bridge, "first");
    assert.equal(first.signal.aborted, false);
    assert.equal(await page.requestWindowOverlay(), null);
    send({ type: "spirit-extension-window-overlay-revoked", id: "first" });
    assert.equal(first.signal.aborted, true);
    const next = await requestOverlay(bridge, "next");
    const count = messages.length;
    await first.release();
    send({ type: "spirit-extension-window-overlay-revoked", id: "first" });
    assert.equal(next.signal.aborted, false);
    const release = next.release();
    const again = next.release();
    assert.equal(messages.length, count + 1);
    const request = messages.at(-1);
    assert.equal(request.method, "host.releaseWindowOverlay");
    assert.equal(request.params.id, "next");
    send({ type: "spirit-extension-page-result", requestId: request.requestId, ok: true });
    await Promise.all([release, again]);
    assert.equal(next.signal.aborted, true);
    const last = await requestOverlay(bridge, "last");
    send({ type: "spirit-extension-page-closed" });
    assert.equal(last.signal.aborted, true);
  });
}

test("a view reports only embedded heights across release and revocation", async () => {
  const bridge = runtime();
  const { page, send, messages, resizeBody } = bridge;
  const heights = () =>
    messages
      .filter((message) => message.type === "spirit-extension-page-size")
      .map((message) => message.height);
  page.mounted();
  const grant = await requestOverlay(bridge, "first");
  resizeBody(800);
  const release = grant.release();
  const { requestId } = messages.at(-1);
  resizeBody(790);
  assert.deepEqual(heights(), [200]);
  send({ type: "spirit-extension-page-result", requestId, ok: true });
  await release;
  resizeBody(210);
  await requestOverlay(bridge, "second");
  resizeBody(800);
  send({ type: "spirit-extension-window-overlay-revoked", id: "second" });
  resizeBody(220);
  assert.deepEqual(heights(), [200, 210, 220]);
});

for (const trigger of ["Escape", "pagehide"]) {
  test(trigger + " can release a view while the host closes it", async () => {
    const bridge = runtime();
    const { page, send, fire, messages, resizeBody } = bridge;
    page.mounted();
    const grant = await requestOverlay(bridge, "first");
    const count = messages.length;
    if (trigger === "Escape") fire("keydown", { key: "Escape", isTrusted: true });
    else fire("pagehide");
    assert.equal(messages.at(-1).method, "host.releaseWindowOverlay");
    const release = grant.release();
    resizeBody(800);
    send({ type: "spirit-extension-page-closed" });
    await Promise.all([release, grant.release()]);
    assert.equal(grant.signal.aborted, true);
    resizeBody(810);
    assert.equal(messages.length, count + 1);
  });
}

test("a failed automatic release can be retried and a public release surfaces host errors", async () => {
  const bridge = runtime();
  const { fire, send, messages } = bridge;
  const grant = await requestOverlay(bridge, "first");
  const failRelease = () =>
    send({
      type: "spirit-extension-page-result",
      requestId: messages.at(-1).requestId,
      ok: false,
      error: "Release failed",
    });
  fire("keydown", { key: "Escape", isTrusted: true });
  failRelease();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(grant.signal.aborted, false);
  const count = messages.length;
  const release = grant.release();
  assert.equal(messages.length, count + 1);
  failRelease();
  await assert.rejects(release, /Release failed/);
});

test("a sidebar page suppresses shortcuts only while holding the overlay", async () => {
  const bridge = runtime("/page/personal%2Fdemo/authorize/instance-1/index.html");
  const { send, fire, shortcuts, shortcutPort, page } = bridge;
  shortcutPort.configure({ useMetaKey: false, nativeMenu: false });
  page.mounted();
  const back = {
    key: "[",
    code: "BracketLeft",
    ctrlKey: true,
    isTrusted: true,
    preventDefault() {},
  };
  fire("keydown", back);
  await requestOverlay(bridge, "first");
  fire("keydown", back);
  assert.deepEqual(shortcuts, ["back"]);
  send({ type: "spirit-extension-window-overlay-revoked", id: "first" });
  fire("keydown", back);
  assert.deepEqual(shortcuts, ["back", "back"]);
});

test("an Escape from a previous grant cannot revoke a newly granted window", async () => {
  const pending = [];
  const bridge = runtime("/tab/personal%2Fdemo/authorize/instance-1/index.html", (fn, ms) =>
    ms ? pending.push(fn) : fn(),
  );
  const { send, fire, messages } = bridge;
  const escape = { key: "Escape", isTrusted: true, defaultPrevented: true };
  await requestOverlay(bridge, "first");
  fire("keydown", { ...escape, timeStamp: 1000 });
  fire("keydown", { ...escape, timeStamp: 1100 });
  assert.equal(pending.length, 1);
  send({ type: "spirit-extension-window-overlay-revoked", id: "first" });
  await requestOverlay(bridge, "second");
  const initial = messages.length;
  pending.shift()();
  fire("keydown", { ...escape, timeStamp: 1200 });
  assert.equal(pending.length, 0);
  assert.equal(messages.length, initial);
  fire("keydown", { ...escape, timeStamp: 1300 });
  pending.shift()();
  assert.equal(messages.at(-1).params.id, "second");
});

test("sidebar keys forward only trusted global actions and leave native accelerators and editors alone", () => {
  const { fire, document, shortcuts, shortcutPort, page } = runtime(
    "/page/personal%2Fdemo/authorize/instance-1/index.html",
  );
  shortcutPort.configure({ useMetaKey: false, nativeMenu: false });
  let prevented = 0;
  const press = (key, extra = {}) =>
    fire("keydown", {
      key,
      ctrlKey: true,
      isTrusted: true,
      preventDefault() {
        prevented++;
      },
      ...extra,
    });
  press("b");
  page.mounted();
  press("b");
  press("p");
  press("P", { shiftKey: true });
  press("1", { code: "Digit1" });
  press("n");
  press(",");
  press("+", { shiftKey: true });
  press("]", { code: "BracketRight" });
  assert.deepEqual(shortcuts, [
    "toggle-sidebar",
    "file-picker",
    "action-picker",
    1,
    "new-session",
    "open-settings",
    "zoom-in",
    "forward",
  ]);
  const editor = Object.assign(new EventTarget(), {
    closest: (selector) => (selector.includes("input") ? editor : null),
  });
  press("n", { target: editor });
  press(",", { target: editor });
  press("n", { isTrusted: false });
  press("n", { isComposing: true });
  press("n", { repeat: true });
  press("p", { altKey: true });
  press("p", { defaultPrevented: true });
  press("c");
  press("t");
  document.querySelector = () => ({});
  press("b");
  document.querySelector = () => null;
  shortcutPort.configure({ useMetaKey: true, nativeMenu: true });
  const cmd = { ctrlKey: false, metaKey: true };
  press("n", cmd);
  press(",", cmd);
  press("=", cmd);
  press("p");
  assert.equal(shortcuts.length, 8);
  assert.equal(prevented, 8);
  press("b", cmd);
  assert.equal(shortcuts.at(-1), "toggle-sidebar");
  assert.equal(prevented, 9);
});

test("context handshake is not a successful render; mounting is explicit", async () => {
  const { page, send, messages, document } = runtime();
  send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    params: { step: 1 },
    theme: { htmlClassName: "dark", htmlStyle: "", cssText: ":root{--foreground:white}" },
  });
  assert.equal((await page.ready()).params.step, 1);
  assert.equal(document.documentElement.lang, "en-US");
  assert.equal(messages.filter((item) => item.type === "spirit-extension-page-ready").length, 0);
  page.mounted();
  assert.equal(messages.filter((item) => item.type === "spirit-extension-page-ready").length, 1);
});

test("parameter changes retain the runtime and closed pages reject outstanding requests", async () => {
  const { page, send } = runtime();
  const values = [];
  page.onContextChange((context) => values.push(context.params.step));
  const context = {
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: { htmlClassName: "", htmlStyle: "", cssText: "" },
  };
  send({ ...context, params: { step: 1 } });
  send({ ...context, channelId: "wrong", params: { step: 99 } });
  send({ ...context, params: { step: 2 } });
  assert.deepEqual(values, [1, 2]);
  const request = page.request("pending");
  send({ type: "spirit-extension-page-closed" });
  await assert.rejects(request, /closed/);
  await assert.rejects(page.request("late"), /closed/);
});

test("bootstrap errors are fatal but ordinary image failures are not", () => {
  const image = runtime();
  image.fire("error", { target: { tagName: "IMG" } });
  assert.equal(
    image.messages.some((message) => message.type === "spirit-extension-page-error"),
    false,
  );
  for (const event of [
    { target: { tagName: "SCRIPT" } },
    { target: { tagName: "LINK", rel: "stylesheet" } },
    { message: "Bootstrap crashed" },
  ]) {
    const boot = runtime();
    boot.fire("error", event);
    assert.equal(
      boot.messages.filter((message) => message.type === "spirit-extension-page-error").length,
      1,
    );
  }
  const rejected = runtime();
  rejected.fire("unhandledrejection", { reason: "Bootstrap rejected" });
  assert.equal(
    rejected.messages.filter((message) => message.type === "spirit-extension-page-error").length,
    1,
  );
});

test("mounted pages retain their UI after resource and unhandled request errors", () => {
  const { page, fire, messages } = runtime();
  page.mounted();
  fire("error", { target: { tagName: "IMG" } });
  fire("error", { message: "An optional widget failed" });
  fire("unhandledrejection", { reason: "An API request failed" });
  assert.equal(
    messages.some((message) => message.type === "spirit-extension-page-error"),
    false,
  );
  page.fail("Explicit fatal failure");
  assert.equal(
    messages.filter((message) => message.type === "spirit-extension-page-error").length,
    1,
  );
});

test("scoped Web Host grant URLs resolve the same view identity and handshake", async () => {
  const { page, send, messages } = runtime(
    "/api/extension-ui/s/grant-token-123/view/personal%2Fdemo/authorize/instance-1/index.html",
  );
  send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    params: { step: 7 },
    theme: { htmlClassName: "dark", htmlStyle: "", cssText: "" },
  });
  assert.equal((await page.ready()).params.step, 7);
  page.mounted();
  const readyMsg = messages.find((item) => item.type === "spirit-extension-page-ready");
  assert.equal(readyMsg?.extensionId, "personal/demo");
  assert.equal(readyMsg?.contributionId, "authorize");
  assert.equal(readyMsg?.instanceId, "instance-1");
  assert.equal(readyMsg?.channelId, "channel-1");
});

test("removes native translucency from the theme for opaque hosts", () => {
  const opaque = runtime();
  opaque.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: false,
    },
  });
  assert.equal(opaque.document.documentElement.className, "dark spirit-desktop-native");
});

function makeMockElement({
  tag = "DIV",
  className = "",
  parent = null,
  attrs = {},
  style = {},
  darkDescendant = false,
} = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const computed = {
    backgroundColor: "rgba(0, 0, 0, 0)",
    backgroundImage: "none",
    backgroundClip: "border-box",
    backgroundRepeat: "repeat",
    backgroundSize: "auto",
    ...style,
  };
  return {
    nodeType: 1,
    tagName: tag,
    className,
    parentElement: parent,
    computedStyle: computed,
    hasDarkDescendant: darkDescendant,
    getAttribute(key) {
      if (key === "class") return this.className;
      return attrMap.get(key) ?? null;
    },
    setAttribute(key, value) {
      if (key === "class") {
        this.className = value;
        return;
      }
      attrMap.set(key, value);
    },
    hasAttribute(key) {
      if (key === "class") return Boolean(this.className);
      return attrMap.has(key);
    },
    removeAttribute(key) {
      if (key === "class") {
        this.className = "";
        return;
      }
      attrMap.delete(key);
    },
    querySelector(selector) {
      if (selector.includes(".dark") && this.hasDarkDescendant) {
        return { nodeType: 1, tagName: "DIV", className: "dark" };
      }
      return null;
    },
  };
}

function backdropRuntime({
  pathname = "/tab/personal%2Fdemo/browser/instance-1/index.html",
  body = { getBoundingClientRect: () => ({ height: 200 }) },
  candidates = [],
  darkIslands = [],
  useRaf = true,
} = {}) {
  const winListeners = new Map();
  const docListeners = new Map();
  const observers = [];
  const rafQueue = new Map();
  let nextRafId = 1;
  let computedStyleCalls = 0;

  const mediaQueries = new Map();
  const getMediaQuery = (query) => {
    if (!mediaQueries.has(query)) {
      const listeners = new Set();
      mediaQueries.set(query, {
        media: query,
        matches: false,
        listeners,
        addEventListener(type, fn) {
          if (type === "change") listeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === "change") listeners.delete(fn);
        },
        fireChange(matches) {
          this.matches = matches;
          for (const fn of Array.from(listeners)) {
            fn({ matches });
          }
        },
      });
    }
    return mediaQueries.get(query);
  };

  class MockMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(records) {
      if (!this.disconnected) {
        this.callback(records, this);
      }
    }
  }

  const rootEl = makeMockElement({ tag: "HTML" });
  rootEl.querySelector = (selector) => {
    if (selector.includes(".dark") && darkIslands.length > 0) {
      return darkIslands[0];
    }
    return null;
  };

  const doc = {
    documentElement: rootEl,
    body,
    getElementById: () => undefined,
    createElement: () => ({}),
    head: { appendChild() {} },
    addEventListener(type, listener, options) {
      const list = docListeners.get(type) ?? [];
      list.push({ listener, once: Boolean(options && options.once) });
      docListeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = docListeners.get(type);
      if (!list) return;
      docListeners.set(
        type,
        list.filter((entry) => entry.listener !== listener),
      );
    },
    querySelector(selector) {
      return rootEl.querySelector(selector);
    },
    querySelectorAll(selector) {
      if (selector.includes("data-spirit-native-translucent-backdrop")) {
        return candidates.filter((el) =>
          el.hasAttribute("data-spirit-native-translucent-backdrop"),
        );
      }
      return candidates;
    },
  };

  const parent = { postMessage() {} };
  const win = {
    addEventListener(type, listener) {
      const list = winListeners.get(type) ?? [];
      list.push(listener);
      winListeners.set(type, list);
    },
    getComputedStyle(el) {
      computedStyleCalls += 1;
      return el.computedStyle;
    },
    matchMedia: getMediaQuery,
    MutationObserver: MockMutationObserver,
    ...(useRaf
      ? {
          requestAnimationFrame(cb) {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
          },
          cancelAnimationFrame(id) {
            rafQueue.delete(id);
          },
        }
      : {}),
  };

  vm.runInNewContext(source, {
    window: win,
    document: doc,
    parent,
    URLSearchParams,
    crypto: { randomUUID: () => "rpc-backdrop" },
    location: { pathname, search: "?channelId=channel-1" },
    ResizeObserver: class {
      observe() {}
    },
  });

  const identity = {
    extensionId: "personal/demo",
    contributionId: "browser",
    instanceId: "instance-1",
    channelId: "channel-1",
  };

  const send = (data) => {
    for (const listener of winListeners.get("message") ?? []) {
      listener({ source: parent, data: { ...identity, ...data } });
    }
  };

  const fireDocEvent = (type) => {
    const entries = [...(docListeners.get(type) ?? [])];
    for (const entry of entries) {
      if (entry.once) {
        doc.removeEventListener(type, entry.listener);
      }
      entry.listener();
    }
  };

  const flushRaf = () => {
    const pending = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of pending) {
      cb();
    }
  };

  return {
    page: win.spirit.page,
    doc,
    rootEl,
    observers,
    docListeners,
    mediaQueries,
    rafQueue,
    send,
    fireDocEvent,
    flushRaf,
    getComputedStyleCalls: () => computedStyleCalls,
    resetComputedStyleCalls: () => {
      computedStyleCalls = 0;
    },
  };
}

test("defers observer attachment when document.body is null until DOMContentLoaded or page.mounted, and guards closed pages", () => {
  const translucentBg = makeMockElement({
    tag: "DIV",
    style: { backgroundColor: "oklab(0 0 0 / 0.5)" },
  });
  const label = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: translucentBg,
  });

  // Scenario A: DOMContentLoaded attaches observer and classifies elements
  const domLoaded = backdropRuntime({ body: null, candidates: [label] });
  const callOrder = [];
  domLoaded.page.onContextChange(() => {
    callOrder.push("contextListener");
    assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);
  });
  domLoaded.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });
  assert.deepEqual(callOrder, ["contextListener"]);
  assert.equal(domLoaded.observers.length, 0);
  assert.equal(domLoaded.docListeners.get("DOMContentLoaded")?.length, 1);

  domLoaded.doc.body = { getBoundingClientRect: () => ({ height: 200 }) };
  domLoaded.fireDocEvent("DOMContentLoaded");
  assert.equal(domLoaded.observers.length, 1);
  assert.equal(domLoaded.observers[0].disconnected, false);
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  domLoaded.send({ type: "spirit-extension-page-closed" });
  assert.equal(domLoaded.observers[0].disconnected, true);
  assert.equal(
    domLoaded.mediaQueries.get("(prefers-reduced-transparency: reduce)")?.listeners.size,
    0,
  );
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);

  domLoaded.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });
  assert.equal(domLoaded.observers.length, 1);
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);

  // Scenario B: page.mounted() retries when body becomes ready before DOMContentLoaded
  const labelB = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: translucentBg,
  });
  const mountedRetry = backdropRuntime({ body: null, candidates: [labelB] });
  mountedRetry.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });
  assert.equal(mountedRetry.observers.length, 0);
  assert.equal(mountedRetry.docListeners.get("DOMContentLoaded")?.length, 1);

  mountedRetry.doc.body = { getBoundingClientRect: () => ({ height: 200 }) };
  mountedRetry.page.mounted();
  assert.equal(mountedRetry.docListeners.get("DOMContentLoaded")?.length, 0);
  assert.equal(mountedRetry.observers.length, 1);
  assert.equal(labelB.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  // Scenario C: closing while waiting for DOMContentLoaded cleans up the listener
  const closedEarly = backdropRuntime({ body: null, candidates: [] });
  closedEarly.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });
  assert.equal(closedEarly.docListeners.get("DOMContentLoaded")?.length, 1);
  closedEarly.send({ type: "spirit-extension-page-closed" });
  assert.equal(closedEarly.docListeners.get("DOMContentLoaded")?.length, 0);
});

test("applies hardened color, multi-layer gradient, repeat/size, and bg-card/opaque own-backdrop rules", () => {
  const translucentRoot = makeMockElement({
    tag: "DIV",
    style: { backgroundColor: "oklab(0 0 0 / 0.45)" },
  });

  const gradient = "linear-gradient(rgb(10, 10, 10), rgb(20, 20, 20))";
  const layers = [
    [
      {
        backgroundImage: "linear-gradient(rgba(0, 0, 0, 0.2), rgba(0, 0, 0, 0.1)), " + gradient,
        backgroundClip: "text, border-box",
      },
      false,
    ],
    [
      { backgroundImage: gradient, backgroundRepeat: "no-repeat", backgroundSize: "50% 100%" },
      true,
    ],
    [{ backgroundImage: gradient, backgroundRepeat: "repeat-x", backgroundSize: "100% 2px" }, true],
    [
      { backgroundImage: gradient, backgroundRepeat: "no-repeat", backgroundSize: "auto auto" },
      false,
    ],
    [{ backgroundColor: "hsl(210, 50%, 50%, 0.25)" }, true],
    [{ backgroundColor: "rgb(10, 10, 10, 1)" }, false],
    [{ backgroundColor: "rgb(not-a-color)" }, true],
    [{ backgroundImage: "linear-gradient(currentcolor, rgb(10, 10, 10))" }, true],
    [{ backgroundImage: "linear-gradient(var(--surface-bg), #111111)" }, true],
  ].map(([style, translucent]) => ({
    label: makeMockElement({
      tag: "SPAN",
      className: "text-muted-foreground",
      parent: makeMockElement({ parent: translucentRoot, style }),
    }),
    translucent,
    style,
  }));
  const bgCardWrapper = makeMockElement({
    tag: "DIV",
    className: "bg-card text-muted-foreground",
    parent: translucentRoot,
    style: { backgroundColor: "rgba(0, 0, 0, 0)" },
  });
  const composerSurfaceWrapper = makeMockElement({
    tag: "DIV",
    className: "bg-composer-surface/92 text-muted-foreground",
    parent: translucentRoot,
    style: { backgroundColor: "rgba(0, 0, 0, 0)" },
  });
  const opaqueSelfSpan = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: translucentRoot,
    style: { backgroundColor: "rgb(20, 20, 20)" },
  });
  const opaqueInput = makeMockElement({
    tag: "INPUT",
    className: "bg-card placeholder:text-muted-foreground",
    parent: translucentRoot,
    style: { backgroundColor: "rgb(20, 20, 20)" },
  });
  const translucentInput = makeMockElement({
    tag: "INPUT",
    className: "bg-card/50 placeholder:text-muted-foreground",
    parent: translucentRoot,
    style: { backgroundColor: "rgba(20, 20, 20, 0.5)" },
  });

  const candidates = [
    ...layers.map(({ label }) => label),
    bgCardWrapper,
    composerSurfaceWrapper,
    opaqueSelfSpan,
    opaqueInput,
    translucentInput,
  ];

  const env = backdropRuntime({ candidates });
  env.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });

  for (const { label, translucent, style } of layers) {
    assert.equal(
      label.getAttribute("data-spirit-native-translucent-backdrop"),
      String(translucent),
      JSON.stringify(style),
    );
  }
  assert.equal(bgCardWrapper.getAttribute("data-spirit-native-translucent-backdrop"), null);
  assert.equal(
    composerSurfaceWrapper.getAttribute("data-spirit-native-translucent-backdrop"),
    null,
  );
  assert.equal(opaqueSelfSpan.getAttribute("data-spirit-native-translucent-backdrop"), null);
  assert.equal(opaqueInput.getAttribute("data-spirit-native-translucent-backdrop"), "false");
  assert.equal(translucentInput.getAttribute("data-spirit-native-translucent-backdrop"), "true");
});

test("re-syncs on prefers-reduced-transparency changes, filters noisy mutations, and short-circuits in Light Mode", () => {
  const surface = makeMockElement({
    tag: "DIV",
    style: { backgroundColor: "oklab(0 0 0 / 0.5)" },
  });
  const label = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: surface,
  });
  const keepalive = makeMockElement({
    tag: "DIV",
    attrs: { "data-scroll-hover-keepalive": "", style: "width: 120px" },
  });
  const skeleton = makeMockElement({
    tag: "DIV",
    attrs: { "data-slot": "skeleton", style: "--skeleton-shimmer-x: 40%" },
  });
  const layoutTarget = makeMockElement({
    tag: "DIV",
    attrs: { style: "transform: translateY(8px); --skeleton-shimmer-x: 50%" },
  });

  const darkIslands = [];
  const env = backdropRuntime({ candidates: [label], darkIslands });

  env.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });
  assert.equal(env.getComputedStyleCalls(), 0);
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);
  assert.equal(env.observers.length, 1);
  assert.deepEqual(
    [...env.observers[0].options.attributeFilter],
    ["class", "data-spirit-appearance"],
  );

  const darkIsland = makeMockElement({ tag: "DIV", className: "dark" });
  darkIslands.push(darkIsland);
  env.observers[0].trigger([{ type: "childList", addedNodes: [darkIsland], removedNodes: [] }]);
  assert.equal(env.observers.length, 2);
  assert.equal(env.rafQueue.size, 1);
  env.flushRaf();
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  darkIslands.length = 0;
  env.observers[1].trigger([{ type: "childList", addedNodes: [], removedNodes: [darkIsland] }]);
  assert.equal(env.rafQueue.size, 1);
  env.flushRaf();
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);
  assert.equal(env.observers.length, 3);
  assert.deepEqual(
    [...env.observers[2].options.attributeFilter],
    ["class", "data-spirit-appearance"],
  );

  env.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: true,
    },
  });
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  const darkObserver = env.observers.at(-1);
  assert.equal(darkObserver.options.attributeOldValue, true);
  for (const attr of [
    "class",
    "style",
    "data-spirit-content-translucency",
    "data-spirit-appearance",
    "data-spirit-translucent-text",
    "data-spirit-no-plus-lighter",
    "data-state",
    "data-open",
  ]) {
    assert.ok(darkObserver.options.attributeFilter.includes(attr), `missing ${attr}`);
  }

  // Noisy mutations should NOT schedule a sync
  env.resetComputedStyleCalls();
  darkObserver.trigger([
    { type: "attributes", attributeName: "style", target: keepalive, oldValue: "width: 100px" },
    {
      type: "attributes",
      attributeName: "style",
      target: skeleton,
      oldValue: "--skeleton-shimmer-x: 10%",
    },
    {
      type: "attributes",
      attributeName: "style",
      target: layoutTarget,
      oldValue: "transform: translateY(0px); --skeleton-shimmer-x: 10%",
    },
    {
      type: "childList",
      addedNodes: [{ nodeType: 3, textContent: "hello" }],
      removedNodes: [],
    },
  ]);
  assert.equal(env.rafQueue.size, 0);

  layoutTarget.setAttribute("style", "transform: translateY(8px); background-color: rgb(5, 5, 5)");
  darkObserver.trigger([
    {
      type: "attributes",
      attributeName: "style",
      target: layoutTarget,
      oldValue: "transform: translateY(8px)",
    },
  ]);
  assert.equal(env.rafQueue.size, 1);
  env.flushRaf();
  assert.ok(env.getComputedStyleCalls() > 0);

  for (const attr of ["data-state", "data-open", "data-spirit-no-plus-lighter"]) {
    if (attr === "data-spirit-no-plus-lighter") {
      label.setAttribute("data-spirit-no-plus-lighter", "");
    }
    darkObserver.trigger([{ type: "attributes", attributeName: attr, target: label }]);
    assert.equal(env.rafQueue.size, 1, `expected sync scheduled for ${attr}`);
    env.flushRaf();
  }
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);

  label.removeAttribute("data-spirit-no-plus-lighter");
  darkObserver.trigger([
    { type: "attributes", attributeName: "data-spirit-no-plus-lighter", target: label },
  ]);
  env.flushRaf();
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  surface.computedStyle.backgroundColor = "rgb(18, 18, 18)";
  const mq = env.mediaQueries.get("(prefers-reduced-transparency: reduce)");
  assert.equal(mq?.listeners.size, 1);
  mq.fireChange(true);
  assert.equal(env.rafQueue.size, 1);
  env.flushRaf();
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), "false");

  env.send({
    type: "spirit-extension-page-context",
    locale: "en-US",
    theme: {
      htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
      htmlStyle: "",
      cssText: "",
      useTranslucency: false,
    },
  });
  assert.equal(darkObserver.disconnected, true);
  assert.equal(mq.listeners.size, 0);
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);
});
