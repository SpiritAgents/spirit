import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopTabPageContext,
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
} from "@spiritagent/extension-toolkit/desktop-ui";
import { normalizeBrowserUrl } from "../../browser-url.js";
import { warnBrowserError } from "../lib/browser-errors.js";

export function readInitialUrl(params: unknown): string | undefined {
  if (!params || typeof params !== "object") {
    return undefined;
  }
  const url = (params as { url?: unknown }).url;
  if (typeof url !== "string") {
    return undefined;
  }
  return normalizeBrowserUrl(url) ?? undefined;
}

export interface UseBrowserNavigationOptions {
  context: Pick<SpiritDesktopTabPageContext, "initialParams" | "navigationRevision">;
  page: Pick<SpiritDesktopTabPageApi, "setChrome">;
  webViewRef: RefObject<SpiritDesktopWebViewPageApi | null>;
}

export function useBrowserNavigation({ context, page, webViewRef }: UseBrowserNavigationOptions) {
  const [appliedRevision, setAppliedRevision] = useState<number>(context.navigationRevision ?? 0);
  const [navigationToken, setNavigationToken] = useState(0);
  const [browserUrl, setBrowserUrl] = useState<string | undefined>(() =>
    readInitialUrl(context.initialParams),
  );
  const [addressDraft, setAddressDraft] = useState<string>(
    () => readInitialUrl(context.initialParams) ?? "",
  );
  const [currentPageUrl, setCurrentPageUrl] = useState<string | undefined>(() =>
    readInitialUrl(context.initialParams),
  );
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [lastVisitedUrl, setLastVisitedUrl] = useState<string | undefined>(() =>
    readInitialUrl(context.initialParams),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [webViewError, setWebViewError] = useState<string | null>(null);
  const [dismissedWebViewError, setDismissedWebViewError] = useState<string | null>(null);

  const nextRevision = context.navigationRevision ?? 0;
  if (nextRevision !== appliedRevision) {
    setAppliedRevision(nextRevision);
    const nextUrl = readInitialUrl(context.initialParams);
    if (nextUrl) {
      setNavigationToken((token) => token + 1);
      setActionError(null);
      setWebViewError(null);
      setDismissedWebViewError(null);
      setBrowserUrl(nextUrl);
      setAddressDraft(nextUrl);
      setCurrentPageUrl(nextUrl);
      setLastVisitedUrl(nextUrl);
    }
  }

  const latestBrowserUrlRef = useRef(browserUrl);
  useLayoutEffect(() => {
    latestBrowserUrlRef.current = browserUrl;
  });

  const showNewTab = !browserUrl;
  const navigationError =
    actionError ?? (webViewError && webViewError !== dismissedWebViewError ? webViewError : null);

  const clearErrors = useCallback(() => {
    setActionError(null);
    setWebViewError(null);
    setDismissedWebViewError(null);
  }, []);

  const reportNavigationError = useCallback((operation: string, error: unknown) => {
    const message = warnBrowserError(operation, error);
    setActionError(message);
  }, []);

  const dismissNavigationError = useCallback(() => {
    setActionError(null);
    setDismissedWebViewError(webViewError);
  }, [webViewError]);

  const navigateTo = useCallback(
    (url: string | undefined) => {
      setNavigationToken((token) => token + 1);
      clearErrors();
      setBrowserUrl(url);
      if (!url) {
        setAddressDraft("");
        setCurrentPageUrl(undefined);
        setCanGoBack(false);
        setCanGoForward(false);
        page.setChrome({ title: "", params: null });
        return;
      }
      setAddressDraft(url);
      setCurrentPageUrl(url);
      setLastVisitedUrl(url);
      page.setChrome({ params: { url } });
    },
    [clearErrors, page],
  );

  const applyWebViewState = useCallback(
    (state: SpiritDesktopWebViewState) => {
      const nextUrl = state.url && state.url !== "about:blank" ? state.url : undefined;
      if (nextUrl) {
        setAddressDraft(nextUrl);
        setCurrentPageUrl(nextUrl);
        setLastVisitedUrl(nextUrl);
      }
      setCanGoBack(Boolean(state.canGoBack));
      setCanGoForward(Boolean(state.canGoForward));
      const nextWebViewError = state.error || null;
      setWebViewError(nextWebViewError);
      if (!nextWebViewError) {
        setDismissedWebViewError(null);
      }
      page.setChrome({
        title: state.title || "",
        ...(nextUrl ? { params: { url: nextUrl } } : {}),
      });
    },
    [page],
  );

  const submitAddress = useCallback(() => {
    const normalized = normalizeBrowserUrl(addressDraft);
    if (!normalized) {
      return;
    }
    navigateTo(normalized);
  }, [addressDraft, navigateTo]);

  const handleGoBack = useCallback(() => {
    const wv = webViewRef.current;
    if (canGoBack && wv) {
      clearErrors();
      void wv.goBack().catch((error: unknown) => {
        reportNavigationError("goBack", error);
      });
      return;
    }
    navigateTo(undefined);
  }, [canGoBack, clearErrors, navigateTo, reportNavigationError, webViewRef]);

  const handleGoForward = useCallback(() => {
    if (showNewTab && lastVisitedUrl) {
      navigateTo(lastVisitedUrl);
      return;
    }
    const wv = webViewRef.current;
    if (!wv) {
      return;
    }
    clearErrors();
    void wv.goForward().catch((error: unknown) => {
      reportNavigationError("goForward", error);
    });
  }, [clearErrors, lastVisitedUrl, navigateTo, reportNavigationError, showNewTab, webViewRef]);

  const handleReload = useCallback(() => {
    if (showNewTab) {
      return;
    }
    const wv = webViewRef.current;
    if (!wv) {
      return;
    }
    clearErrors();
    void wv.reload().catch((error: unknown) => {
      reportNavigationError("reload", error);
    });
  }, [clearErrors, reportNavigationError, showNewTab, webViewRef]);

  return {
    browserUrl,
    addressDraft,
    setAddressDraft,
    currentPageUrl,
    canGoBack,
    canGoForward,
    lastVisitedUrl,
    showNewTab,
    navigationToken,
    navigationError,
    latestBrowserUrlRef,
    navigateTo,
    applyWebViewState,
    submitAddress,
    handleGoBack,
    handleGoForward,
    handleReload,
    reportNavigationError,
    dismissNavigationError,
  };
}
