import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, PenTool, RefreshCw } from "lucide-react";
import { Button } from "@spiritagent/ui/button";
import { Input } from "@spiritagent/ui/input";
import { cn } from "@spiritagent/ui/cn";
import { truncateOuterHtml } from "@spiritagent/ui/composer";
import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopTabPageContext,
  SpiritDesktopWebViewPageApi,
  SpiritDesktopWebViewState,
  SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-toolkit/desktop-ui";
import { normalizeBrowserUrl } from "../../browser-url.js";
import {
  buildPickerInjectScript,
  PICKER_INJECT_CSS,
  type PickerMarqueeResult,
} from "../lib/browser-element-picker.js";
import { BrowserNewTabPage } from "./browser-new-tab.js";

const DEVTOOLS_SPLITTER_WIDTH_PX = 4;
const DEVTOOLS_MIN_WIDTH_PX = 200;
const DEFAULT_DEVTOOLS_WIDTH_PX = 320;
const DEVTOOLS_WIDTH_SETTING_KEY = "devtools-width";

function clampDevtoolsWidthPx(totalWidth: number, widthPx: number): number {
  const maxDevtools = Math.max(
    DEVTOOLS_MIN_WIDTH_PX,
    totalWidth - DEVTOOLS_MIN_WIDTH_PX - DEVTOOLS_SPLITTER_WIDTH_PX,
  );
  return Math.max(DEVTOOLS_MIN_WIDTH_PX, Math.min(maxDevtools, Math.round(widthPx)));
}

function readInitialUrl(params: unknown): string | undefined {
  if (!params || typeof params !== "object") {
    return undefined;
  }
  const url = (params as { url?: unknown }).url;
  if (typeof url !== "string") {
    return undefined;
  }
  return normalizeBrowserUrl(url) ?? undefined;
}

export function BrowserTab({
  context,
  initialDevtoolsWidth,
  page,
  webViews,
}: {
  context: SpiritDesktopTabPageContext;
  initialDevtoolsWidth?: number;
  page: SpiritDesktopTabPageApi;
  webViews: SpiritDesktopWebViewsPageApi;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pageSlotRef = useRef<HTMLDivElement | null>(null);
  const pageRegionRef = useRef<HTMLDivElement | null>(null);
  const devtoolsRegionRef = useRef<HTMLDivElement | null>(null);
  const webViewRef = useRef<SpiritDesktopWebViewPageApi | null>(null);

  const [appliedRevision, setAppliedRevision] = useState<number>(context.navigationRevision ?? 0);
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
  const [webViewReady, setWebViewReady] = useState(false);
  const [isPickerActive, setIsPickerActive] = useState(false);
  const [devtoolsOpen, setDevtoolsOpen] = useState(false);

  const nextRevision = context.navigationRevision ?? 0;
  if (nextRevision !== appliedRevision) {
    setAppliedRevision(nextRevision);
    const nextUrl = readInitialUrl(context.initialParams);
    if (nextUrl) {
      setIsPickerActive(false);
      setBrowserUrl(nextUrl);
      setAddressDraft(nextUrl);
      setCurrentPageUrl(nextUrl);
      setLastVisitedUrl(nextUrl);
    }
  }
  const [devtoolsWidthPx, setDevtoolsWidthPx] = useState<number>(() =>
    typeof initialDevtoolsWidth === "number" &&
    Number.isFinite(initialDevtoolsWidth) &&
    initialDevtoolsWidth >= DEVTOOLS_MIN_WIDTH_PX
      ? Math.round(initialDevtoolsWidth)
      : DEFAULT_DEVTOOLS_WIDTH_PX,
  );
  const [pageSlotWidthPx, setPageSlotWidthPx] = useState(0);
  const devtoolsDragCursor = useDragResizeCursor();
  const devtoolsDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const latestBrowserUrlRef = useRef(browserUrl);
  useLayoutEffect(() => {
    latestBrowserUrlRef.current = browserUrl;
  });

  const showNewTab = !browserUrl;
  const useTranslucency = context.theme.useTranslucency === true;

  const persistDevtoolsWidth = useCallback(
    (widthPx: number) => {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        void page
          .request("setLayout", { [DEVTOOLS_WIDTH_SETTING_KEY]: Math.round(widthPx) })
          .catch(() => undefined);
      }, 150);
    },
    [page],
  );

  useEffect(() => () => window.clearTimeout(saveTimerRef.current), []);

  const navigateTo = useCallback(
    (url: string | undefined) => {
      setIsPickerActive(false);
      setBrowserUrl(url);
      if (!url) {
        setAddressDraft("");
        setCurrentPageUrl(undefined);
        setCanGoBack(false);
        setCanGoForward(false);
        setDevtoolsOpen(false);
        page.setChrome({ title: "", params: null });
        return;
      }
      setAddressDraft(url);
      setCurrentPageUrl(url);
      setLastVisitedUrl(url);
      page.setChrome({ params: { url } });
    },
    [page],
  );

  const toggleDevtools = useCallback(() => {
    setDevtoolsOpen((open) => !open);
  }, []);

  // Create and manage the native WebView whenever leaving the New Tab page.
  const hasPage = !showNewTab;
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
      const nextUrl = state.url && state.url !== "about:blank" ? state.url : undefined;
      if (nextUrl) {
        setAddressDraft(nextUrl);
        setCurrentPageUrl(nextUrl);
        setLastVisitedUrl(nextUrl);
      }
      setCanGoBack(Boolean(state.canGoBack));
      setCanGoForward(Boolean(state.canGoForward));
      page.setChrome({
        title: state.title || "",
        ...(nextUrl ? { params: { url: nextUrl } } : {}),
      });
    };

    void webViews
      .create(region, {
        url: initialUrl,
        partition: context.instanceId,
        navigationPolicy: "same-origin",
      })
      .then(async (created) => {
        if (disposed) {
          await created.destroy().catch(() => undefined);
          return;
        }
        instance = created;
        webViewRef.current = created;
        setWebViewReady(true);
        unsubscribers.push(created.onEvent(applyState));
        unsubscribers.push(
          created.onNewWindow((targetUrl) => {
            void page.request("openUrlInNewTab", { url: targetUrl }).catch(() => undefined);
          }),
        );
        unsubscribers.push(
          created.onDevToolsToggle(() => {
            toggleDevtools();
          }),
        );
        const latestUrl = latestBrowserUrlRef.current;
        if (latestUrl && latestUrl !== initialUrl) {
          const navigated = await created.navigate(latestUrl);
          applyState(navigated);
        } else {
          const current = await created.getState();
          applyState(current);
        }
      })
      .catch((error: unknown) => {
        console.warn("[browser] failed to create native WebView:", error);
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
        void instance.destroy().catch(() => undefined);
      }
    };
  }, [context.instanceId, hasPage, page, toggleDevtools, webViews]);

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
      console.warn("[browser] navigate failed:", error);
    });
  }, [browserUrl]);

  // Manage embedded DevTools lifecycle.
  useEffect(() => {
    const wv = webViewRef.current;
    const devtoolsEl = devtoolsRegionRef.current;
    if (!devtoolsOpen || !webViewReady || !wv || !devtoolsEl) {
      return;
    }

    let cancelled = false;
    void wv.openDevTools(devtoolsEl).then(
      () => {
        if (cancelled) {
          void wv.closeDevTools().catch(() => undefined);
        }
      },
      () => {
        if (!cancelled) {
          setDevtoolsOpen(false);
        }
      },
    );

    return () => {
      cancelled = true;
      void wv.closeDevTools().catch(() => undefined);
    };
  }, [devtoolsOpen, webViewReady]);

  // Clamp DevTools width when container resizes.
  useEffect(() => {
    const slot = pageSlotRef.current;
    if (!slot || !devtoolsOpen) {
      return;
    }

    const clampWidth = () => {
      const totalWidth = Math.round(slot.getBoundingClientRect().width);
      setPageSlotWidthPx(totalWidth);
      if (totalWidth < 1) {
        return;
      }
      const clamped = clampDevtoolsWidthPx(totalWidth, devtoolsWidthPx);
      if (clamped !== devtoolsWidthPx) {
        setDevtoolsWidthPx(clamped);
        persistDevtoolsWidth(clamped);
      }
    };

    const observer = new ResizeObserver(clampWidth);
    observer.observe(slot);
    clampWidth();

    return () => observer.disconnect();
  }, [devtoolsOpen, devtoolsWidthPx, persistDevtoolsWidth]);

  // Element & marquee picker lifecycle.
  const exitPicker = useCallback(() => {
    setIsPickerActive(false);
  }, []);

  useEffect(() => {
    const wv = webViewRef.current;
    if (!isPickerActive || showNewTab || !webViewReady || !wv || !context.visible) {
      return;
    }

    let cssKey: string | undefined;
    let cancelled = false;
    let frameId = 0;
    let syncInFlight = false;

    void (async () => {
      try {
        await wv.executeScript(buildPickerInjectScript());
        if (cancelled) {
          return;
        }
        const key = await wv.insertCss(PICKER_INJECT_CSS);
        if (cancelled) {
          if (typeof key === "string" && key) {
            void wv.removeCss(key).catch(() => undefined);
          }
          return;
        }
        cssKey = typeof key === "string" ? key : undefined;
      } catch (error) {
        console.warn("[browser][picker] inject failed:", error);
      }
    })();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        exitPicker();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);

    const tick = () => {
      if (cancelled) {
        return;
      }
      frameId = requestAnimationFrame(tick);
      if (syncInFlight) {
        return;
      }
      syncInFlight = true;
      void (async () => {
        try {
          const done = await wv.executeScript("window.__spiritPickerDone || false");
          if (done) {
            const result = (await wv.executeScript(
              "window.__spiritPickerResult",
            )) as PickerMarqueeResult | null;
            await wv.executeScript(
              "if(window.__spiritPickerCleanup){window.__spiritPickerCleanup();window.__spiritPickerCleanup=null;}window.__spiritPickerDone=false;",
            );
            if (result && result.tagName && result.outerHTML && !cancelled) {
              try {
                const screenshotDataUrl = await wv.capture({
                  x: result.x,
                  y: result.y,
                  width: Math.max(result.width, 1),
                  height: Math.max(result.height, 1),
                });
                if (!cancelled) {
                  await page.addAttachment({
                    kind: "browserElement",
                    tagName: result.tagName.toLowerCase(),
                    outerHtml: truncateOuterHtml(result.outerHTML),
                    screenshotDataUrl,
                    pageUrl: currentPageUrl || browserUrl || "",
                  });
                }
              } catch (error) {
                console.warn("[browser][picker] capture or attach failed:", error);
              }
              exitPicker();
            }
          }
        } catch (error) {
          console.warn("[browser][picker] tick failed:", error);
        } finally {
          syncInFlight = false;
        }
      })();
    };

    frameId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
      window.removeEventListener("keydown", handleKeyDown, true);
      void wv
        .executeScript(
          "if(window.__spiritPickerCleanup){window.__spiritPickerCleanup();window.__spiritPickerCleanup=null;}window.__spiritPickerDone=false;",
        )
        .catch(() => undefined);
      if (cssKey) {
        void wv.removeCss(cssKey).catch(() => undefined);
      }
    };
  }, [
    browserUrl,
    context.visible,
    currentPageUrl,
    exitPicker,
    isPickerActive,
    page,
    showNewTab,
    webViewReady,
  ]);

  // F12 shortcut when focus is inside the iframe chrome (address bar, buttons, etc.).
  useEffect(() => {
    if (!context.visible || showNewTab) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F12") {
        return;
      }
      event.preventDefault();
      toggleDevtools();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [context.visible, showNewTab, toggleDevtools]);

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
      void wv.goBack().catch(() => undefined);
      return;
    }
    navigateTo(undefined);
  }, [canGoBack, navigateTo]);

  const handleGoForward = useCallback(() => {
    if (showNewTab && lastVisitedUrl) {
      navigateTo(lastVisitedUrl);
      return;
    }
    void webViewRef.current?.goForward().catch(() => undefined);
  }, [lastVisitedUrl, navigateTo, showNewTab]);

  const handleReload = useCallback(() => {
    if (showNewTab) {
      return;
    }
    void webViewRef.current?.reload().catch(() => undefined);
  }, [showNewTab]);

  const applyDevtoolsWidth = useCallback(
    (nextWidthPx: number) => {
      const slot = pageSlotRef.current;
      const totalWidth = slot ? Math.round(slot.getBoundingClientRect().width) : 0;
      const clamped =
        totalWidth > 0
          ? clampDevtoolsWidthPx(totalWidth, nextWidthPx)
          : Math.max(DEVTOOLS_MIN_WIDTH_PX, Math.round(nextWidthPx));
      setDevtoolsWidthPx(clamped);
      persistDevtoolsWidth(clamped);
      return clamped;
    },
    [persistDevtoolsWidth],
  );

  const maxDevtoolsWidthPx = Math.max(
    DEVTOOLS_MIN_WIDTH_PX,
    pageSlotWidthPx - DEVTOOLS_MIN_WIDTH_PX - DEVTOOLS_SPLITTER_WIDTH_PX,
  );

  const onDevtoolsResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      devtoolsDragRef.current = { startX: event.clientX, startWidth: devtoolsWidthPx };
      webViewRef.current?.setInteractive(false);
      devtoolsDragCursor.start(
        resizeCursor(devtoolsWidthPx, DEVTOOLS_MIN_WIDTH_PX, maxDevtoolsWidthPx, "left"),
      );
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [devtoolsDragCursor, devtoolsWidthPx, maxDevtoolsWidthPx],
  );

  const onDevtoolsResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = devtoolsDragRef.current;
      if (!drag) {
        return;
      }
      const delta = drag.startX - event.clientX;
      const next = applyDevtoolsWidth(drag.startWidth + delta);
      const totalWidth = pageSlotRef.current?.getBoundingClientRect().width ?? 0;
      const max = Math.max(
        DEVTOOLS_MIN_WIDTH_PX,
        totalWidth - DEVTOOLS_MIN_WIDTH_PX - DEVTOOLS_SPLITTER_WIDTH_PX,
      );
      devtoolsDragCursor.update(resizeCursor(next, DEVTOOLS_MIN_WIDTH_PX, max, "left"));
    },
    [applyDevtoolsWidth, devtoolsDragCursor],
  );

  const endDevtoolsResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      devtoolsDragCursor.end();
      devtoolsDragRef.current = null;
      webViewRef.current?.setInteractive(true);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released or no capture
      }
    },
    [devtoolsDragCursor],
  );

  useEffect(() => {
    if (!devtoolsOpen) {
      devtoolsDragCursor.end();
      devtoolsDragRef.current = null;
      webViewRef.current?.setInteractive(true);
    }
  }, [devtoolsDragCursor, devtoolsOpen]);

  return (
    <div ref={rootRef} className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-0.5 border-b border-border/50 px-1.5 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          aria-label={t("ui.back")}
          disabled={showNewTab}
          onClick={handleGoBack}
        >
          <ArrowLeft className="size-3.5" aria-hidden strokeWidth={1.75} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          aria-label={t("ui.forward")}
          disabled={showNewTab ? !lastVisitedUrl : !canGoForward}
          onClick={handleGoForward}
        >
          <ArrowRight className="size-3.5" aria-hidden strokeWidth={1.75} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          aria-label={t("ui.reload")}
          disabled={showNewTab}
          onClick={handleReload}
        >
          <RefreshCw className="size-3.5" aria-hidden strokeWidth={1.75} />
        </Button>
        <Input
          value={addressDraft}
          aria-label={t("ui.addressBar")}
          placeholder={t("ui.addressBarPlaceholder")}
          className={cn(
            "h-7 min-w-0 flex-1 border-0 bg-transparent px-2 text-xs shadow-none",
            "focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent",
          )}
          onChange={(event) => setAddressDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submitAddress();
            }
          }}
        />
        {!showNewTab ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={cn("size-7 shrink-0", isPickerActive && "bg-accent text-accent-foreground")}
            aria-label={t("ui.pickerToggle")}
            aria-pressed={isPickerActive}
            onClick={() => setIsPickerActive((value) => !value)}
          >
            <PenTool className="size-3.5" aria-hidden strokeWidth={1.75} />
          </Button>
        ) : null}
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {showNewTab ? (
          <BrowserNewTabPage page={page} onNavigate={navigateTo} />
        ) : (
          <div
            ref={pageSlotRef}
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
              useTranslucency ? "bg-background/80" : "bg-background",
              isPickerActive && "cursor-crosshair",
            )}
          >
            <div ref={pageRegionRef} className="min-h-0 min-w-0 flex-1" />
            {devtoolsOpen ? (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t("ui.resizeDevtoolsWidth")}
                  className={cn(
                    "group relative z-20 w-1 shrink-0 touch-none select-none",
                    "before:absolute before:inset-y-0 before:-left-1 before:w-3 before:content-['']",
                  )}
                  style={{
                    cursor: resizeCursor(
                      devtoolsWidthPx,
                      DEVTOOLS_MIN_WIDTH_PX,
                      maxDevtoolsWidthPx,
                      "left",
                    ),
                  }}
                  onPointerDown={onDevtoolsResizePointerDown}
                  onPointerMove={onDevtoolsResizePointerMove}
                  onPointerUp={endDevtoolsResize}
                  onPointerCancel={endDevtoolsResize}
                >
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 w-px bg-border/40 transition-colors group-hover:bg-border/55"
                    aria-hidden
                  />
                </div>
                <div
                  ref={devtoolsRegionRef}
                  className="min-h-0 shrink-0"
                  style={{ width: devtoolsWidthPx }}
                />
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
