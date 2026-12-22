import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { SpiritDesktopSidebarPageContext } from "@spiritagent/extension-sdk";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Button } from "@spiritagent/ui/button";

import { useExtensionUiGrant } from "@/contexts/extension-ui-grant-context";
import type { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useExtensionPageContext } from "@/hooks/useExtensionPageContext";
import { hasActiveFrameGesture, useExtensionPageModal } from "@/hooks/useExtensionPageModal";
import { isNativeMenuShortcutOwnerPlatform } from "@/lib/desktop-keyboard-shortcut-eligibility";
import { desktopShellPlatform, isMacDesktopPlatform } from "@/lib/desktop-shell";
import { openExtensionDetails, type ExtensionPageDescriptor } from "@/lib/extension-navigation";
import {
  EXTENSION_PAGE_CLOSED,
  EXTENSION_PAGE_ERROR,
  EXTENSION_PAGE_EVENT,
  EXTENSION_PAGE_MODAL,
  EXTENSION_PAGE_READY,
  EXTENSION_PAGE_READY_REQUEST,
  EXTENSION_PAGE_REQUEST,
  EXTENSION_PAGE_RESULT,
  extensionPageUrl,
  matchesExtensionPageIdentity,
  resolveExtensionPageUrl,
} from "@/lib/extension-page-frame";

export type ExtensionPageHostProps = {
  page: ExtensionPageDescriptor;
  runtime: Pick<
    DesktopRuntime,
    | "hostKind"
    | "invokeExtensionPageRequest"
    | "subscribeExtensionPageEvents"
    | "pickWorkspaceDirectory"
    | "rememberWorkspaceRoot"
    | "pickerModels"
    | "providerInstancesLoaded"
    | "pickerProviders"
    | "pickerProviderCatalog"
  >;
  snapshot: DesktopSnapshot;
  navigation: Pick<
    ReturnType<typeof useAppSurfaceNavigation>,
    | "pageRoute"
    | "handleNavigateExtensionPage"
    | "handleForgetExtensionPageRoute"
    | "beginSessionNavigation"
    | "handleNewThreadWithDraft"
  >;
  onShortcut: (action: unknown) => void;
  useTranslucency: boolean;
  onRetry: () => void;
};

function newId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : crypto.getRandomValues(new Uint32Array(4)).join("-");
}

function requiredString(params: unknown, key: string): string {
  if (params && typeof params === "object") {
    const value = (params as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  throw new TypeError(`Expected a string for ${key}.`);
}

export function ExtensionPageHost({
  page,
  runtime,
  snapshot,
  navigation,
  onShortcut,
  useTranslucency,
  onRetry,
}: ExtensionPageHostProps) {
  const { t } = useTranslation();
  const requestGrant = useExtensionUiGrant();
  const [identity] = useState(() => ({
    extensionId: page.extensionId,
    contributionId: page.contributionId,
    instanceId: newId(),
    channelId: newId(),
  }));
  const [grantedUrl, setGrantedUrl] = useState<string>();
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const shortcutPort = useRef<MessagePort | null>(null);
  const loadedFrame = useRef<HTMLIFrameElement | null>(null);
  const { pageRoute: route } = navigation;
  const {
    containerRef,
    toggle: toggleModal,
    close: closeModal,
    sendViewport,
    chromeHeight,
  } = useExtensionPageModal(iframeRef, identity, route);
  const {
    hostKind,
    subscribeExtensionPageEvents,
    pickerModels,
    pickerProviders,
    pickerProviderCatalog,
    providerInstancesLoaded,
  } = runtime;
  const { workspaceRoot, workspaceBinding, userHomeDirectory, availableWorkspaces } = snapshot;
  const activeModel = snapshot.config.activeModel;
  const approvalLevel = snapshot.conversation.approvalLevel;
  const workspaces = page.capabilities.includes("workspaces");
  const models = page.capabilities.includes("models");
  const sessions = page.capabilities.includes("sessions");
  // Only forward the neutral picker projections. Provider configuration and
  // conversation contents must never cross the page boundary.
  const context = useMemo(
    () =>
      ({
        route,
        visible: true,
        ...(workspaces
          ? {
              workspaces: {
                workspaceRoot,
                workspaceBinding,
                userHomeDirectory,
                availableWorkspaces,
                canAdd: hostKind === "electron",
              },
            }
          : {}),
        ...(models
          ? {
              models: {
                activeModel,
                pickerModels,
                pickerModelsLoaded: providerInstancesLoaded,
                pickerProviders,
                pickerProviderCatalog,
              },
            }
          : {}),
        ...(sessions ? { session: { approvalLevel } } : {}),
      }) satisfies Pick<
        SpiritDesktopSidebarPageContext,
        "route" | "visible" | "workspaces" | "models" | "session"
      >,
    [
      route,
      workspaces,
      workspaceRoot,
      workspaceBinding,
      userHomeDirectory,
      availableWorkspaces,
      hostKind,
      models,
      activeModel,
      pickerModels,
      providerInstancesLoaded,
      pickerProviders,
      pickerProviderCatalog,
      sessions,
      approvalLevel,
    ],
  );
  const sendContext = useExtensionPageContext(iframeRef, identity, context, useTranslucency);

  const dispatch = async (method: string, params: unknown): Promise<unknown> => {
    switch (method) {
      case "host.navigate":
        return navigation.handleNavigateExtensionPage(
          requiredString(params, "route"),
          (params as { replace?: unknown }).replace === true,
        );
      case "host.forgetRoute":
        return navigation.handleForgetExtensionPageRoute(requiredString(params, "route"));
      case "host.newThread":
        if (!sessions) throw new Error("Opening a draft requires sessions.");
        if (status !== "ready" || !iframeRef.current || !hasActiveFrameGesture(iframeRef.current)) {
          throw new Error("Opening a draft requires a user gesture in a ready page.");
        }
        return navigation.handleNewThreadWithDraft(requiredString(params, "composerSeed"));
      case "host.openSession":
        if (!sessions) throw new Error("Opening a session requires sessions.");
        return navigation.beginSessionNavigation(requiredString(params, "sessionId"));
      case "host.addWorkspace": {
        if (!workspaces || hostKind !== "electron")
          throw new Error("The workspace picker is unavailable.");
        if (!iframeRef.current || !hasActiveFrameGesture(iframeRef.current)) {
          throw new Error("Opening the workspace picker requires a user gesture.");
        }
        const path = await runtime.pickWorkspaceDirectory();
        if (path && iframeRef.current) await runtime.rememberWorkspaceRoot(path);
        return;
      }
      case "host.openExtensionDetails": {
        const target = (params as { extensionId?: unknown } | undefined)?.extensionId;
        return openExtensionDetails(
          typeof target === "string" && target ? target : identity.extensionId,
        );
      }
      default:
        return runtime.invokeExtensionPageRequest({
          kind: "page",
          extensionId: identity.extensionId,
          contributionId: identity.contributionId,
          instanceId: identity.instanceId,
          method,
          params,
        });
    }
  };

  const receiveShortcut = useEffectEvent((port: MessagePort, action: unknown) => {
    const frame = iframeRef.current;
    if (
      port !== shortcutPort.current ||
      status !== "ready" ||
      chromeHeight ||
      !frame ||
      !hasActiveFrameGesture(frame)
    )
      return;
    onShortcut(action);
  });

  const receive = useEffectEvent((event: MessageEvent) => {
    const iframe = iframeRef.current;
    const frame = iframe?.contentWindow;
    if (
      !iframe ||
      !frame ||
      event.source !== frame ||
      !matchesExtensionPageIdentity(event.data, identity)
    )
      return;
    const { type, requestId, method, params, open } = event.data;
    switch (type) {
      case EXTENSION_PAGE_READY_REQUEST: {
        // The injected runtime transfers its private channel before application
        // scripts run. Ordinary page messages cannot issue keyboard commands.
        const port = event.ports[0];
        if (port && status === "loading" && !shortcutPort.current) {
          shortcutPort.current = port;
          port.onmessage = ({ data }) => receiveShortcut(port, data);
          port.postMessage({
            useMetaKey: isMacDesktopPlatform(),
            nativeMenu: isNativeMenuShortcutOwnerPlatform(desktopShellPlatform()),
          });
        }
        sendViewport();
        sendContext(undefined, true);
        break;
      }
      case EXTENSION_PAGE_READY:
        setStatus("ready");
        break;
      case EXTENSION_PAGE_ERROR:
        closeModal();
        setStatus("error");
        break;
      case EXTENSION_PAGE_MODAL:
        if (status === "ready") toggleModal(open === true);
        break;
      case EXTENSION_PAGE_REQUEST: {
        if (!requestId || typeof requestId !== "string" || !method || typeof method !== "string")
          return;
        const respond = (result: Record<string, unknown>) => {
          if (iframeRef.current === iframe) {
            frame.postMessage(
              { type: EXTENSION_PAGE_RESULT, ...identity, requestId, ...result },
              "*",
            );
          }
        };
        void dispatch(method, params).then(
          (result) => respond({ ok: true, result }),
          (error: unknown) =>
            respond({ ok: false, error: error instanceof Error ? error.message : String(error) }),
        );
      }
    }
  });

  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => receive(event);
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(
    () =>
      subscribeExtensionPageEvents((event) => {
        if (event.kind !== "page" || event.extensionId !== identity.extensionId) return;
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: EXTENSION_PAGE_EVENT,
            ...identity,
            event: event.event,
            params: event.params,
          },
          "*",
        );
      }),
    [subscribeExtensionPageEvents, identity],
  );

  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => setStatus("error"), 10_000);
    return () => clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    if (!requestGrant) return;
    let cancelled = false;
    void resolveExtensionPageUrl("page", identity, requestGrant).then(
      (url) => {
        if (!cancelled) setGrantedUrl(url);
      },
      () => {
        if (!cancelled) setStatus("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [identity, requestGrant]);

  const attach = useCallback(
    (node: HTMLIFrameElement | null) => {
      iframeRef.current = node;
      if (!node) return;
      return () => {
        if (iframeRef.current === node) {
          iframeRef.current = null;
          shortcutPort.current?.close();
          shortcutPort.current = null;
        }
        if (loadedFrame.current === node) loadedFrame.current = null;
        node.contentWindow?.postMessage({ type: EXTENSION_PAGE_CLOSED, ...identity }, "*");
      };
    },
    [identity],
  );
  const src = requestGrant
    ? grantedUrl
    : hostKind === "electron"
      ? extensionPageUrl("page", identity)
      : undefined;

  return (
    <div ref={containerRef} className="relative min-h-0 min-w-0 flex-1">
      {status === "loading" ? (
        <div role="status" className="absolute inset-0 flex items-center justify-center">
          <LoaderCircle
            className="size-4 animate-spin motion-reduce:animate-none"
            strokeWidth={1.75}
            aria-hidden
          />
          <span className="sr-only">{t("common.loading")}</span>
        </div>
      ) : null}
      {status === "error" ? (
        <div
          role="alert"
          className="flex h-full flex-col items-center justify-center gap-3 text-sm"
        >
          <p>{t("workspace.extensionTabLoadError", { name: page.name })}</p>
          <Button type="button" variant="outline" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : src ? (
        <iframe
          key={src}
          ref={attach}
          title={page.name}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts"
          src={src}
          className={
            chromeHeight
              ? "fixed inset-0 z-50 h-dvh w-screen border-0 bg-transparent"
              : "absolute inset-0 size-full border-0 bg-transparent"
          }
          data-extension-page-state={status}
          style={{
            visibility: status === "ready" ? "visible" : "hidden",
            clipPath: chromeHeight ? `inset(${chromeHeight} 0 0)` : undefined,
          }}
          onBlur={closeModal}
          onLoad={(event) => {
            // A WindowProxy survives document navigations. Never carry a live
            // page channel or an expanded viewport into a replacement document.
            if (loadedFrame.current === event.currentTarget) {
              closeModal();
              setStatus("error");
            }
            loadedFrame.current = event.currentTarget;
          }}
          onError={() => {
            closeModal();
            setStatus("error");
          }}
        />
      ) : null}
      {chromeHeight ? (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-50 bg-dialog-overlay"
          style={{ height: chromeHeight }}
        />
      ) : null}
    </div>
  );
}
