import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { openExtensionDetails } from "@/lib/extension-navigation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { getLocaleDirection, registerLocaleFrameSync } from "@/lib/i18n";

import { Button } from "@spiritagent/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@spiritagent/ui/dialog";
import {
  useExtensionUiGrant,
  type ExtensionUiGrantRequester,
} from "@/contexts/extension-ui-grant-context";
import {
  extensionPageUrl,
  resolveExtensionPageUrl,
  matchesExtensionPageIdentity,
  EXTENSION_PAGE_READY_REQUEST,
  EXTENSION_PAGE_READY,
  EXTENSION_PAGE_ERROR,
  EXTENSION_PAGE_CONTEXT,
  EXTENSION_PAGE_REQUEST,
  EXTENSION_PAGE_RESULT,
  EXTENSION_PAGE_CLOSED,
  EXTENSION_PAGE_CLOSE,
  EXTENSION_PAGE_SIZE,
} from "@/lib/extension-page-frame";
import {
  closeAllOpenExtensionViews,
  closeOpenExtensionViewsForExtension,
  dismissOpenExtensionView,
  getOpenExtensionView,
  openExtensionView,
  resolveOpenExtensionView,
  subscribeOpenExtensionView,
  updateOpenExtensionView,
  type ExtensionViewOpenRequest,
} from "@/lib/extension-view-runtime";
import { collectHostDocumentChrome, collectHostThemeCssText } from "@/lib/extension-view-tokens";
import { RADIX_OVERLAY_CLOSE_MS } from "@spiritagent/ui/overlay-motion";
import type { DesktopExtensionListItem, DesktopPendingExtensionUi } from "@spiritagent/api/types";

let mountedExtensionViewHostCount = 0;

export function ExtensionViewHost({
  extensionsList,
  sessionKey,
  hostRequest,
  onHostResult,
  onRequest,
  onRequestUiGrant,
}: {
  extensionsList?: readonly DesktopExtensionListItem[];
  sessionKey?: string | null;
  hostRequest?: DesktopPendingExtensionUi | null;
  onHostResult?: (requestId: string, result: unknown) => void;
  onRequest?: (request: {
    extensionId: string;
    viewId: string;
    requestId: string;
    method: string;
    params?: unknown;
  }) => Promise<unknown>;
  onRequestUiGrant?: ExtensionUiGrantRequester;
}) {
  const { t, i18n } = useTranslation();
  const contextUiGrant = useExtensionUiGrant();
  const requestUiGrant = onRequestUiGrant ?? contextUiGrant;
  const liveOpenRequest = useSyncExternalStore(
    subscribeOpenExtensionView,
    getOpenExtensionView,
    () => null,
  );
  const dialogOpen = Boolean(liveOpenRequest);
  const [closingRequest, setClosingRequest] = useState<ExtensionViewOpenRequest | null>(null);
  const [previousLiveRequest, setPreviousLiveRequest] = useState<ExtensionViewOpenRequest | null>(
    liveOpenRequest,
  );
  if (previousLiveRequest !== liveOpenRequest) {
    setPreviousLiveRequest(liveOpenRequest);
    if (liveOpenRequest) {
      if (closingRequest !== null) {
        setClosingRequest(null);
      }
    } else if (previousLiveRequest) {
      setClosingRequest(previousLiveRequest);
    }
  }
  const openRequest = liveOpenRequest ?? closingRequest;

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [frameHeight, setFrameHeight] = useState<number>();
  const [grantedUrlState, setGrantedUrlState] = useState<{ key: string; url: string } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const previousSessionKey = useRef(sessionKey ?? null);
  const hostOpenedRequestId = useRef<string | null>(null);

  useEffect(() => {
    if (liveOpenRequest || !closingRequest) {
      return;
    }
    const timer = setTimeout(() => setClosingRequest(null), RADIX_OVERLAY_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [liveOpenRequest, closingRequest]);

  const notifyHostResult = useEffectEvent((requestId: string, result: unknown) => {
    onHostResult?.(requestId, result);
  });

  const lookupDesktopView = useEffectEvent((extensionId: string, viewId: string) => {
    return extensionsList
      ?.find((item) => item.id === extensionId)
      ?.desktopViews?.find((entry) => entry.id === viewId);
  });

  useEffect(() => {
    if (!hostRequest) {
      const openedId = hostOpenedRequestId.current;
      hostOpenedRequestId.current = null;
      if (openedId) dismissOpenExtensionView(openedId);
      return;
    }
    const existing = getOpenExtensionView();
    if (existing?.requestId === hostRequest.requestId) {
      if (existing.params !== hostRequest.params)
        updateOpenExtensionView(existing.requestId, hostRequest.params);
      return;
    }
    if (hostOpenedRequestId.current === hostRequest.requestId) {
      return;
    }
    hostOpenedRequestId.current = hostRequest.requestId;
    const view = lookupDesktopView(hostRequest.extensionId, hostRequest.viewId);
    void openExtensionView({
      ...view,
      ...hostRequest,
      title: hostRequest.title ?? view?.title,
      width: hostRequest.width ?? view?.width,
      height: hostRequest.height ?? view?.height,
      chrome: hostRequest.chrome ?? view?.chrome,
    }).then(
      (result) => notifyHostResult(hostRequest.requestId, result),
      () => notifyHostResult(hostRequest.requestId, { dismissed: true }),
    );
  }, [hostRequest]);

  useEffect(() => {
    const open = getOpenExtensionView();
    if (
      open &&
      extensionsList &&
      !extensionsList.find((item) => item.id === open.extensionId)?.enabled
    )
      closeOpenExtensionViewsForExtension(open.extensionId);
  }, [extensionsList]);
  useEffect(() => {
    const previous = previousSessionKey.current;
    previousSessionKey.current = sessionKey ?? null;
    if (previous && previous !== sessionKey) closeAllOpenExtensionViews();
  }, [sessionKey]);
  useEffect(() => {
    mountedExtensionViewHostCount += 1;
    return () => {
      mountedExtensionViewHostCount -= 1;
      const openAtUnmount = getOpenExtensionView();
      if (!openAtUnmount) {
        return;
      }
      // Defer global view teardown by one microtask so React StrictMode's synchronous
      // simulated unmount+remount cycle restores the host count before closing the view.
      queueMicrotask(() => {
        if (mountedExtensionViewHostCount === 0 && getOpenExtensionView() === openAtUnmount) {
          dismissOpenExtensionView(openAtUnmount.requestId);
        }
      });
    };
  }, []);

  const openExtensionId = openRequest?.extensionId;
  const openViewId = openRequest?.viewId;
  const openRequestId = openRequest?.requestId;
  const openChannelId = openRequest?.channelId;
  const identity = useMemo(
    () =>
      openExtensionId && openViewId && openRequestId && openChannelId
        ? {
            extensionId: openExtensionId,
            contributionId: openViewId,
            instanceId: openRequestId,
            channelId: openChannelId,
          }
        : null,
    [openExtensionId, openViewId, openRequestId, openChannelId],
  );

  const buildContextPayload = useCallback(
    (localeOverride?: string) => {
      if (!identity) return null;
      const locale = localeOverride ?? i18n.resolvedLanguage ?? i18n.language;
      return {
        type: EXTENSION_PAGE_CONTEXT,
        ...identity,
        params: openRequest?.params ?? null,
        visible: dialogOpen,
        locale,
        dir: getLocaleDirection(locale),
        theme: { ...collectHostDocumentChrome(), cssText: collectHostThemeCssText() },
      };
    },
    [identity, openRequest?.params, dialogOpen, i18n.resolvedLanguage, i18n.language],
  );

  const frameSyncedSignatureRef = useRef<string | null>(null);
  const sendContext = useCallback(
    (localeOverride?: string) => {
      const payload = buildContextPayload(localeOverride);
      if (!payload) return null;
      iframeRef.current?.contentWindow?.postMessage(payload, "*");
      return JSON.stringify(payload);
    },
    [buildContextPayload],
  );

  const hasIdentity = Boolean(identity);
  const onLocaleSync = useEffectEvent((nextLocale: string) => {
    frameSyncedSignatureRef.current = sendContext(nextLocale);
  });

  useEffect(() => {
    if (!hasIdentity) return;
    return registerLocaleFrameSync((nextLocale) => onLocaleSync(nextLocale));
  }, [hasIdentity]);

  const [previousIdentity, setPreviousIdentity] = useState(identity);
  if (previousIdentity !== identity) {
    setPreviousIdentity(identity);
    if (identity) {
      setStatus("loading");
      setFrameHeight(undefined);
      setAttempt(0);
    }
  }
  useEffect(() => {
    if (!identity || status !== "loading") return;
    const timer = setTimeout(() => setStatus("error"), 10_000);
    return () => clearTimeout(timer);
  }, [identity, status]);

  useEffect(() => {
    const payload = buildContextPayload();
    if (!payload) return;
    const syncedSignature = frameSyncedSignatureRef.current;
    frameSyncedSignatureRef.current = null;
    if (syncedSignature !== JSON.stringify(payload)) {
      iframeRef.current?.contentWindow?.postMessage(payload, "*");
    }
  }, [buildContextPayload]);

  const onThemeMutation = useEffectEvent(() => {
    sendContext();
  });

  useEffect(() => {
    if (!hasIdentity) return;
    const observer = new MutationObserver(() => onThemeMutation());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => observer.disconnect();
  }, [hasIdentity]);

  const onWindowMessage = useEffectEvent((event: MessageEvent) => {
    if (!identity) return;
    const frame = iframeRef.current?.contentWindow;
    if (!frame || event.source !== frame || !matchesExtensionPageIdentity(event.data, identity))
      return;
    const data = event.data;
    switch (data.type) {
      case EXTENSION_PAGE_READY_REQUEST:
        sendContext();
        break;
      case EXTENSION_PAGE_READY:
        setStatus("ready");
        break;
      case EXTENSION_PAGE_ERROR:
        setStatus("error");
        break;
      case EXTENSION_PAGE_SIZE:
        if (typeof data.height === "number" && Number.isFinite(data.height) && data.height > 0)
          setFrameHeight(Math.min(Math.ceil(data.height), window.innerHeight));
        break;
      case EXTENSION_PAGE_CLOSE:
        resolveOpenExtensionView(identity.instanceId, data.result);
        break;
      case EXTENSION_PAGE_REQUEST: {
        const requestId = String(data.requestId ?? "");
        if (!requestId) break;
        if (data.method === "host.openExtensionDetails") {
          openExtensionDetails(identity.extensionId);
          frame?.postMessage(
            { type: EXTENSION_PAGE_RESULT, ...identity, requestId, ok: true },
            "*",
          );
          break;
        }
        const operation = onRequest
          ? onRequest({
              extensionId: identity.extensionId,
              viewId: identity.contributionId,
              requestId: identity.instanceId,
              method: String(data.method ?? ""),
              params: data.params,
            })
          : Promise.reject(new Error("Extension page requests are unavailable."));
        void operation.then(
          (result) =>
            frame?.postMessage(
              { type: EXTENSION_PAGE_RESULT, ...identity, requestId, ok: true, result },
              "*",
            ),
          (error: unknown) =>
            frame?.postMessage(
              {
                type: EXTENSION_PAGE_RESULT,
                ...identity,
                requestId,
                ok: false,
                error: String(error),
              },
              "*",
            ),
        );
        break;
      }
    }
  });

  useEffect(() => {
    if (!hasIdentity) return;
    const onMessage = (event: MessageEvent) => onWindowMessage(event);
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [hasIdentity]);

  const identityKey = identity
    ? `${identity.extensionId}\u0000${identity.contributionId}\u0000${identity.instanceId}\u0000${identity.channelId}\u0000${attempt}`
    : "";
  useEffect(() => {
    if (!identity || !requestUiGrant) {
      return;
    }
    let cancelled = false;
    void resolveExtensionPageUrl("view", identity, requestUiGrant).then(
      (url) => {
        if (!cancelled) {
          setGrantedUrlState({ key: identityKey, url });
        }
      },
      () => {
        if (!cancelled) {
          setStatus("error");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [identity, identityKey, requestUiGrant]);

  const frameSrc = identity
    ? requestUiGrant
      ? grantedUrlState?.key === identityKey
        ? grantedUrlState.url
        : undefined
      : extensionPageUrl("view", identity)
    : undefined;

  // React 19 callback ref cleanup runs synchronously before DOM removal so `node.contentWindow`
  // stays live across retries (which remount the keyed iframe even when `frameSrc` is unchanged),
  // identity changes, and dialog unmount.
  const handleIframeRef = useCallback(
    (node: HTMLIFrameElement | null) => {
      iframeRef.current = node;
      if (!node || !identity) {
        return;
      }
      const closedIdentity = identity;
      return () => {
        if (iframeRef.current === node) {
          iframeRef.current = null;
        }
        node.contentWindow?.postMessage({ type: EXTENSION_PAGE_CLOSED, ...closedIdentity }, "*");
      };
    },
    [identity],
  );

  const chrome = openRequest?.chrome ?? "default";
  const liveViewTitle = openRequest
    ? extensionsList
        ?.find((item) => item.id === openRequest.extensionId)
        ?.desktopViews?.find((entry) => entry.id === openRequest.viewId)?.title
    : undefined;
  const resolvedTitle =
    (hostRequest?.requestId === openRequest?.requestId ? hostRequest?.title : undefined) ??
    liveViewTitle ??
    openRequest?.title ??
    openRequest?.viewId ??
    "Extension";
  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(next) => {
        if (!next && openRequest) dismissOpenExtensionView(openRequest.requestId);
      }}
    >
      <DialogContent
        className="gap-0 overflow-hidden p-0"
        forceMount={openRequest !== null || undefined}
        style={
          openRequest?.width ? { width: openRequest.width, maxWidth: "calc(100vw - 2rem)" } : {}
        }
        showCloseButton={chrome !== "none" || status === "error"}
        aria-describedby={undefined}
      >
        <DialogHeader className={chrome === "default" ? "px-4 pt-4 pb-4" : "sr-only"}>
          <DialogTitle>{resolvedTitle}</DialogTitle>
        </DialogHeader>
        {status === "error" ? (
          <div role="alert" className="space-y-4 p-4 text-sm">
            <p>
              {t("workspace.extensionTabLoadError", {
                name: resolvedTitle,
              })}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStatus("loading");
                  setFrameHeight(undefined);
                  setAttempt((value) => value + 1);
                }}
              >
                {t("common.retry")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => openRequest && dismissOpenExtensionView(openRequest.requestId)}
              >
                {t("common.close")}
              </Button>
            </div>
          </div>
        ) : null}
        {identity ? (
          <div className={status === "error" ? "hidden" : "relative w-full"}>
            {status === "loading" ? (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background text-sm text-muted-foreground"
                style={{ minHeight: frameHeight ?? 160 }}
              >
                <LoaderCircle
                  className="size-4 animate-spin motion-reduce:animate-none"
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span>{t("common.loading")}</span>
              </div>
            ) : null}
            {frameSrc ? (
              <iframe
                key={`${identity.instanceId}:${attempt}`}
                ref={handleIframeRef}
                title={resolvedTitle}
                sandbox="allow-scripts"
                src={frameSrc}
                className="w-full border-0 bg-transparent"
                data-extension-page-state={status}
                style={{
                  height: frameHeight ?? 160,
                  maxHeight: openRequest?.height ?? "calc(100vh - 8rem)",
                  visibility: status === "ready" ? "visible" : "hidden",
                }}
                onError={() => setStatus("error")}
              />
            ) : (
              <div style={{ height: frameHeight ?? 160 }} aria-hidden />
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
