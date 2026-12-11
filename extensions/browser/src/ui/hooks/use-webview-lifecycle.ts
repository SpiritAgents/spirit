import { useEffect, useRef, useState, type RefObject } from "react";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
  SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-toolkit/desktop-ui";
import { warnBrowserError } from "../lib/browser-errors.js";

export interface UseWebViewLifecycleOptions {
  instanceId: string;
  hasPage: boolean;
  browserUrl: string | undefined;
  latestBrowserUrlRef: RefObject<string | undefined>;
  pageRegionRef: RefObject<HTMLDivElement | null>;
  webViewRef: RefObject<SpiritDesktopWebViewPageApi | null>;
  page: Pick<SpiritDesktopTabPageApi, "request">;
  webViews: SpiritDesktopWebViewsPageApi;
  onState: (state: SpiritDesktopWebViewState) => void;
  onError: (operation: string, error: unknown) => void;
}

export function useWebViewLifecycle({
  instanceId,
  hasPage,
  browserUrl,
  latestBrowserUrlRef,
  pageRegionRef,
  webViewRef,
  page,
  webViews,
  onState,
  onError,
}: UseWebViewLifecycleOptions) {
  const [webViewReady, setWebViewReady] = useState(false);

  // Create and manage the native WebView whenever leaving the New Tab page.
  useEffect(() => {
    if (!hasPage) {
      return;
    }
    const region = pageRegionRef.current;
    const initialUrl = latestBrowserUrlRef.current;
    if (!region || !initialUrl) {
      return;
    }

    let disposed = false;
    let instance: SpiritDesktopWebViewPageApi | null = null;
    const unsubscribers: Array<() => void> = [];

    const applyState = (state: SpiritDesktopWebViewState) => {
      if (disposed) {
        return;
      }
      onState(state);
    };

    void webViews
      .create(region, {
        url: initialUrl,
        partition: instanceId,
        navigationPolicy: "same-origin",
      })
      .then(async (created) => {
        if (disposed) {
          await created.destroy().catch((error: unknown) => {
            warnBrowserError("destroy disposed WebView", error);
          });
          return;
        }
        instance = created;
        webViewRef.current = created;
        setWebViewReady(true);
        unsubscribers.push(created.onEvent(applyState));
        unsubscribers.push(
          created.onNewWindow((targetUrl) => {
            void page.request("openUrlInNewTab", { url: targetUrl }).catch((error: unknown) => {
              onError("openUrlInNewTab", error);
            });
          }),
        );
        const latestUrl = latestBrowserUrlRef.current;
        if (latestUrl && latestUrl !== initialUrl) {
          try {
            const navigated = await created.navigate(latestUrl);
            applyState(navigated);
          } catch (error: unknown) {
            if (disposed) {
              warnBrowserError("navigate", error);
              return;
            }
            onError("navigate", error);
          }
        } else {
          try {
            const current = await created.getState();
            applyState(current);
          } catch (error: unknown) {
            if (disposed) {
              warnBrowserError("getState", error);
              return;
            }
            onError("getState", error);
          }
        }
      })
      .catch((error: unknown) => {
        if (disposed) {
          warnBrowserError("create native WebView", error);
          return;
        }
        onError("create native WebView", error);
      });

    return () => {
      disposed = true;
      setWebViewReady(false);
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
      if (webViewRef.current === instance) {
        webViewRef.current = null;
      }
      if (instance) {
        void instance.destroy().catch((error: unknown) => {
          warnBrowserError("destroy WebView", error);
        });
      }
    };
  }, [
    hasPage,
    instanceId,
    latestBrowserUrlRef,
    onError,
    onState,
    page,
    pageRegionRef,
    webViewRef,
    webViews,
  ]);

  // Navigate existing native WebView when browserUrl updates in place.
  const navigatedUrlRef = useRef<string | undefined>(browserUrl);
  useEffect(() => {
    const prev = navigatedUrlRef.current;
    navigatedUrlRef.current = browserUrl;
    if (!browserUrl || browserUrl === prev) {
      return;
    }
    const wv = webViewRef.current;
    if (!wv) {
      return;
    }
    void wv.navigate(browserUrl).catch((error: unknown) => {
      onError("navigate", error);
    });
  }, [browserUrl, onError, webViewRef]);

  return { webViewReady };
}
