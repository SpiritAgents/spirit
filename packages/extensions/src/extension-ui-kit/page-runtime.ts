type ExtensionPageIdentity = {
  channelId: string;
  extensionId: string;
  contributionId: string;
  instanceId: string;
};

type ExtensionPageContext = ExtensionPageIdentity & {
  initialParams?: unknown;
  params?: unknown;
  locale: string;
  dir?: "ltr" | "rtl";
  scope: unknown;
  workspaceRoot: string;
  sessionKey: string;
  visible: boolean;
  theme: {
    htmlClassName: string;
    htmlStyle: string;
    cssText: string;
  };
};

const rawPathSegments = location.pathname.split("/").filter(Boolean);
// Web Host serves extension pages under `/api/extension-ui/s/<grantToken>/{view|tab}/...`,
// whereas Electron serves them under `spirit://extension-ui/{view|tab}/...`.
const pathSegments =
  rawPathSegments[0] === "api" &&
  rawPathSegments[1] === "extension-ui" &&
  rawPathSegments[2] === "s" &&
  rawPathSegments.length >= 4
    ? rawPathSegments.slice(4)
    : rawPathSegments;
const surface = pathSegments[0];
let closed = false;
let mounted = false;
const identity: ExtensionPageIdentity = {
  extensionId: decodeURIComponent(pathSegments[1] ?? ""),
  contributionId: decodeURIComponent(pathSegments[2] ?? ""),
  instanceId: decodeURIComponent(pathSegments[3] ?? ""),
  channelId: new URLSearchParams(location.search).get("channelId") ?? "",
};
let currentContext: ExtensionPageContext | undefined;
let requested = false;
let resolveReady: ((context: ExtensionPageContext) => void) | undefined;
const readyPromise = new Promise<ExtensionPageContext>((resolve) => {
  resolveReady = resolve;
});
const contextListeners = new Set<(context: ExtensionPageContext) => void>();

function post(type: string, payload: Record<string, unknown> = {}): void {
  parent.postMessage({ type, ...identity, ...payload }, "*");
}

function ready(): Promise<ExtensionPageContext> {
  if (!requested) {
    requested = true;
    post("spirit-extension-page-ready-request");
  }
  return readyPromise;
}

const RTL_LANGUAGE_SUBTAGS = new Set([
  "ar",
  "he",
  "iw",
  "fa",
  "ur",
  "ps",
  "sd",
  "ug",
  "yi",
  "dv",
  "ckb",
  "syr",
  "nqo",
]);
const RTL_SCRIPT_SUBTAGS = new Set(["arab", "hebr", "syrc", "thaa", "nkoo", "adlm"]);

function resolveDocumentDirection(locale: string, dir?: "ltr" | "rtl"): "ltr" | "rtl" {
  if (dir === "ltr" || dir === "rtl") {
    return dir;
  }
  const normalized = locale.trim().split(/[@.]/u)[0]?.replace(/_/g, "-").toLowerCase();
  if (!normalized) {
    return "ltr";
  }
  const subtags = normalized.split("-");
  const primary = subtags[0];
  if (!primary || !/^[a-z]{2,3}$/u.test(primary)) {
    return "ltr";
  }
  for (let index = 1; index < subtags.length; index += 1) {
    const subtag = subtags[index]!;
    if (subtag.length === 1) {
      break;
    }
    if (/^[a-z]{4}$/u.test(subtag)) {
      return RTL_SCRIPT_SUBTAGS.has(subtag) ? "rtl" : "ltr";
    }
  }
  return RTL_LANGUAGE_SUBTAGS.has(primary) ? "rtl" : "ltr";
}

function applyContext(context: ExtensionPageContext): void {
  currentContext = context;
  document.documentElement.lang = context.locale;
  document.documentElement.dir = resolveDocumentDirection(context.locale, context.dir);
  document.documentElement.className = context.theme.htmlClassName;
  document.documentElement.setAttribute("style", context.theme.htmlStyle);
  let style = document.getElementById("spirit-extension-host-theme");
  if (!style) {
    style = document.createElement("style");
    style.id = "spirit-extension-host-theme";
    document.head.appendChild(style);
  }
  style.textContent = context.theme.cssText;
  resolveReady?.(context);
  for (const listener of contextListeners) {
    listener(context);
  }
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const pendingRequests = new Map<string, PendingRequest>();
const eventListeners = new Set<(event: { event: string; params?: unknown }) => void>();

window.addEventListener("message", (event) => {
  if (event.source !== parent) {
    return;
  }
  const data = event.data as Record<string, unknown> & { type?: string };
  if (
    data.extensionId !== identity.extensionId ||
    data.contributionId !== identity.contributionId ||
    data.instanceId !== identity.instanceId ||
    data.channelId !== identity.channelId
  ) {
    return;
  }
  if (data.type === "spirit-extension-page-context") {
    applyContext(data as ExtensionPageContext);
    return;
  }
  if (data.type === "spirit-extension-page-result") {
    const requestId = String(data.requestId ?? "");
    const pending = pendingRequests.get(requestId);
    if (!pending) {
      return;
    }
    pendingRequests.delete(requestId);
    if (data.ok === true) {
      pending.resolve(data.result);
    } else {
      pending.reject(new Error(String(data.error ?? "Extension tab request failed.")));
    }
    return;
  }
  if (data.type === "spirit-extension-page-event") {
    for (const listener of eventListeners) {
      listener({ event: String(data.event ?? ""), params: data.params });
    }
    return;
  }
  if (data.type === "spirit-extension-page-closed") {
    closed = true;
    const error = new Error("The extension tab was closed.");
    for (const pending of pendingRequests.values()) {
      pending.reject(error);
    }
    pendingRequests.clear();
    for (const pending of nativePending.values()) {
      pending.reject(error);
    }
    nativePending.clear();
    nativeProxies.clear();
    nativeListeners.clear();
    nativeNewWindowListeners.clear();
    nativeDevToolsToggleListeners.clear();
  }
});

const page = {
  ready,
  mounted(): void {
    if (closed || mounted) return;
    mounted = true;
    post("spirit-extension-page-ready");
    if (surface === "view") {
      const reportSize = () =>
        post("spirit-extension-page-size", {
          height: Math.ceil(document.body.getBoundingClientRect().height),
        });
      new ResizeObserver(reportSize).observe(document.body);
      reportSize();
    }
  },
  fail(error: unknown): void {
    post("spirit-extension-page-error", {
      error: error instanceof Error ? error.message : String(error),
    });
  },
  async openExtensionDetails(): Promise<void> {
    await page.request("host.openExtensionDetails");
  },
  async addAttachment(attachment: unknown): Promise<void> {
    if (surface !== "tab") throw new Error("Composer attachments require a live tab.");
    await page.request("host.composer.attach", attachment);
  },
  async openExternal(url: string): Promise<void> {
    await page.request("host.openExternal", { url });
  },
  request(method: string, params?: unknown): Promise<unknown> {
    if (closed) return Promise.reject(new Error("The extension page was closed."));
    const requestId =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `tab-request-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const promise = new Promise<unknown>((resolve, reject) => {
      pendingRequests.set(requestId, { resolve, reject });
    });
    post("spirit-extension-page-request", { requestId, method, params });
    return promise;
  },
  onEvent(listener: (event: { event: string; params?: unknown }) => void): () => void {
    eventListeners.add(listener);
    return () => eventListeners.delete(listener);
  },
  setChrome(patch: { title?: string; icon?: unknown; dirty?: boolean; params?: unknown }): void {
    post("spirit-extension-tab-chrome", { patch });
  },
  onContextChange(listener: (context: ExtensionPageContext) => void): () => void {
    contextListeners.add(listener);
    if (currentContext) {
      listener(currentContext);
    }
    return () => contextListeners.delete(listener);
  },
};

type NativeRequest = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
};
type NativeCaptureRect = { x: number; y: number; width: number; height: number };
type NativeProxy = {
  viewId: string;
  navigate: (url: string) => Promise<unknown>;
  goBack: () => Promise<unknown>;
  goForward: () => Promise<unknown>;
  reload: () => Promise<unknown>;
  getState: () => Promise<unknown>;
  capture: (rect?: NativeCaptureRect) => Promise<string>;
  executeScript: (code: string) => Promise<unknown>;
  insertCss: (css: string) => Promise<string>;
  removeCss: (cssKey: string) => Promise<void>;
  openDevTools: (region: Element) => Promise<void>;
  closeDevTools: () => Promise<void>;
  setInteractive: (interactive: boolean) => void;
  destroy: () => Promise<void>;
  onEvent: (listener: (state: unknown) => void) => () => void;
  onNewWindow: (listener: (url: string) => void) => () => void;
  onDevToolsToggle: (listener: () => void) => () => void;
};

const nativePending = new Map<string, NativeRequest>();
const nativeProxies = new Map<string, NativeProxy>();
const nativeListeners = new Map<string, Set<(state: unknown) => void>>();
const nativeNewWindowListeners = new Map<string, Set<(url: string) => void>>();
const nativeDevToolsToggleListeners = new Map<string, Set<() => void>>();

function nativeRequest(operation: string, payload: Record<string, unknown>): Promise<any> {
  const requestId =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `native-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const promise = new Promise((resolve, reject) => {
    nativePending.set(requestId, { resolve, reject });
  });
  post("spirit-extension-web-view-request", { requestId, operation, ...payload });
  return promise;
}

function localRect(element: Element): Record<string, number> {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function createNativeWebView(
  element: Element,
  options: {
    url?: string;
    partition?: string;
    navigationPolicy?: "in-place" | "same-origin";
  } = {},
): Promise<NativeProxy> {
  return nativeRequest("create", {
    localRect: localRect(element),
    visible: element.getClientRects().length > 0,
    url: options.url ?? "about:blank",
    ...(options.partition === undefined ? {} : { partition: options.partition }),
    ...(options.navigationPolicy === undefined
      ? {}
      : { navigationPolicy: options.navigationPolicy }),
  }).then(({ viewId }) => {
    const listeners = new Set<(state: unknown) => void>();
    const newWindowListeners = new Set<(url: string) => void>();
    const devToolsToggleListeners = new Set<() => void>();
    nativeListeners.set(viewId, listeners);
    nativeNewWindowListeners.set(viewId, newWindowListeners);
    nativeDevToolsToggleListeners.set(viewId, devToolsToggleListeners);
    let destroyed = false;
    let interactive = true;
    let devToolsGeneration = 0;
    let cleanupDevToolsObserver: (() => void) | undefined;
    let sendDevToolsBounds: (() => void) | undefined;

    const sendBounds = () => {
      if (!destroyed) {
        void nativeRequest("bounds", {
          viewId,
          localRect: localRect(element),
          visible: element.getClientRects().length > 0,
          interactive,
        }).catch(() => undefined);
      }
    };
    const observer = new ResizeObserver(sendBounds);
    observer.observe(element);
    window.addEventListener("resize", sendBounds);
    window.addEventListener("scroll", sendBounds, true);
    const cleanup = () => {
      if (destroyed) {
        return;
      }
      destroyed = true;
      cleanupDevToolsObserver?.();
      cleanupDevToolsObserver = undefined;
      sendDevToolsBounds = undefined;
      observer.disconnect();
      window.removeEventListener("resize", sendBounds);
      window.removeEventListener("scroll", sendBounds, true);
      nativeProxies.delete(viewId);
      nativeListeners.delete(viewId);
      nativeNewWindowListeners.delete(viewId);
      nativeDevToolsToggleListeners.delete(viewId);
    };
    const proxy: NativeProxy = {
      viewId,
      navigate: (url) => nativeRequest("navigate", { viewId, url }),
      goBack: () => nativeRequest("goBack", { viewId }),
      goForward: () => nativeRequest("goForward", { viewId }),
      reload: () => nativeRequest("reload", { viewId }),
      getState: () => nativeRequest("getState", { viewId }),
      capture: (rect) => nativeRequest("capture", rect ? { viewId, rect } : { viewId }),
      executeScript: (code) => nativeRequest("executeScript", { viewId, code }),
      insertCss: (css) => nativeRequest("insertCss", { viewId, css }),
      removeCss: (cssKey) => nativeRequest("removeCss", { viewId, cssKey }),
      openDevTools: async (region: Element) => {
        const generation = ++devToolsGeneration;
        cleanupDevToolsObserver?.();
        const send = () => {
          if (!destroyed && generation === devToolsGeneration) {
            void nativeRequest("devtoolsBounds", {
              viewId,
              localRect: localRect(region),
              visible: region.getClientRects().length > 0,
              interactive,
            }).catch(() => undefined);
          }
        };
        sendDevToolsBounds = send;
        const devToolsObserver = new ResizeObserver(send);
        devToolsObserver.observe(region);
        window.addEventListener("resize", send);
        window.addEventListener("scroll", send, true);
        cleanupDevToolsObserver = () => {
          devToolsObserver.disconnect();
          window.removeEventListener("resize", send);
          window.removeEventListener("scroll", send, true);
        };
        try {
          await nativeRequest("openDevTools", {
            viewId,
            localRect: localRect(region),
            visible: region.getClientRects().length > 0,
            interactive,
          });
          if (destroyed || generation !== devToolsGeneration) {
            cleanupDevToolsObserver?.();
            cleanupDevToolsObserver = undefined;
            sendDevToolsBounds = undefined;
            if (!destroyed) {
              void nativeRequest("closeDevTools", { viewId }).catch(() => undefined);
            }
            return;
          }
          send();
        } catch (error) {
          if (generation === devToolsGeneration) {
            cleanupDevToolsObserver?.();
            cleanupDevToolsObserver = undefined;
            sendDevToolsBounds = undefined;
          }
          throw error;
        }
      },
      closeDevTools: async () => {
        devToolsGeneration += 1;
        cleanupDevToolsObserver?.();
        cleanupDevToolsObserver = undefined;
        sendDevToolsBounds = undefined;
        await nativeRequest("closeDevTools", { viewId });
      },
      setInteractive: (nextInteractive: boolean) => {
        interactive = nextInteractive;
        sendBounds();
        sendDevToolsBounds?.();
      },
      destroy: async () => {
        try {
          await nativeRequest("destroy", { viewId });
        } finally {
          cleanup();
        }
      },
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onNewWindow: (listener) => {
        newWindowListeners.add(listener);
        return () => newWindowListeners.delete(listener);
      },
      onDevToolsToggle: (listener) => {
        devToolsToggleListeners.add(listener);
        return () => devToolsToggleListeners.delete(listener);
      },
    };
    nativeProxies.set(viewId, proxy);
    sendBounds();
    return proxy;
  });
}

window.addEventListener("message", (event) => {
  if (event.source !== parent) {
    return;
  }
  const data = event.data as Record<string, unknown> & { type?: string };
  if (
    data.extensionId !== identity.extensionId ||
    data.contributionId !== identity.contributionId ||
    data.instanceId !== identity.instanceId ||
    data.channelId !== identity.channelId
  ) {
    return;
  }
  if (data.type === "spirit-extension-web-view-result") {
    const requestId = String(data.requestId ?? "");
    const pending = nativePending.get(requestId);
    if (!pending) {
      return;
    }
    nativePending.delete(requestId);
    if (data.ok === true) {
      pending.resolve(data.result);
    } else {
      pending.reject(new Error(String(data.error ?? "Native WebView request failed.")));
    }
    return;
  }
  if (data.type === "spirit-extension-web-view-event") {
    if (data.kind === "new-window") {
      const listeners = nativeNewWindowListeners.get(String(data.viewId ?? ""));
      const url = typeof data.url === "string" ? data.url : "";
      if (listeners && url) {
        for (const listener of listeners) {
          listener(url);
        }
      }
      return;
    }
    if (data.kind === "devtools-toggle") {
      const listeners = nativeDevToolsToggleListeners.get(String(data.viewId ?? ""));
      if (listeners) {
        for (const listener of listeners) {
          listener();
        }
      }
      return;
    }
    const state = data.state as { viewId?: string };
    const listeners = nativeListeners.get(String(state?.viewId ?? ""));
    if (listeners) {
      for (const listener of listeners) {
        listener(state);
      }
    }
  }
});

const webViews = { create: createNativeWebView };
const view = {
  ...page,
  close: (result?: unknown) => post("spirit-extension-page-close", { result }),
};
Object.assign(window, {
  spirit: {
    page,
    ...(surface === "tab" ? { tab: page, webViews } : { view }),
  },
});
// Automatic failures cover bootstrap only; mounted pages can still explicitly report a fatal failure.
window.addEventListener(
  "error",
  (event) => {
    if (mounted || closed) return;
    const target = event.target;
    const resource = target as Element | null;
    const bootstrapAsset =
      resource?.tagName === "SCRIPT" ||
      (resource?.tagName === "LINK" && (resource as HTMLLinkElement).rel === "stylesheet");
    if (target === window || bootstrapAsset)
      page.fail(event.message || "Extension page resource failed to load.");
  },
  true,
);
window.addEventListener("unhandledrejection", (event) => {
  if (!mounted && !closed) page.fail(event.reason);
});
void ready();
