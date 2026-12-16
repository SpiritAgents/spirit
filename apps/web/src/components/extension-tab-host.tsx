import {
  parseExtensionComposerAttachment,
  type ExtensionComposerAttachment,
} from "@/lib/extension-composer-attachment";
import { openExtensionDetails } from "@/lib/extension-navigation";
import { extensionTabDisplayName } from "@/lib/extension-tab-contributions";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getLocaleDirection, registerLocaleFrameSync } from "@/lib/i18n";

import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Button } from "@spiritagent/ui/button";
import {
  useExtensionUiGrant,
  type ExtensionUiGrantRequester,
} from "@/contexts/extension-ui-grant-context";
import {
  extensionTabPageUrl,
  resolveExtensionTabPageUrl,
  SPIRIT_EXTENSION_TAB_CONTEXT,
  SPIRIT_EXTENSION_TAB_REQUEST,
  SPIRIT_EXTENSION_TAB_RESULT,
  SPIRIT_EXTENSION_TAB_EVENT,
  SPIRIT_EXTENSION_TAB_CHROME,
  SPIRIT_EXTENSION_TAB_CLOSED,
  SPIRIT_EXTENSION_TAB_READY,
  SPIRIT_EXTENSION_TAB_READY_REQUEST,
} from "@/lib/extension-tab-frame";
import { collectHostDocumentChrome, collectHostThemeCssText } from "@/lib/extension-view-tokens";
import { EXTENSION_PAGE_ERROR } from "@/lib/extension-page-frame";
import { cn } from "@spiritagent/ui/cn";
import { useExtensionWebViewBridge } from "@/hooks/useExtensionWebViewBridge";
import type {
  DesktopExtensionDesktopTab,
  DesktopExtensionTabChromePatch,
  DesktopExtensionTabEvent,
  DesktopExtensionWebViewEvent,
  DesktopExtensionWebViewRequest,
} from "@spiritagent/api/types";
import type { WorkspaceExtensionToolTab } from "@/lib/workspace-tool-tabs";

export function ExtensionTabHost({
  tab,
  contribution,
  active,
  useTranslucency = false,
  workspaceRoot,
  gitSnapshot,
  authorizationConfigured,
  sessionKey,
  onRequest,
  allowComposerAttachments = false,
  onAttachment,
  onChrome,
  subscribeEvents,
  onWebView,
  subscribeWebViewEvents,
  onRequestUiGrant,
}: {
  tab: WorkspaceExtensionToolTab;
  contribution: DesktopExtensionDesktopTab;
  active: boolean;
  useTranslucency?: boolean;
  allowComposerAttachments?: boolean;
  onAttachment?: (attachment: ExtensionComposerAttachment) => void;
  workspaceRoot?: string;
  gitSnapshot?: { isRepository: boolean; branch?: string; selectedBranch?: string };
  authorizationConfigured?: boolean;
  sessionKey?: string;
  onRequest?: (request: {
    extensionId: string;
    contributionId: string;
    instanceId: string;
    method: string;
    params?: unknown;
  }) => Promise<unknown>;
  onChrome?: (request: {
    extensionId: string;
    instanceId: string;
    patch: DesktopExtensionTabChromePatch;
  }) => Promise<void>;
  subscribeEvents?: (callback: (event: DesktopExtensionTabEvent) => void) => () => void;
  onWebView?: (request: DesktopExtensionWebViewRequest) => Promise<unknown>;
  subscribeWebViewEvents?: (callback: (event: DesktopExtensionWebViewEvent) => void) => () => void;
  onRequestUiGrant?: ExtensionUiGrantRequester;
}) {
  const { t, i18n } = useTranslation();
  const contextUiGrant = useExtensionUiGrant();
  const requestUiGrant = onRequestUiGrant ?? contextUiGrant;
  const [attempt, setAttempt] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeElement, setIframeElement] = useState<HTMLIFrameElement | null>(null);
  const tabInstanceKey = `${tab.instanceId}\u0000${attempt}`;
  const [grantedUrlState, setGrantedUrlState] = useState<{ key: string; url: string } | null>(null);
  const [statusResult, setStatusResult] = useState<{
    key: string;
    status: "loading" | "ready" | "error";
  }>({ key: tabInstanceKey, status: "loading" });
  const status = statusResult.key === tabInstanceKey ? statusResult.status : "loading";
  const setStatus = useCallback(
    (next: "loading" | "ready" | "error") => {
      setStatusResult({ key: tabInstanceKey, status: next });
    },
    [tabInstanceKey],
  );
  const previousAttemptRef = useRef(attempt);

  useEffect(() => {
    if (status !== "loading") {
      return;
    }
    const timeout = window.setTimeout(() => setStatus("error"), 10_000);
    return () => window.clearTimeout(timeout);
  }, [setStatus, status]);

  const tabScopeKind = tab.scope.kind;
  const tabScopeWorkspaceRoot =
    tab.scope.kind === "workspace" ? tab.scope.workspaceRoot : undefined;
  const tabScopeSessionKey = tab.scope.kind === "session" ? tab.scope.sessionKey : undefined;
  const tabScope = useMemo(() => {
    if (tabScopeKind === "workspace") {
      return { kind: "workspace" as const, workspaceRoot: tabScopeWorkspaceRoot ?? "" };
    }
    if (tabScopeKind === "session") {
      return { kind: "session" as const, sessionKey: tabScopeSessionKey ?? "" };
    }
    return { kind: "window-shared" as const };
  }, [tabScopeKind, tabScopeWorkspaceRoot, tabScopeSessionKey]);

  const buildContextPayload = useCallback(
    (localeOverride?: string) => {
      const chrome = collectHostDocumentChrome();
      const locale = localeOverride ?? i18n.resolvedLanguage ?? i18n.language;
      return {
        type: SPIRIT_EXTENSION_TAB_CONTEXT,
        extensionId: tab.extensionId,
        contributionId: tab.contributionId,
        instanceId: tab.instanceId,
        channelId: tab.channelId,
        initialParams: tab.initialParams ?? null,
        navigationRevision: tab.navigationRevision ?? 0,
        scope: tabScope,
        workspaceRoot: workspaceRoot ?? "",
        workspace: {
          isRepository: gitSnapshot?.isRepository === true,
          branch: gitSnapshot?.selectedBranch?.trim() || gitSnapshot?.branch?.trim() || "",
        },
        authorizationConfigured,
        sessionKey: sessionKey ?? "",
        visible: active,
        locale,
        dir: getLocaleDirection(locale),
        theme: { ...chrome, cssText: collectHostThemeCssText(), useTranslucency },
      };
    },
    [
      active,
      useTranslucency,
      sessionKey,
      tab.extensionId,
      tab.contributionId,
      tab.instanceId,
      tab.channelId,
      tab.initialParams,
      tab.navigationRevision,
      tabScope,
      workspaceRoot,
      gitSnapshot?.isRepository,
      gitSnapshot?.branch,
      gitSnapshot?.selectedBranch,
      authorizationConfigured,
      i18n.resolvedLanguage,
      i18n.language,
    ],
  );

  const frameSyncedSignatureRef = useRef<string | null>(null);
  const sendContext = useCallback(
    (localeOverride?: string) => {
      const payload = buildContextPayload(localeOverride);
      iframeRef.current?.contentWindow?.postMessage(payload, "*");
      return JSON.stringify(payload);
    },
    [buildContextPayload],
  );

  const onLocaleSync = useEffectEvent((nextLocale: string) => {
    frameSyncedSignatureRef.current = sendContext(nextLocale);
  });

  useEffect(() => {
    return registerLocaleFrameSync((nextLocale) => onLocaleSync(nextLocale));
  }, []);

  const handleWebViewMessage = useExtensionWebViewBridge({
    tab,
    active,
    attempt,
    iframeRef,
    iframeElement,
    onWebView,
    subscribeEvents: subscribeWebViewEvents,
  });

  const onWindowMessage = useEffectEvent((event: MessageEvent) => {
    const iframe = iframeRef.current;
    if (!iframe || event.source !== iframe.contentWindow) {
      return;
    }
    if (
      event.data?.extensionId !== tab.extensionId ||
      event.data?.contributionId !== tab.contributionId ||
      event.data?.instanceId !== tab.instanceId ||
      event.data?.channelId !== tab.channelId
    ) {
      return;
    }
    if (handleWebViewMessage(event.data)) {
      return;
    }
    if (event.data.type === SPIRIT_EXTENSION_TAB_READY_REQUEST) {
      sendContext();
      return;
    }
    if (event.data.type === EXTENSION_PAGE_ERROR) {
      setStatus("error");
      return;
    }
    if (event.data.type === SPIRIT_EXTENSION_TAB_READY) {
      setStatus("ready");
      return;
    }
    if (event.data.type === SPIRIT_EXTENSION_TAB_REQUEST) {
      const requestId = String(event.data.requestId ?? "");
      if (!requestId) return;
      if (event.data.method === "host.composer.attach") {
        try {
          if (!active || !allowComposerAttachments || !onAttachment)
            throw new Error("This page cannot add Composer attachments.");
          onAttachment(parseExtensionComposerAttachment(event.data.params, tab.id));
          iframe.contentWindow?.postMessage(
            { type: SPIRIT_EXTENSION_TAB_RESULT, ...tab, requestId, ok: true },
            "*",
          );
        } catch (error) {
          iframe.contentWindow?.postMessage(
            {
              type: SPIRIT_EXTENSION_TAB_RESULT,
              ...tab,
              requestId,
              ok: false,
              error: String(error),
            },
            "*",
          );
        }
        return;
      }
      if (event.data.method === "host.openExtensionDetails") {
        openExtensionDetails(tab.extensionId);
        iframe.contentWindow?.postMessage(
          { type: SPIRIT_EXTENSION_TAB_RESULT, ...tab, requestId, ok: true },
          "*",
        );
        return;
      }
      // Workbench resolves remaining Host methods before extension backend dispatch.
      if (!onRequest) return;
      void onRequest({
        extensionId: tab.extensionId,
        contributionId: tab.contributionId,
        instanceId: tab.instanceId,
        method: String(event.data.method ?? ""),
        params: event.data.params,
      }).then(
        (result) => {
          iframe.contentWindow?.postMessage(
            { type: SPIRIT_EXTENSION_TAB_RESULT, ...tab, requestId, ok: true, result },
            "*",
          );
        },
        (error: unknown) => {
          iframe.contentWindow?.postMessage(
            {
              type: SPIRIT_EXTENSION_TAB_RESULT,
              ...tab,
              requestId,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            },
            "*",
          );
        },
      );
      return;
    }
    if (event.data.type === SPIRIT_EXTENSION_TAB_CHROME) {
      void onChrome?.({
        extensionId: tab.extensionId,
        instanceId: tab.instanceId,
        patch: event.data.patch as DesktopExtensionTabChromePatch,
      }).catch((error: unknown) => {
        console.error("[extensions] failed to update tab chrome", error);
      });
    }
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => onWindowMessage(event);
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    // A cached page can request context before the host listener attaches.
    const previousAttempt = previousAttemptRef.current;
    previousAttemptRef.current = attempt;
    const syncedSignature = frameSyncedSignatureRef.current;
    frameSyncedSignatureRef.current = null;
    const payload = buildContextPayload();
    if (previousAttempt === attempt && syncedSignature === JSON.stringify(payload)) {
      return;
    }
    iframeRef.current?.contentWindow?.postMessage(payload, "*");
  }, [attempt, buildContextPayload]);

  const onThemeMutation = useEffectEvent(() => {
    sendContext();
  });

  useEffect(() => {
    const observer = new MutationObserver(() => onThemeMutation());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => observer.disconnect();
  }, []);

  const onTabEvent = useEffectEvent((event: DesktopExtensionTabEvent) => {
    const iframe = iframeRef.current;
    if (
      !iframe ||
      event.extensionId !== tab.extensionId ||
      event.contributionId !== tab.contributionId ||
      event.instanceId !== tab.instanceId ||
      event.channelId !== tab.channelId
    ) {
      return;
    }
    iframe.contentWindow?.postMessage({ type: SPIRIT_EXTENSION_TAB_EVENT, ...event }, "*");
  });

  useEffect(() => {
    if (!subscribeEvents) {
      return;
    }
    return subscribeEvents((event) => onTabEvent(event));
  }, [subscribeEvents]);

  const tabGrantKey = `${tab.extensionId}\u0000${tab.contributionId}\u0000${tab.instanceId}\u0000${tab.channelId}\u0000${attempt}`;
  useEffect(() => {
    if (!requestUiGrant) {
      return;
    }
    let cancelled = false;
    void resolveExtensionTabPageUrl(
      {
        extensionId: tab.extensionId,
        contributionId: tab.contributionId,
        instanceId: tab.instanceId,
        channelId: tab.channelId,
      },
      requestUiGrant,
    ).then(
      (url) => {
        if (!cancelled) {
          setGrantedUrlState({ key: tabGrantKey, url });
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
  }, [
    tab.extensionId,
    tab.contributionId,
    tab.instanceId,
    tab.channelId,
    tabGrantKey,
    requestUiGrant,
    setStatus,
  ]);

  const frameSrc = requestUiGrant
    ? grantedUrlState?.key === tabGrantKey
      ? grantedUrlState.url
      : undefined
    : extensionTabPageUrl(tab);

  // Value-based deps on the React 19 callback ref: the daemon echoes tab snapshots back with
  // fresh object identities on every sync, so depending on `tab` would post a spurious close.
  // Ref cleanup runs synchronously before React detaches the iframe from the DOM, keeping
  // `node.contentWindow` live for the close message across retries, unmounts, and StrictMode.
  const handleIframeRef = useCallback(
    (node: HTMLIFrameElement | null) => {
      iframeRef.current = node;
      setIframeElement(node);
      if (!node) {
        return;
      }
      const identity = {
        extensionId: tab.extensionId,
        contributionId: tab.contributionId,
        instanceId: tab.instanceId,
        channelId: tab.channelId,
      };
      return () => {
        if (iframeRef.current === node) {
          iframeRef.current = null;
        }
        setIframeElement((current) => (current === node ? null : current));
        node.contentWindow?.postMessage({ type: SPIRIT_EXTENSION_TAB_CLOSED, ...identity }, "*");
      };
    },
    [tab.extensionId, tab.contributionId, tab.instanceId, tab.channelId],
  );

  return (
    <div
      className="relative min-h-0 min-w-0 flex-1"
      data-extension-tab-instance={tab.instanceId}
      data-extension-tab-state={status}
    >
      {status === "loading" ? (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background p-6 text-sm text-muted-foreground"
        >
          <LoaderCircle
            className="size-4 animate-spin motion-reduce:animate-none"
            strokeWidth={1.75}
            aria-hidden
          />
          <span>{t("common.loading")}</span>
        </div>
      ) : null}
      {status === "error" ? (
        <div
          role="alert"
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center text-sm"
        >
          <p className="text-muted-foreground">
            {t("workspace.extensionTabLoadError", {
              name: extensionTabDisplayName(contribution),
            })}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {frameSrc ? (
        <iframe
          ref={handleIframeRef}
          key={attempt}
          title={tab.tabTitle ?? extensionTabDisplayName(contribution)}
          sandbox="allow-scripts"
          src={frameSrc}
          className={cn("size-full border-0 bg-transparent", status === "error" && "invisible")}
          data-extension-tab-active={active}
          onError={() => setStatus("error")}
        />
      ) : null}
    </div>
  );
}
