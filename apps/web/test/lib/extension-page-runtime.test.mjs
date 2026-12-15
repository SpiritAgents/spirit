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

function runtime(pathname = "/view/personal%2Fdemo/authorize/instance-1/index.html") {
  const listeners = new Map();
  const messages = [];
  const parent = { postMessage: (message) => messages.push(message) };
  const document = {
    documentElement: { setAttribute() {} },
    body: { getBoundingClientRect: () => ({ height: 200 }) },
    getElementById: () => undefined,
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
    URLSearchParams,
    crypto: { randomUUID: () => "rpc-1" },
    location: {
      pathname,
      search: "?channelId=channel-1",
    },
    ResizeObserver: class {
      observe() {}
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
  return { messages, page: window.spirit.view, send, document, fire };
}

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

test("strips spirit-desktop-translucency for opaque hosts and classifies backdrops when translucent", () => {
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

  const listeners = new Map();
  const makeEl = (tag, bg, parent = null) => {
    const attrs = new Map();
    return {
      tagName: tag,
      parentElement: parent,
      bg,
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, v),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
    };
  };
  const rootEl = { className: "", setAttribute() {} };
  const translucentContainer = makeEl("DIV", "oklab(0 0 0 / 0.8)", null);
  const translucentText = makeEl("SPAN", "rgba(0, 0, 0, 0)", translucentContainer);
  const opaqueCard = makeEl("DIV", "rgb(9, 9, 9)", translucentContainer);
  const opaqueCardText = makeEl("SPAN", "rgba(0, 0, 0, 0)", opaqueCard);
  const candidates = [translucentText, opaqueCardText];
  const parent = { postMessage() {} };
  const doc = {
    documentElement: rootEl,
    body: { getBoundingClientRect: () => ({ height: 200 }) },
    getElementById: () => undefined,
    createElement: () => ({}),
    head: { appendChild() {} },
    querySelectorAll: (selector) =>
      selector.includes("data-spirit-native-translucent-backdrop")
        ? candidates.filter((el) => el.hasAttribute("data-spirit-native-translucent-backdrop"))
        : candidates,
  };
  const win = {
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    getComputedStyle: (el) => ({
      backgroundColor: el.bg ?? "rgba(0, 0, 0, 0)",
      backgroundImage: "none",
      backgroundClip: "border-box",
    }),
  };
  vm.runInNewContext(source, {
    window: win,
    document: doc,
    parent,
    URLSearchParams,
    crypto: { randomUUID: () => "rpc-2" },
    location: {
      pathname: "/tab/personal%2Fdemo/browser/instance-1/index.html",
      search: "?channelId=channel-1",
    },
    ResizeObserver: class {
      observe() {}
    },
  });
  for (const listener of listeners.get("message") ?? []) {
    listener({
      source: parent,
      data: {
        type: "spirit-extension-page-context",
        extensionId: "personal/demo",
        contributionId: "browser",
        instanceId: "instance-1",
        channelId: "channel-1",
        locale: "en-US",
        theme: {
          htmlClassName: "dark spirit-desktop-native spirit-desktop-translucency",
          htmlStyle: "",
          cssText: "",
          useTranslucency: true,
        },
      },
    });
  }
  assert.equal(rootEl.className, "dark spirit-desktop-native spirit-desktop-translucency");
  assert.equal(translucentText.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(opaqueCardText.getAttribute("data-spirit-native-translucent-backdrop"), "false");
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

  // Closing disconnects observer, detaches media query, clears attribute, and blocks late context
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

  // 1. Multi-layer gradient where second layer is opaque -> opaque backdrop ("false")
  const multiLayerOpaque = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: {
      backgroundImage:
        "linear-gradient(rgba(0, 0, 0, 0.2), rgba(0, 0, 0, 0.1)), linear-gradient(rgb(12, 12, 12), rgb(24, 24, 24))",
      backgroundClip: "text, border-box",
    },
  });
  const textInMultiLayer = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: multiLayerOpaque,
  });

  // 2. Partial no-repeat gradient (50% 100%) -> NOT opaque ("true")
  const partialNoRepeat = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: {
      backgroundImage: "linear-gradient(rgb(10, 10, 10), rgb(20, 20, 20))",
      backgroundRepeat: "no-repeat",
      backgroundSize: "50% 100%",
    },
  });
  const textInPartialNoRepeat = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: partialNoRepeat,
  });

  // 3. repeat-x gradient with fixed height -> NOT opaque ("true")
  const repeatXStripe = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: {
      backgroundImage: "linear-gradient(rgb(10, 10, 10), rgb(20, 20, 20))",
      backgroundRepeat: "repeat-x",
      backgroundSize: "100% 2px",
    },
  });
  const textInRepeatX = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: repeatXStripe,
  });

  // 4. no-repeat with auto auto -> full box opaque ("false")
  const fullNoRepeatAuto = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: {
      backgroundImage: "linear-gradient(rgb(10, 10, 10), rgb(20, 20, 20))",
      backgroundRepeat: "no-repeat",
      backgroundSize: "auto auto",
    },
  });
  const textInFullNoRepeatAuto = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: fullNoRepeatAuto,
  });

  // 5. 4-arg comma rgb() / hsl() translucent and malformed rgb() -> fail safe non-opaque ("true")
  const fourArgRgbTranslucent = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: { backgroundColor: "rgb(0, 0, 0, 0)" },
  });
  const textInFourArgRgb = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: fourArgRgbTranslucent,
  });

  const fourArgHslTranslucent = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: { backgroundColor: "hsl(210, 50%, 50%, 0.25)" },
  });
  const textInFourArgHsl = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: fourArgHslTranslucent,
  });

  const fourArgRgbOpaque = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: { backgroundColor: "rgb(10, 10, 10, 1)" },
  });
  const textInFourArgRgbOpaque = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: fourArgRgbOpaque,
  });

  const malformedRgb = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: { backgroundColor: "rgb(not-a-color)" },
  });
  const textInMalformedRgb = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: malformedRgb,
  });

  // 6. currentcolor / color-mix( / var( gradients fail safe -> NOT opaque ("true")
  const currentColorGrad = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: { backgroundImage: "linear-gradient(currentcolor, rgb(10, 10, 10))" },
  });
  const textInCurrentColor = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: currentColorGrad,
  });

  const colorMixGrad = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: {
      backgroundImage: "linear-gradient(color-mix(in oklab, white 50%, transparent), #111111)",
    },
  });
  const textInColorMix = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: colorMixGrad,
  });

  const varGrad = makeMockElement({
    tag: "DIV",
    parent: translucentRoot,
    style: { backgroundImage: "linear-gradient(var(--surface-bg), #111111)" },
  });
  const textInVarGrad = makeMockElement({
    tag: "SPAN",
    className: "text-muted-foreground",
    parent: varGrad,
  });

  // 7. Non-form-control bg-card / bg-composer-surface/* / opaque own backdrop skipped; <input> still classified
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
    textInMultiLayer,
    textInPartialNoRepeat,
    textInRepeatX,
    textInFullNoRepeatAuto,
    textInFourArgRgb,
    textInFourArgHsl,
    textInFourArgRgbOpaque,
    textInMalformedRgb,
    textInCurrentColor,
    textInColorMix,
    textInVarGrad,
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

  assert.equal(textInMultiLayer.getAttribute("data-spirit-native-translucent-backdrop"), "false");
  assert.equal(
    textInPartialNoRepeat.getAttribute("data-spirit-native-translucent-backdrop"),
    "true",
  );
  assert.equal(textInRepeatX.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(
    textInFullNoRepeatAuto.getAttribute("data-spirit-native-translucent-backdrop"),
    "false",
  );
  assert.equal(textInFourArgRgb.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(textInFourArgHsl.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(
    textInFourArgRgbOpaque.getAttribute("data-spirit-native-translucent-backdrop"),
    "false",
  );
  assert.equal(textInMalformedRgb.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(textInCurrentColor.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(textInColorMix.getAttribute("data-spirit-native-translucent-backdrop"), "true");
  assert.equal(textInVarGrad.getAttribute("data-spirit-native-translucent-backdrop"), "true");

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

  // Start in Light Mode: no scan, minimal observer filter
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

  // Adding a dark island in Light Mode upgrades observer to dark mode and classifies
  const darkIsland = makeMockElement({ tag: "DIV", className: "dark" });
  darkIslands.push(darkIsland);
  env.observers[0].trigger([{ type: "childList", addedNodes: [darkIsland], removedNodes: [] }]);
  assert.equal(env.observers.length, 2);
  assert.equal(env.rafQueue.size, 1);
  env.flushRaf();
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), "true");

  // Removing the dark island downgrades back to Light Mode and clears attributes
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

  // Switch to Dark Mode: full attributeFilter + attributeOldValue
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

  // Relevant inline background style change schedules sync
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

  // Observed attributes (data-state, data-open, data-spirit-no-plus-lighter) trigger re-sync
  for (const attr of ["data-state", "data-open", "data-spirit-no-plus-lighter"]) {
    if (attr === "data-spirit-no-plus-lighter") {
      label.setAttribute("data-spirit-no-plus-lighter", "");
    }
    darkObserver.trigger([{ type: "attributes", attributeName: attr, target: label }]);
    assert.equal(env.rafQueue.size, 1, `expected sync scheduled for ${attr}`);
    env.flushRaf();
  }
  assert.equal(label.getAttribute("data-spirit-native-translucent-backdrop"), null);

  // Restore label and verify prefers-reduced-transparency matchMedia change re-syncs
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

  // Deactivating translucency detaches media query listener and observer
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
