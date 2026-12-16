import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";

import {
  SPIRIT_EXTENSION_WEB_VIEW_EVENT,
  SPIRIT_EXTENSION_WEB_VIEW_REQUEST,
  SPIRIT_EXTENSION_WEB_VIEW_RESULT,
} from "@/lib/extension-tab-frame";
import type {
  DesktopExtensionWebViewBounds,
  DesktopExtensionWebViewCaptureRect,
  DesktopExtensionWebViewEvent,
  DesktopExtensionWebViewNavigationPolicy,
  DesktopExtensionWebViewRequest,
  DesktopExtensionWebViewState,
} from "@spiritagent/api/types";
import type { WorkspaceExtensionToolTab } from "@/lib/workspace-tool-tabs";

export const EXTENSION_WEBVIEW_WEBPREFERENCES = "contextIsolation=yes, sandbox=yes";

const PARTITION_KEY_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;

function buildExtensionWebViewPartition(
  extensionId: string,
  viewId: string,
  partition?: string,
): string {
  if (!partition) {
    return `extension-webview-${viewId}`;
  }
  if (!PARTITION_KEY_PATTERN.test(partition)) {
    throw new Error("Invalid extension web view partition key.");
  }
  const safeExtension = extensionId.replace(/[^A-Za-z0-9._-]/gu, "_");
  return `persist:spirit-ext-${safeExtension}-${partition}`;
}

function canReadWebviewGuestId(wv: SpiritWebviewTag): boolean {
  try {
    const id = wv.getWebContentsId();
    return typeof id === "number" && Number.isFinite(id);
  } catch {
    return false;
  }
}

function waitForWebviewDomReady(wv: SpiritWebviewTag): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      wv.removeEventListener("dom-ready", onDomReady);
      wv.removeEventListener("did-attach", onDidAttach);
      resolve();
    };
    const onDomReady = () => finish();
    const onDidAttach = () => {
      if (canReadWebviewGuestId(wv)) {
        finish();
      }
    };
    if (canReadWebviewGuestId(wv)) {
      finish();
      return;
    }
    wv.addEventListener("dom-ready", onDomReady);
    wv.addEventListener("did-attach", onDidAttach);
  });
}

type LocalSurface = {
  bounds: DesktopExtensionWebViewBounds;
  visible: boolean;
  interactive: boolean;
  element: SpiritWebviewTag;
  lastSize?: { width: number; height: number };
  /** An extension debugger drives the view; see layoutSurface. */
  automated?: boolean;
};

/** Layout size of a web view that has never been shown. */
const HIDDEN_SIZE = { width: 1280, height: 800 };

type LocalRegion = LocalSurface & {
  devtools?: LocalSurface;
};

export function useExtensionWebViewBridge({
  tab,
  active,
  attempt,
  iframeRef,
  iframeElement,
  onWebView,
  subscribeEvents,
}: {
  tab: WorkspaceExtensionToolTab;
  active: boolean;
  attempt: number;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  iframeElement?: HTMLIFrameElement | null;
  onWebView?: (request: DesktopExtensionWebViewRequest) => Promise<unknown>;
  subscribeEvents?: (callback: (event: DesktopExtensionWebViewEvent) => void) => () => void;
}) {
  const regionsRef = useRef(new Map<string, LocalRegion>());
  const generationRef = useRef<{ attempt: number; lifecycleKey: string }>({
    attempt: -1,
    lifecycleKey: "",
  });

  const layoutSurface = useCallback(
    (surface: LocalSurface) => {
      const iframe = iframeElement ?? iframeRef.current;
      if (!iframe) {
        return;
      }
      const left = Math.max(0, surface.bounds.x);
      const top = Math.max(0, surface.bounds.y);
      const right = Math.min(iframe.clientWidth, surface.bounds.x + surface.bounds.width);
      const bottom = Math.min(iframe.clientHeight, surface.bounds.y + surface.bounds.height);
      const width = Math.max(0, right - left);
      const height = Math.max(0, bottom - top);
      const visible = active && surface.visible && width > 0 && height > 0;
      if (width > 0 && height > 0) {
        surface.lastSize = { width, height };
      }
      // A collapsed panel lays the view out at zero size; hidden views keep their last real size
      // so background automation (layout, screenshots) still sees a usable viewport.
      const size = width > 0 && height > 0 ? { width, height } : (surface.lastSize ?? HIDDEN_SIZE);
      if (!visible && surface.automated) {
        // Chromium paints a guest only while it is visible and unclipped in the window, so an
        // automated background view stays laid out on screen, fully transparent and inert.
        Object.assign(surface.element.style, {
          position: "fixed",
          left: "0px",
          top: "0px",
          width: `${size.width}px`,
          height: `${size.height}px`,
          visibility: "visible",
          opacity: "0",
          zIndex: "-1",
          pointerEvents: "none",
        });
        return;
      }
      Object.assign(surface.element.style, {
        position: "",
        opacity: "",
        zIndex: "",
        left: `${iframe.offsetLeft + left}px`,
        top: `${iframe.offsetTop + top}px`,
        width: `${size.width}px`,
        height: `${size.height}px`,
        visibility: visible ? "visible" : "hidden",
        pointerEvents: surface.interactive ? "" : "none",
      });
    },
    [active, iframeElement, iframeRef],
  );

  const syncLayout = useCallback(() => {
    for (const region of regionsRef.current.values()) {
      layoutSurface(region);
      if (region.devtools) {
        layoutSurface(region.devtools);
      }
    }
  }, [layoutSurface]);

  const handleRequest = useCallback(
    async (operation: string, payload: Record<string, unknown>) => {
      const api = onWebView;
      if (!api) {
        throw new Error("Native WebView is unavailable in this host.");
      }
      const generation = generationRef.current;
      if (operation === "create") {
        const partitionKey = typeof payload.partition === "string" ? payload.partition : undefined;
        const navigationPolicy =
          payload.navigationPolicy === "same-origin" || payload.navigationPolicy === "in-place"
            ? (payload.navigationPolicy as DesktopExtensionWebViewNavigationPolicy)
            : undefined;
        const initialSurface = {
          bounds: readBounds(payload.localRect),
          visible: payload.visible !== false,
          interactive: payload.interactive !== false,
        };
        const state = (await api({
          operation: "create",
          extensionId: tab.extensionId,
          contributionId: tab.contributionId,
          instanceId: tab.instanceId,
          url: typeof payload.url === "string" ? payload.url : "about:blank",
          ...(partitionKey === undefined ? {} : { partition: partitionKey }),
          ...(navigationPolicy === undefined ? {} : { navigationPolicy }),
        })) as DesktopExtensionWebViewState;
        if (generation !== generationRef.current) {
          await api({ operation: "destroy", viewId: state.viewId });
          throw new Error("The extension tab was closed.");
        }
        const iframe = iframeRef.current;
        if (!iframe?.parentElement) {
          await api({ operation: "destroy", viewId: state.viewId });
          throw new Error("The extension tab has no webview container.");
        }
        const element = document.createElement("webview") as SpiritWebviewTag;
        element.setAttribute("src", "about:blank");
        element.setAttribute(
          "partition",
          buildExtensionWebViewPartition(tab.extensionId, state.viewId, partitionKey),
        );
        element.setAttribute("webpreferences", EXTENSION_WEBVIEW_WEBPREFERENCES);
        element.setAttribute("data-extension-web-view-id", state.viewId);
        element.className = "electron-no-drag absolute";
        const region: LocalRegion = { ...initialSurface, element };
        regionsRef.current.set(state.viewId, region);
        iframe.parentElement.appendChild(element);
        layoutSurface(region);
        try {
          await waitForWebviewDomReady(element);
          if (generation !== generationRef.current) {
            throw new Error("The extension tab was closed.");
          }
          const attachedState = (await api({
            operation: "attach",
            viewId: state.viewId,
            guestWebContentsId: element.getWebContentsId(),
          })) as DesktopExtensionWebViewState;
          if (generation !== generationRef.current) {
            throw new Error("The extension tab was closed.");
          }
          return { viewId: state.viewId, state: attachedState };
        } catch (error) {
          if (regionsRef.current.get(state.viewId) === region) {
            regionsRef.current.delete(state.viewId);
            element.remove();
            await api({ operation: "destroy", viewId: state.viewId }).catch(() => undefined);
          }
          throw error;
        }
      }
      const viewId = String(payload.viewId ?? "");
      const region = regionsRef.current.get(viewId);
      if (!viewId || !region) {
        throw new Error("Native WebView is not owned by this extension tab.");
      }
      if (operation === "bounds") {
        region.bounds = readBounds(payload.localRect);
        region.visible = payload.visible !== false;
        if (typeof payload.interactive === "boolean") {
          region.interactive = payload.interactive;
        }
        layoutSurface(region);
        return undefined;
      }
      if (operation === "navigate") {
        return api({ operation: "navigate", viewId, url: String(payload.url ?? "") });
      }
      if (operation === "goBack") {
        return api({ operation: "goBack", viewId });
      }
      if (operation === "goForward") {
        return api({ operation: "goForward", viewId });
      }
      if (operation === "reload") {
        return api({ operation: "reload", viewId });
      }
      if (operation === "getState") {
        return api({ operation: "getState", viewId });
      }
      if (operation === "capture") {
        const rect = payload.rect ? readCaptureRect(payload.rect) : undefined;
        return api(
          rect ? { operation: "capture", viewId, rect } : { operation: "capture", viewId },
        );
      }
      if (operation === "executeScript") {
        return api({ operation: "executeScript", viewId, code: String(payload.code ?? "") });
      }
      if (operation === "insertCss") {
        return api({ operation: "insertCss", viewId, css: String(payload.css ?? "") });
      }
      if (operation === "removeCss") {
        return api({ operation: "removeCss", viewId, cssKey: String(payload.cssKey ?? "") });
      }
      if (operation === "openDevTools") {
        const iframe = iframeRef.current;
        if (!iframe?.parentElement) {
          throw new Error("The extension tab has no webview container.");
        }
        if (region.devtools) {
          region.devtools.bounds = readBounds(payload.localRect);
          region.devtools.visible = payload.visible !== false;
          if (typeof payload.interactive === "boolean") {
            region.devtools.interactive = payload.interactive;
          }
          layoutSurface(region.devtools);
          return undefined;
        }
        const devtoolsElement = document.createElement("webview") as SpiritWebviewTag;
        devtoolsElement.setAttribute("src", "about:blank");
        devtoolsElement.setAttribute("partition", `extension-webview-devtools-${viewId}`);
        devtoolsElement.setAttribute("webpreferences", EXTENSION_WEBVIEW_WEBPREFERENCES);
        devtoolsElement.setAttribute("data-extension-web-view-devtools-for", viewId);
        devtoolsElement.className = "electron-no-drag absolute";
        const devtoolsSurface: LocalSurface = {
          bounds: readBounds(payload.localRect),
          visible: payload.visible !== false,
          interactive: payload.interactive !== false,
          element: devtoolsElement,
        };
        region.devtools = devtoolsSurface;
        iframe.parentElement.appendChild(devtoolsElement);
        layoutSurface(devtoolsSurface);
        try {
          await waitForWebviewDomReady(devtoolsElement);
          if (generation !== generationRef.current || region.devtools !== devtoolsSurface) {
            throw new Error("The extension DevTools view was closed.");
          }
          const result = (await api({
            operation: "attachDevTools",
            viewId,
            devtoolsGuestWebContentsId: devtoolsElement.getWebContentsId(),
          })) as { opened?: boolean } | undefined;
          if (generation !== generationRef.current || region.devtools !== devtoolsSurface) {
            throw new Error("The extension DevTools view was closed.");
          }
          if (result?.opened) {
            // On Win32, titleBarOverlay forces native dock to become detach (electron/electron#42079),
            // so setDevToolsWebContents is used to render DevTools inside this webview.
            try {
              await devtoolsElement.executeJavaScript("window.location.reload()");
            } catch {
              devtoolsElement.reload();
            }
          }
          return undefined;
        } catch (error) {
          if (region.devtools === devtoolsSurface) {
            region.devtools = undefined;
            devtoolsElement.remove();
            await api({ operation: "closeDevTools", viewId }).catch(() => undefined);
          }
          throw error;
        }
      }
      if (operation === "devtoolsBounds") {
        if (region.devtools) {
          region.devtools.bounds = readBounds(payload.localRect);
          region.devtools.visible = payload.visible !== false;
          if (typeof payload.interactive === "boolean") {
            region.devtools.interactive = payload.interactive;
          }
          layoutSurface(region.devtools);
        }
        return undefined;
      }
      if (operation === "closeDevTools") {
        const devtools = region.devtools;
        region.devtools = undefined;
        devtools?.element.remove();
        return api({ operation: "closeDevTools", viewId });
      }
      if (operation === "destroy") {
        try {
          return await api({ operation: "destroy", viewId });
        } finally {
          regionsRef.current.delete(viewId);
          region.devtools?.element.remove();
          region.devtools = undefined;
          region.element.remove();
        }
      }
      throw new Error(`Unknown native WebView operation: ${operation}`);
    },
    [iframeRef, layoutSurface, onWebView, tab],
  );

  const onScheduledLayout = useEffectEvent(() => {
    syncLayout();
  });

  useEffect(() => {
    const observedIframe = iframeElement ?? iframeRef.current;
    if (!observedIframe) {
      return;
    }
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => onScheduledLayout());
    };
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : undefined;
    resizeObserver?.observe(observedIframe);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [iframeElement, iframeRef]);

  const destroyWebView = useEffectEvent((viewId: string) => {
    void onWebView?.({ operation: "destroy", viewId }).catch(() => undefined);
  });

  const lifecycleKey = `${tab.extensionId}\u0000${tab.contributionId}\u0000${tab.instanceId}\u0000${tab.channelId}\u0000${attempt}`;

  useEffect(() => {
    generationRef.current = { attempt, lifecycleKey };
    return () => {
      generationRef.current = { attempt: -1, lifecycleKey: "" };
      for (const [viewId, region] of regionsRef.current) {
        region.devtools?.element.remove();
        region.devtools = undefined;
        region.element.remove();
        destroyWebView(viewId);
      }
      regionsRef.current.clear();
    };
  }, [attempt, lifecycleKey]);

  useLayoutEffect(() => {
    syncLayout();
  }, [syncLayout]);

  const onWebViewEvent = useEffectEvent((event: DesktopExtensionWebViewEvent) => {
    if (
      event.extensionId !== tab.extensionId ||
      event.contributionId !== tab.contributionId ||
      event.instanceId !== tab.instanceId ||
      event.channelId !== tab.channelId
    ) {
      return;
    }
    if (event.kind === "automation") {
      const region = regionsRef.current.get(event.viewId);
      if (region) {
        region.automated = event.automated;
        syncLayout();
      }
      return;
    }
    iframeRef.current?.contentWindow?.postMessage(
      { type: SPIRIT_EXTENSION_WEB_VIEW_EVENT, ...event },
      "*",
    );
  });

  useEffect(() => {
    if (!subscribeEvents) {
      return;
    }
    return subscribeEvents((event) => onWebViewEvent(event));
  }, [subscribeEvents]);

  return useCallback(
    (data: Record<string, unknown>): boolean => {
      if (data.type !== SPIRIT_EXTENSION_WEB_VIEW_REQUEST) {
        return false;
      }
      const requestId = String(data.requestId ?? "");
      void handleRequest(String(data.operation ?? ""), data).then(
        (result) => {
          iframeRef.current?.contentWindow?.postMessage(
            { type: SPIRIT_EXTENSION_WEB_VIEW_RESULT, ...tab, requestId, ok: true, result },
            "*",
          );
        },
        (error: unknown) => {
          iframeRef.current?.contentWindow?.postMessage(
            {
              type: SPIRIT_EXTENSION_WEB_VIEW_RESULT,
              ...tab,
              requestId,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            },
            "*",
          );
        },
      );
      return true;
    },
    [handleRequest, iframeRef, tab],
  );
}

function readBounds(value: unknown): DesktopExtensionWebViewBounds {
  const input = value as Partial<DesktopExtensionWebViewBounds> | undefined;
  return {
    x: finiteOrZero(input?.x),
    y: finiteOrZero(input?.y),
    width: Math.max(0, finiteOrZero(input?.width)),
    height: Math.max(0, finiteOrZero(input?.height)),
  };
}

function readCaptureRect(value: unknown): DesktopExtensionWebViewCaptureRect {
  const input = value as Partial<DesktopExtensionWebViewCaptureRect> | undefined;
  return {
    x: Math.max(0, Math.round(finiteOrZero(input?.x))),
    y: Math.max(0, Math.round(finiteOrZero(input?.y))),
    width: Math.max(1, Math.round(finiteOrZero(input?.width))),
    height: Math.max(1, Math.round(finiteOrZero(input?.height))),
  };
}

function finiteOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
