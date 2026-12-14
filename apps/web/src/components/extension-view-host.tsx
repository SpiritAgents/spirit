import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { openExtensionDetails } from "@/lib/extension-navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
} from "@/lib/extension-view-runtime";
import { collectHostDocumentChrome, collectHostThemeCssText } from "@/lib/extension-view-tokens";
import { RADIX_OVERLAY_CLOSE_MS } from "@spiritagent/ui/overlay-motion";
import type { DesktopExtensionListItem, DesktopPendingExtensionUi } from "@spiritagent/api/types";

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
  const [openRequest, setOpenRequest] = useState(getOpenExtensionView);
  const [dialogOpen, setDialogOpen] = useState(Boolean(openRequest));
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [frameHeight, setFrameHeight] = useState<number>();
  const [grantedUrlState, setGrantedUrlState] = useState<{ key: string; url: string } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const previousSessionKey = useRef(sessionKey ?? null);
  const hostOpenedRequestId = useRef<string | null>(null);
  const exitHoldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = subscribeOpenExtensionView(() => {
      const next = getOpenExtensionView();
      clearTimeout(exitHoldTimer.current);
      setDialogOpen(Boolean(next));
      if (next) setOpenRequest(next);
      else exitHoldTimer.current = setTimeout(() => setOpenRequest(null), RADIX_OVERLAY_CLOSE_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(exitHoldTimer.current);
    };
  }, []);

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
    hostOpenedRequestId.current = hostRequest.requestId;
    const view = extensionsList
      ?.find((item) => item.id === hostRequest.extensionId)
      ?.desktopViews?.find((entry) => entry.id === hostRequest.viewId);
    void openExtensionView({
      ...view,
      ...hostRequest,
      title: hostRequest.title ?? view?.title,
      width: hostRequest.width ?? view?.width,
      height: hostRequest.height ?? view?.height,
      chrome: hostRequest.chrome ?? view?.chrome,
    }).then(
      (result) => onHostResult?.(hostRequest.requestId, result),
      () => onHostResult?.(hostRequest.requestId, { dismissed: true }),
    );
  }, [hostRequest, extensionsList, onHostResult]);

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
  useEffect(() => () => closeAllOpenExtensionViews(), []);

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

  const sendContextRef = useRef(sendContext);
  useLayoutEffect(() => {
    sendContextRef.current = sendContext;
  }, [sendContext]);

  useEffect(() => {
    if (!identity) return;
    return registerLocaleFrameSync((nextLocale) => {
      frameSyncedSignatureRef.current = sendContextRef.current(nextLocale);
    });
  }, [identity]);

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
    const observer = new MutationObserver(() => {
      sendContext();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => observer.disconnect();
  }, [buildContextPayload, sendContext]);

  useEffect(() => {
    if (!identity) return;
    const onMessage = (event: MessageEvent) => {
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
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [identity, onRequest, sendContext]);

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

  useEffect(() => {
    if (!identity || !frameSrc) {
      return;
    }
    const frame = iframeRef.current?.contentWindow;
    return () => {
      frame?.postMessage({ type: EXTENSION_PAGE_CLOSED, ...identity }, "*");
    };
  }, [frameSrc, identity]);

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
                ref={iframeRef}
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
