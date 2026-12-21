import {
  AppBridge,
  PostMessageTransport,
  buildAllowAttribute,
  type McpUiDisplayMode,
  type McpUiResourceCsp,
  type McpUiResourcePermissions,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ToolExecutionMcpAppUi } from "@spiritagent/agent-core";
import { X } from "@spiritagent/icons/x";
import { useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import { AlertCircle, Maximize2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { Spinner } from "@spiritagent/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useAppearance } from "@/hooks/useAppearance";
import { registerLocaleFrameSync } from "@/lib/i18n";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { DESKTOP_COMPOSER_EDGE, DESKTOP_ELEVATION_SHADOW_SM } from "@/lib/desktop-chrome";
import {
  buildMcpAppCallToolResult,
  buildMcpAppHostContext,
  extractMcpAppMessageText,
  extractMcpAppModelContext,
  parseMcpAppToolArguments,
} from "@/lib/mcp-apps/theme-tokens";
import {
  clampMcpAppInlineHeight,
  formatMcpAppServerLabel,
  formatMcpAppTabTitle,
} from "@/lib/mcp-apps/pane-state";
import { mcpDisplayName } from "@spiritagent/api/lib/lazy-tool-call-display";
import {
  movePipRect,
  pipResizeEdgeCursor,
  readCurrentPipViewport,
  resizePipRect,
  type McpAppPipRect,
  type McpAppPipResizeEdge,
  type McpAppPipViewport,
} from "@/lib/mcp-apps/pip-geometry";
import { cn } from "@spiritagent/ui/cn";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

const PIP_RESIZE_HANDLES: readonly {
  edge: McpAppPipResizeEdge;
  className: string;
}[] = [
  { edge: "n", className: "-top-1 left-2.5 right-2.5 h-2 z-10" },
  { edge: "s", className: "-bottom-1 left-2.5 right-2.5 h-2 z-10" },
  { edge: "e", className: "-right-1 top-2.5 bottom-2.5 w-2 z-10" },
  { edge: "w", className: "-left-1 top-2.5 bottom-2.5 w-2 z-10" },
  { edge: "nw", className: "-top-1 -left-1 size-3.5 z-20" },
  { edge: "ne", className: "-top-1 -right-1 size-3.5 z-20" },
  { edge: "sw", className: "-bottom-1 -left-1 size-3.5 z-20" },
  { edge: "se", className: "-bottom-1 -right-1 size-3.5 z-20" },
];

export interface McpAppInstanceProps {
  entryKey: string;
  appKey: string;
  tool: ToolBlockSnapshot;
  mcpApp: ToolExecutionMcpAppUi;
  sessionId?: string;
  sandboxUrl?: string;
  displayMode: McpUiDisplayMode;
  runtime: DesktopRuntime;
  isHiddenBySessionSwitch: boolean;
  onDisplayModeChange: (entryKey: string, nextMode: McpUiDisplayMode) => void;
  onInlineHeightChange: (entryKey: string, heightPx: number) => void;
  onRequestComposerPrefill: (text: string, appTitle: string) => void;
  onRequestOpenLink: (
    rawUrl: string,
    options: { csp?: McpUiResourceCsp; extensionId?: string; appTitle: string },
  ) => Promise<void>;
  onRequestToolCallApproval: (input: {
    appTitle: string;
    server: string;
    tool: string;
    /** Human-facing names for the approval copy; `server` / `tool` stay the raw call target. */
    serverLabel: string;
    toolLabel: string;
    arguments?: Record<string, unknown>;
  }) => Promise<void>;
  registerWrapperElement: (entryKey: string, element: HTMLDivElement | null) => void;
  registerEnsureBridgeWindow: (entryKey: string, ensure: (() => void) | null) => void;
  pipRect?: McpAppPipRect;
  pipZOrder?: number;
  onPipRectCommit: (entryKey: string, rect: McpAppPipRect) => void;
  onPipFocus: (entryKey: string) => void;
}

const RECENT_USER_GESTURE_MS = 5000;

const SERVER_PIP_VIEWPORT: McpAppPipViewport = { width: 1280, height: 800, topInset: 0 };
let cachedPipViewport: McpAppPipViewport = readCurrentPipViewport();

function getPipViewportSnapshot(): McpAppPipViewport {
  const next = readCurrentPipViewport();
  if (
    next.width === cachedPipViewport.width &&
    next.height === cachedPipViewport.height &&
    next.topInset === cachedPipViewport.topInset
  ) {
    return cachedPipViewport;
  }
  cachedPipViewport = next;
  return cachedPipViewport;
}

const pipViewportListeners = new Set<() => void>();
let pipViewportResizeAttached = false;
let pipViewportRafId: number | null = null;

function flushPipViewportListeners(): void {
  pipViewportRafId = null;
  for (const listener of Array.from(pipViewportListeners)) {
    listener();
  }
}

function handleSharedPipViewportResize(): void {
  if (pipViewportRafId !== null) {
    return;
  }
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    flushPipViewportListeners();
    return;
  }
  pipViewportRafId = window.requestAnimationFrame(flushPipViewportListeners);
}

function subscribePipViewport(listener: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  pipViewportListeners.add(listener);
  if (!pipViewportResizeAttached) {
    pipViewportResizeAttached = true;
    window.addEventListener("resize", handleSharedPipViewportResize);
  }
  return () => {
    pipViewportListeners.delete(listener);
    if (pipViewportListeners.size === 0) {
      if (pipViewportResizeAttached) {
        pipViewportResizeAttached = false;
        window.removeEventListener("resize", handleSharedPipViewportResize);
      }
      if (pipViewportRafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(pipViewportRafId);
        pipViewportRafId = null;
      }
    }
  };
}

function subscribeNoop(): () => void {
  return () => {};
}

export function McpAppIframeInstance({
  entryKey,
  appKey,
  tool,
  mcpApp,
  sessionId,
  sandboxUrl,
  displayMode,
  runtime,
  isHiddenBySessionSwitch,
  onDisplayModeChange,
  onInlineHeightChange,
  onRequestComposerPrefill,
  onRequestOpenLink,
  onRequestToolCallApproval,
  registerWrapperElement,
  registerEnsureBridgeWindow,
  pipRect,
  pipZOrder = 1,
  onPipRectCommit,
  onPipFocus,
}: McpAppInstanceProps) {
  const { t, i18n } = useTranslation();
  const { resolvedDark } = useAppearance();
  const wrapperElementRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const connectedWindowRef = useRef<Window | null>(null);
  const bridgeEffectRanRef = useRef(false);
  const bridgeRef = useRef<AppBridge | null>(null);
  const initializedRef = useRef(false);
  const lastToolResultSignatureRef = useRef<string>("");
  const lastToolArgsSignatureRef = useRef<string>("");
  const cspRef = useRef<McpUiResourceCsp | undefined>(undefined);
  const lastGestureAtRef = useRef<number>(0);

  const [loadState, setLoadState] = useState<{
    runKey: string;
    status: "loading" | "ready" | "error";
    errorMessage: string | null;
  } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useLayoutEffect(() => {
    registerEnsureBridgeWindow(entryKey, () => {
      if (!bridgeEffectRanRef.current) {
        return;
      }
      const currentWindow = iframeRef.current?.contentWindow ?? null;
      if (currentWindow && currentWindow !== connectedWindowRef.current) {
        setReloadNonce((n) => n + 1);
      }
    });
    return () => {
      registerEnsureBridgeWindow(entryKey, null);
    };
  }, [entryKey, registerEnsureBridgeWindow]);

  const appTitle = formatMcpAppTabTitle(mcpApp);
  const runKey = `${sandboxUrl ?? ""}:${reloadNonce}`;
  const status: "loading" | "ready" | "error" = !sandboxUrl
    ? "error"
    : loadState?.runKey === runKey
      ? loadState.status
      : "loading";
  const errorMessage: string | null = !sandboxUrl
    ? t("mcpApp.sandboxUnavailable")
    : loadState?.runKey === runKey
      ? loadState.errorMessage
      : null;

  const markUserGesture = useCallback(() => {
    lastGestureAtRef.current = Date.now();
  }, []);

  const buildHostContextFor = useCallback(
    (params: {
      mode: McpUiDisplayMode;
      dark: boolean;
      locale: string;
      hostKind: "electron" | "web" | null;
    }) => {
      const containerDimensions =
        params.mode === "inline"
          ? { maxHeight: 800 }
          : params.mode === "pip"
            ? { width: 380, height: 280 }
            : typeof window !== "undefined"
              ? { width: window.innerWidth, height: Math.max(240, window.innerHeight - 48) }
              : undefined;
      return buildMcpAppHostContext({
        resolvedDark: params.dark,
        displayMode: params.mode,
        locale: params.locale,
        hostKind: params.hostKind,
        containerDimensions,
      });
    },
    [],
  );

  const pushLatestToolData = useCallback(
    (bridge: AppBridge, currentTool: ToolBlockSnapshot, currentMcpApp: ToolExecutionMcpAppUi) => {
      const argsJson = currentMcpApp.argumentsJson ?? "";
      if (lastToolArgsSignatureRef.current !== argsJson) {
        lastToolArgsSignatureRef.current = argsJson;
        void bridge.sendToolInput({
          arguments: parseMcpAppToolArguments(argsJson),
        });
      }

      if (currentTool.phase === "succeeded" || currentTool.phase === "failed") {
        const fallbackText =
          currentTool.detailLines.length > 0
            ? currentTool.detailLines.join("\n")
            : currentTool.headline;
        const resultSig = JSON.stringify({
          phase: currentTool.phase,
          toolResult: currentMcpApp.toolResult ?? null,
          fallbackText,
        });
        if (lastToolResultSignatureRef.current !== resultSig) {
          lastToolResultSignatureRef.current = resultSig;
          if (currentTool.phase === "failed" && !currentMcpApp.toolResult) {
            void bridge.sendToolCancelled({
              reason: fallbackText || "Tool execution failed",
            });
          } else {
            void bridge.sendToolResult(
              buildMcpAppCallToolResult(
                currentMcpApp.toolResult,
                fallbackText,
                currentTool.phase === "failed",
              ),
            );
          }
        }
      }
    },
    [],
  );

  const getCurrentHostContext = useEffectEvent(() =>
    buildHostContextFor({
      mode: displayMode,
      dark: resolvedDark,
      locale: i18n.language || "en-US",
      hostKind: runtime.hostKind,
    }),
  );

  const onBridgeInitialized = useEffectEvent((bridge: AppBridge) => {
    initializedRef.current = true;
    setLoadState({ runKey, status: "ready", errorMessage: null });
    bridge.setHostContext(getCurrentHostContext());
    pushLatestToolData(bridge, tool, mcpApp);
  });

  const onBridgeSizeChange = useEffectEvent((params: { height?: number }) => {
    if (displayMode !== "inline") {
      return;
    }
    if (typeof params.height === "number" && Number.isFinite(params.height) && params.height > 0) {
      onInlineHeightChange(entryKey, clampMcpAppInlineHeight(params.height));
    }
  });

  const invokeMcpAppToolCall = useEffectEvent(
    (params: { name: string; arguments?: Record<string, unknown> }, approved?: boolean) =>
      runtime.mcpAppCallTool({
        server: mcpApp.server,
        tool: params.name,
        ...(params.arguments ? { arguments: params.arguments } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(approved ? { approved: true } : {}),
      }),
  );

  const requestMcpAppToolApproval = useEffectEvent(
    (
      response: { server: string; tool: string; serverTitle?: string; toolTitle?: string },
      args?: Record<string, unknown>,
    ) =>
      onRequestToolCallApproval({
        appTitle,
        server: response.server,
        tool: response.tool,
        // App tool calls are scoped to the originating server, so its configured display name
        // still applies when the host reports no advertised title.
        serverLabel: formatMcpAppServerLabel({
          server: response.server,
          displayName: mcpApp.displayName,
          serverTitle: response.serverTitle ?? mcpApp.serverTitle,
        }),
        toolLabel: mcpDisplayName(response.tool, response.toolTitle),
        ...(args ? { arguments: args } : {}),
      }),
  );

  const readMcpAppResource = useEffectEvent((uri: string) =>
    runtime.mcpAppReadResource({
      server: mcpApp.server,
      uri,
      ...(sessionId ? { sessionId } : {}),
    }),
  );

  const readInitialMcpAppResource = useEffectEvent(() =>
    runtime.mcpAppReadResource({
      server: mcpApp.server,
      uri: mcpApp.resourceUri,
      ...(sessionId ? { sessionId } : {}),
    }),
  );

  const updateMcpAppModelContext = useEffectEvent(
    async (params: Parameters<NonNullable<AppBridge["onupdatemodelcontext"]>>[0]) => {
      const extracted = extractMcpAppModelContext(params);
      const structuredRecord =
        extracted.structuredContent &&
        typeof extracted.structuredContent === "object" &&
        !Array.isArray(extracted.structuredContent)
          ? (extracted.structuredContent as Record<string, unknown>)
          : undefined;
      await runtime.mcpAppUpdateModelContext({
        appId: appKey,
        server: mcpApp.server,
        toolName: mcpApp.toolName,
        ...(extracted.text ? { text: extracted.text } : {}),
        ...(structuredRecord ? { structuredContent: structuredRecord } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      return {};
    },
  );

  const handleBridgeMessage = useEffectEvent(
    async (params: Parameters<NonNullable<AppBridge["onmessage"]>>[0]) => {
      const text = extractMcpAppMessageText(params.content);
      if (!text) {
        return { isError: true };
      }
      onRequestComposerPrefill(text, appTitle);
      return {};
    },
  );

  const handleBridgeOpenLink = useEffectEvent(
    async (params: Parameters<NonNullable<AppBridge["onopenlink"]>>[0]) => {
      try {
        await onRequestOpenLink(params.url, {
          csp: cspRef.current,
          extensionId: mcpApp.extensionId,
          appTitle,
        });
        return {};
      } catch {
        return { isError: true };
      }
    },
  );

  const handleBridgeRequestDisplayMode = useEffectEvent(
    async (params: Parameters<NonNullable<AppBridge["onrequestdisplaymode"]>>[0]) => {
      const requested = params.mode;
      const current = displayMode;
      if (requested !== "inline" && requested !== "pip" && requested !== "fullscreen") {
        return { mode: current };
      }
      if (requested !== "inline" && current === "inline") {
        const hasRecentWrapperGesture =
          Date.now() - lastGestureAtRef.current <= RECENT_USER_GESTURE_MS;
        // Pointer/keyboard events inside a cross-origin iframe never bubble to the
        // parent wrapper; Chromium propagates transient user activation up to the
        // host window and focuses the outer <iframe> element when the user interacts inside it.
        const hasIframeUserActivation =
          Boolean(navigator.userActivation?.isActive) &&
          document.activeElement === iframeRef.current;
        if (!hasRecentWrapperGesture && !hasIframeUserActivation) {
          return { mode: current };
        }
      }
      onDisplayModeChange(entryKey, requested);
      return { mode: requested };
    },
  );

  // Main AppBridge + double-iframe sandbox handshake. Keyed ONLY on sandboxUrl & reloadNonce
  // so mode switches (inline <-> pip <-> fullscreen) and theme changes never reload the iframe.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !sandboxUrl) {
      return;
    }

    bridgeEffectRanRef.current = true;
    let cancelled = false;
    initializedRef.current = false;
    lastToolArgsSignatureRef.current = "";
    lastToolResultSignatureRef.current = "";
    cspRef.current = undefined;

    const contentWindow = iframe.contentWindow;
    if (!contentWindow) {
      connectedWindowRef.current = null;
      return;
    }
    connectedWindowRef.current = contentWindow;

    const bridge = new AppBridge(
      null,
      { name: "Spirit", version: "1.0.0" },
      {
        openLinks: {},
        serverTools: {},
        serverResources: {},
        logging: {},
        message: { text: {} },
        updateModelContext: { text: {}, structuredContent: {} },
        sandbox: {
          csp: {},
          permissions: {
            clipboardWrite: {},
          },
        },
      },
      {
        hostContext: getCurrentHostContext(),
      },
    );
    bridgeRef.current = bridge;

    let resolveSandboxReady: (() => void) | null = null;
    const sandboxReadyPromise = new Promise<void>((resolve) => {
      resolveSandboxReady = resolve;
    });

    bridge.addEventListener("sandboxready", () => {
      resolveSandboxReady?.();
      resolveSandboxReady = null;
    });

    bridge.addEventListener("initialized", () => {
      if (cancelled) {
        return;
      }
      onBridgeInitialized(bridge);
    });

    bridge.addEventListener("sizechange", (params) => {
      if (cancelled) {
        return;
      }
      onBridgeSizeChange(params);
    });

    bridge.oncalltool = async (params) => {
      if (cancelled) {
        throw new Error("MCP App unmounted before tool call started");
      }
      const response = await invokeMcpAppToolCall(params);
      if (cancelled) {
        throw new Error("MCP App unmounted before tool call completed");
      }
      if (response.status === "ok") {
        return response.result as CallToolResult;
      }
      await requestMcpAppToolApproval(response, params.arguments);
      if (cancelled) {
        throw new Error("MCP App unmounted before approved tool call executed");
      }
      const approvedResponse = await invokeMcpAppToolCall(params, true);
      if (approvedResponse.status !== "ok") {
        throw new Error(`MCP App tool call not approved: ${response.server}/${response.tool}`);
      }
      return approvedResponse.result as CallToolResult;
    };

    bridge.onreadresource = async (params) => {
      const resource = await readMcpAppResource(params.uri);
      return {
        contents: [
          {
            uri: resource.uri,
            mimeType: resource.mimeType,
            text: resource.html,
          },
        ],
      };
    };

    bridge.onupdatemodelcontext = (params) => updateMcpAppModelContext(params);

    bridge.onmessage = (params) => handleBridgeMessage(params);

    bridge.onopenlink = (params) => handleBridgeOpenLink(params);

    bridge.onrequestdisplaymode = (params) => handleBridgeRequestDisplayMode(params);

    const transport = new PostMessageTransport(contentWindow, contentWindow);
    let connected = false;

    void (async () => {
      try {
        await bridge.connect(transport);
        if (cancelled) {
          void bridge.close().catch(() => {});
          return;
        }
        connected = true;

        // Read resource metadata first so `iframe.allow` is applied before navigating
        // to the cross-origin sandbox proxy (Permissions-Policy is computed at navigation time).
        const resource = await readInitialMcpAppResource();
        if (cancelled) {
          return;
        }

        const csp = resource.uiMeta?.csp;
        const permissions = resource.uiMeta?.permissions as McpUiResourcePermissions | undefined;
        cspRef.current = csp;

        const allowAttr = buildAllowAttribute(permissions);
        if (allowAttr) {
          iframe.allow = allowAttr;
        } else {
          iframe.removeAttribute("allow");
        }

        iframe.src = sandboxUrl;
        await sandboxReadyPromise;
        if (cancelled) {
          return;
        }

        await bridge.sendSandboxResourceReady({
          html: resource.html,
          ...(csp ? { csp } : {}),
          ...(permissions ? { permissions } : {}),
        });
      } catch (error) {
        if (cancelled) {
          return;
        }
        setLoadState({
          runKey,
          status: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    })();

    return () => {
      cancelled = true;
      initializedRef.current = false;
      bridgeRef.current = null;
      if (connectedWindowRef.current === contentWindow) {
        connectedWindowRef.current = null;
      }
      if (connected) {
        void bridge.teardownResource({}).catch(() => {});
      }
      // PostMessageTransport.start() attaches its window "message" listener synchronously
      // inside bridge.connect(); always close transport + bridge unconditionally so
      // StrictMode cleanup before connect() settles never leaks a duplicate listener.
      void transport.close().catch(() => {});
      void bridge.close().catch(() => {});
      iframe.src = "about:blank";
    };
  }, [runKey, sandboxUrl]);

  const frameSyncedSignatureRef = useRef<string | null>(null);
  const onLocaleSync = useEffectEvent((nextLocale: string) => {
    const bridge = bridgeRef.current;
    if (!bridge || !initializedRef.current) {
      return;
    }
    const context = buildHostContextFor({
      mode: displayMode,
      dark: resolvedDark,
      locale: nextLocale,
      hostKind: runtime.hostKind,
    });
    frameSyncedSignatureRef.current = JSON.stringify(context);
    bridge.setHostContext(context);
  });

  useEffect(() => {
    return registerLocaleFrameSync((nextLocale) => onLocaleSync(nextLocale));
  }, []);

  useEffect(() => {
    const bridge = bridgeRef.current;
    if (!bridge || !initializedRef.current) {
      return;
    }
    const locale = i18n.language || "en-US";
    const context = buildHostContextFor({
      mode: displayMode,
      dark: resolvedDark,
      locale,
      hostKind: runtime.hostKind,
    });
    const syncedSignature = frameSyncedSignatureRef.current;
    frameSyncedSignatureRef.current = null;
    if (syncedSignature === JSON.stringify(context)) {
      return;
    }
    bridge.setHostContext(context);
  }, [buildHostContextFor, displayMode, i18n.language, resolvedDark, runtime.hostKind]);

  useEffect(() => {
    const bridge = bridgeRef.current;
    if (!bridge || !initializedRef.current) {
      return;
    }
    pushLatestToolData(bridge, tool, mcpApp);
  }, [mcpApp, pushLatestToolData, tool]);

  const dragCursor = useDragResizeCursor();
  const viewport = useSyncExternalStore(
    displayMode === "pip" ? subscribePipViewport : subscribeNoop,
    getPipViewportSnapshot,
    () => SERVER_PIP_VIEWPORT,
  );
  const [isPointerInteracting, setIsPointerInteracting] = useState(false);
  const [prevDisplayMode, setPrevDisplayMode] = useState(displayMode);
  const [prevHiddenBySessionSwitch, setPrevHiddenBySessionSwitch] =
    useState(isHiddenBySessionSwitch);
  if (prevDisplayMode !== displayMode || prevHiddenBySessionSwitch !== isHiddenBySessionSwitch) {
    if (prevDisplayMode !== displayMode) {
      setPrevDisplayMode(displayMode);
    }
    if (prevHiddenBySessionSwitch !== isHiddenBySessionSwitch) {
      setPrevHiddenBySessionSwitch(isHiddenBySessionSwitch);
    }
    if ((displayMode !== "pip" || isHiddenBySessionSwitch) && isPointerInteracting) {
      setIsPointerInteracting(false);
    }
  }

  const pipDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startRect: McpAppPipRect;
    latestRect: McpAppPipRect;
  } | null>(null);

  const pipResizeRef = useRef<{
    pointerId: number;
    edge: McpAppPipResizeEdge;
    startX: number;
    startY: number;
    startRect: McpAppPipRect;
    latestRect: McpAppPipRect;
  } | null>(null);

  useEffect(() => {
    if (displayMode !== "pip" || isHiddenBySessionSwitch) {
      return;
    }
    return () => {
      dragCursor.end();
      pipDragRef.current = null;
      pipResizeRef.current = null;
      const wrapper = wrapperElementRef.current;
      if (wrapper) {
        wrapper.style.transform = "";
      }
    };
  }, [displayMode, dragCursor, isHiddenBySessionSwitch]);

  const activePipRect = displayMode === "pip" ? pipRect : undefined;
  const pointerInteracting =
    displayMode === "pip" && !isHiddenBySessionSwitch && isPointerInteracting;

  useLayoutEffect(() => {
    const wrapper = wrapperElementRef.current;
    if (!wrapper) {
      return;
    }
    if (displayMode !== "pip" || isHiddenBySessionSwitch) {
      wrapper.style.transform = "";
      return;
    }
    if (!isPointerInteracting && activePipRect) {
      // Reconcile imperative drag/resize writes back to React's committed rect in case
      // `onPipRectCommit` clamped or left `pipRect` unchanged (where React's style diff skips).
      wrapper.style.transform = "";
      wrapper.style.left = `${activePipRect.x}px`;
      wrapper.style.top = `${activePipRect.y}px`;
      wrapper.style.width = `${activePipRect.width}px`;
      wrapper.style.height = `${activePipRect.height}px`;
    }
  }, [activePipRect, displayMode, isHiddenBySessionSwitch, isPointerInteracting]);

  const handleRetry = useCallback(() => {
    markUserGesture();
    setReloadNonce((n) => n + 1);
  }, [markUserGesture]);

  const handleSetMode = useCallback(
    (nextMode: McpUiDisplayMode) => {
      markUserGesture();
      onDisplayModeChange(entryKey, nextMode);
    },
    [entryKey, markUserGesture, onDisplayModeChange],
  );

  const wrapperRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      wrapperElementRef.current = node;
      registerWrapperElement(entryKey, node);
    },
    [entryKey, registerWrapperElement],
  );

  const handleWrapperPointerDown = useCallback(() => {
    markUserGesture();
    if (displayMode === "pip") {
      onPipFocus(entryKey);
    }
  }, [displayMode, entryKey, markUserGesture, onPipFocus]);

  const handlePipHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (displayMode !== "pip" || !activePipRect || event.button !== 0) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("button, a, input, textarea, select, [role='button']")) {
        return;
      }
      event.preventDefault();
      markUserGesture();
      onPipFocus(entryKey);
      pipDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startRect: activePipRect,
        latestRect: activePipRect,
      };
      setIsPointerInteracting(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support pointer capture.
      }
    },
    [activePipRect, displayMode, entryKey, markUserGesture, onPipFocus],
  );

  const handlePipHeaderPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = pipDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const next = movePipRect(
      drag.startRect,
      event.clientX - drag.startX,
      event.clientY - drag.startY,
      readCurrentPipViewport(),
    );
    drag.latestRect = next;
    const wrapper = wrapperElementRef.current;
    if (wrapper) {
      const dx = next.x - drag.startRect.x;
      const dy = next.y - drag.startRect.y;
      wrapper.style.transform = dx !== 0 || dy !== 0 ? `translate3d(${dx}px, ${dy}px, 0)` : "";
    }
  }, []);

  const endPipHeaderDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = pipDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) {
        return;
      }
      pipDragRef.current = null;
      const wrapper = wrapperElementRef.current;
      if (wrapper) {
        wrapper.style.transform = "";
        wrapper.style.left = `${drag.latestRect.x}px`;
        wrapper.style.top = `${drag.latestRect.y}px`;
      }
      setIsPointerInteracting(false);
      onPipRectCommit(entryKey, drag.latestRect);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // already released
      }
    },
    [entryKey, onPipRectCommit],
  );

  const handleResizePointerDown = useCallback(
    (edge: McpAppPipResizeEdge, event: ReactPointerEvent<HTMLDivElement>) => {
      if (displayMode !== "pip" || !activePipRect || event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      markUserGesture();
      onPipFocus(entryKey);
      const currentViewport = readCurrentPipViewport();
      dragCursor.start(pipResizeEdgeCursor(activePipRect, edge, currentViewport));
      pipResizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        startRect: activePipRect,
        latestRect: activePipRect,
      };
      setIsPointerInteracting(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support pointer capture.
      }
    },
    [activePipRect, displayMode, dragCursor, entryKey, markUserGesture, onPipFocus],
  );

  const handleResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const resize = pipResizeRef.current;
      if (!resize || resize.pointerId !== event.pointerId) {
        return;
      }
      const currentViewport = readCurrentPipViewport();
      const next = resizePipRect(
        resize.startRect,
        resize.edge,
        event.clientX - resize.startX,
        event.clientY - resize.startY,
        currentViewport,
      );
      dragCursor.update(pipResizeEdgeCursor(next, resize.edge, currentViewport));
      resize.latestRect = next;
      const wrapper = wrapperElementRef.current;
      if (wrapper) {
        const dx = next.x - resize.startRect.x;
        const dy = next.y - resize.startRect.y;
        wrapper.style.transform = dx !== 0 || dy !== 0 ? `translate3d(${dx}px, ${dy}px, 0)` : "";
        wrapper.style.width = `${next.width}px`;
        wrapper.style.height = `${next.height}px`;
      }
    },
    [dragCursor],
  );

  const endPipResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const resize = pipResizeRef.current;
      if (!resize || resize.pointerId !== event.pointerId) {
        return;
      }
      pipResizeRef.current = null;
      dragCursor.end();
      const wrapper = wrapperElementRef.current;
      if (wrapper) {
        wrapper.style.transform = "";
        wrapper.style.left = `${resize.latestRect.x}px`;
        wrapper.style.top = `${resize.latestRect.y}px`;
        wrapper.style.width = `${resize.latestRect.width}px`;
        wrapper.style.height = `${resize.latestRect.height}px`;
      }
      setIsPointerInteracting(false);
      onPipRectCommit(entryKey, resize.latestRect);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // already released
      }
    },
    [dragCursor, entryKey, onPipRectCommit],
  );

  const wrapperClassName = useMemo(() => {
    if (isHiddenBySessionSwitch) {
      return "pointer-events-none invisible flex h-full w-full flex-col overflow-hidden bg-transparent text-foreground";
    }
    if (displayMode === "fullscreen") {
      return "pointer-events-auto relative flex h-full w-full flex-col overflow-hidden bg-background text-foreground";
    }
    if (displayMode === "pip") {
      return "pointer-events-auto electron-no-drag absolute flex flex-col overflow-visible text-foreground";
    }
    return "pointer-events-auto relative flex h-full w-full flex-col overflow-hidden bg-transparent text-foreground";
  }, [displayMode, isHiddenBySessionSwitch]);

  const innerSurfaceClassName = useMemo(() => {
    if (displayMode === "pip") {
      return cn(
        "flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-card text-foreground",
        DESKTOP_COMPOSER_EDGE,
        DESKTOP_ELEVATION_SHADOW_SM,
      );
    }
    return "flex h-full w-full min-h-0 flex-1 flex-col overflow-hidden bg-transparent";
  }, [displayMode]);

  const wrapperInlineStyle = useMemo(() => {
    if (isHiddenBySessionSwitch) {
      return undefined;
    }
    if (displayMode === "pip" && activePipRect) {
      return {
        left: `${activePipRect.x}px`,
        top: `${activePipRect.y}px`,
        width: `${activePipRect.width}px`,
        height: `${activePipRect.height}px`,
        zIndex: pipZOrder,
      };
    }
    return undefined;
  }, [activePipRect, displayMode, isHiddenBySessionSwitch, pipZOrder]);

  return (
    <div
      ref={wrapperRefCallback}
      data-spirit-mcp-app-instance={appKey}
      data-spirit-mcp-app-mode={displayMode}
      data-spirit-mcp-app-status={status}
      className={wrapperClassName}
      style={wrapperInlineStyle}
      onPointerDown={handleWrapperPointerDown}
      onKeyDown={markUserGesture}
    >
      <div className={innerSurfaceClassName}>
        {displayMode === "pip" ? (
          <div
            data-spirit-mcp-app-header="pip"
            className="electron-no-drag flex h-8 shrink-0 cursor-default select-none items-center justify-between gap-2 border-b border-border/70 bg-background px-2.5 touch-none"
            onPointerDown={handlePipHeaderPointerDown}
            onPointerMove={handlePipHeaderPointerMove}
            onPointerUp={endPipHeaderDrag}
            onPointerCancel={endPipHeaderDrag}
            onLostPointerCapture={endPipHeaderDrag}
          >
            <div className="flex min-w-0 items-center">
              <span className="truncate text-xs font-normal text-foreground">{appTitle}</span>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("mcpApp.fullscreen")}
                    onClick={() => handleSetMode("fullscreen")}
                  >
                    <Maximize2 className="size-3.5" strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("mcpApp.fullscreen")}</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("mcpApp.returnInline")}
                    onClick={() => handleSetMode("inline")}
                  >
                    <X className="size-3.5" strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("mcpApp.returnInline")}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        ) : null}

        <div
          className={cn(
            "relative min-h-0 flex-1 overflow-hidden",
            displayMode === "pip" ? "bg-card" : "bg-transparent",
          )}
        >
          {/* Outer sandbox proxy runs on a separate cross-origin loopback origin (MCP Apps double-iframe isolation); inner app iframe omits allow-same-origin. */}
          <iframe
            ref={iframeRef}
            title={appTitle}
            // oxlint-disable-next-line react/iframe-missing-sandbox
            sandbox="allow-scripts allow-same-origin allow-forms"
            src="about:blank"
            className={cn(
              "block h-full w-full border-0 bg-transparent",
              status === "error" && "invisible",
              pointerInteracting && "pointer-events-none",
            )}
          />

          {status === "loading" ? (
            <div
              className={cn(
                "pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted-foreground",
                displayMode === "pip" ? "bg-card/85" : "bg-transparent",
              )}
            >
              <Spinner className="size-3.5" />
              <span>{t("mcpApp.loading")}</span>
            </div>
          ) : null}

          {status === "error" ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center">
              <AlertCircle className="size-4 text-destructive" strokeWidth={1.75} />
              <p className="text-xs font-medium text-foreground">{t("mcpApp.loadFailed")}</p>
              {errorMessage ? (
                <p className="max-w-sm break-words text-[11px] text-muted-foreground">
                  {errorMessage}
                </p>
              ) : null}
              <Button type="button" variant="outline" size="sm" onClick={handleRetry}>
                {t("mcpApp.retry")}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {displayMode === "pip" && activePipRect
        ? PIP_RESIZE_HANDLES.map(({ edge, className }) => (
            <div
              key={edge}
              aria-hidden
              data-spirit-mcp-app-resize-handle={edge}
              className={cn("electron-no-drag absolute touch-none select-none", className)}
              style={{ cursor: pipResizeEdgeCursor(activePipRect, edge, viewport) }}
              onPointerDown={(event) => handleResizePointerDown(edge, event)}
              onPointerMove={handleResizePointerMove}
              onPointerUp={endPipResize}
              onPointerCancel={endPipResize}
              onLostPointerCapture={endPipResize}
            />
          ))
        : null}
    </div>
  );
}
