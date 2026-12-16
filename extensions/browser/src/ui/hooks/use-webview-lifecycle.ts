import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
  SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-sdk";
import { warnBrowserError } from "../lib/browser-errors.js";

export interface UseWebViewLifecycleOptions {
  instanceId: string;
  hasPage: boolean;
  browserUrl: string | undefined;
  navigationToken?: number;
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
  navigationToken,
  pageRegionRef,
  webViewRef,
  page,
  webViews,
  onState,
  onError,
}: UseWebViewLifecycleOptions) {
  const [webViewReady, setWebViewReady] = useState(false);

  const readLatestBrowserUrl = useEffectEvent(() => browserUrl);
  const emitState = useEffectEvent((state: SpiritDesktopWebViewState) => {
    onState(state);
  });
  const emitError = useEffectEvent((operation: string, error: unknown) => {
    onError(operation, error);
  });

  // Create and manage the native WebView whenever leaving the New Tab page.
  useEffect(() => {
    if (!hasPage) {
      return;
    }
    const region = pageRegionRef.current;
    const initialUrl = readLatestBrowserUrl();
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
      emitState(state);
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
              if (disposed) {
                warnBrowserError("openUrlInNewTab", error);
                return;
              }
              emitError("openUrlInNewTab", error);
            });
          }),
        );
        const latestUrl = readLatestBrowserUrl();
        if (latestUrl && latestUrl !== initialUrl) {
          try {
            const navigated = await created.navigate(latestUrl);
            applyState(navigated);
          } catch (error: unknown) {
            if (disposed) {
              warnBrowserError("navigate", error);
              return;
            }
            emitError("navigate", error);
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
            emitError("getState", error);
          }
        }
      })
      .catch((error: unknown) => {
        if (disposed) {
          warnBrowserError("create native WebView", error);
          return;
        }
        emitError("create native WebView", error);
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
  }, [hasPage, instanceId, page, pageRegionRef, webViewRef, webViews]);

  // Navigate existing native WebView when browserUrl or navigationToken updates in place.
  const navigatedRef = useRef<{ url: string | undefined; token: number | undefined }>({
    url: browserUrl,
    token: navigationToken,
  });
  useEffect(() => {
    const prev = navigatedRef.current;
    navigatedRef.current = { url: browserUrl, token: navigationToken };
    if (!browserUrl || (browserUrl === prev.url && navigationToken === prev.token)) {
      return;
    }
    const wv = webViewRef.current;
    if (!wv) {
      return;
    }
    let cancelled = false;
    void wv.navigate(browserUrl).catch((error: unknown) => {
      if (cancelled) {
        warnBrowserError("navigate", error);
        return;
      }
      emitError("navigate", error);
    });
    return () => {
      cancelled = true;
    };
  }, [browserUrl, navigationToken, webViewRef]);

  return { webViewReady };
}
