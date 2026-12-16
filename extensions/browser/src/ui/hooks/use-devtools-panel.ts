import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopWebViewPageApi,
} from "@spiritagent/extension-sdk";
import { warnBrowserError } from "../lib/browser-errors.js";

export const DEVTOOLS_SPLITTER_WIDTH_PX = 4;
export const DEVTOOLS_MIN_WIDTH_PX = 200;
export const DEFAULT_DEVTOOLS_WIDTH_PX = 320;
export const DEVTOOLS_WIDTH_SETTING_KEY = "devtools-width";

export function clampDevtoolsWidthPx(totalWidth: number, widthPx: number): number {
  const maxDevtools = Math.max(
    DEVTOOLS_MIN_WIDTH_PX,
    totalWidth - DEVTOOLS_MIN_WIDTH_PX - DEVTOOLS_SPLITTER_WIDTH_PX,
  );
  return Math.max(DEVTOOLS_MIN_WIDTH_PX, Math.min(maxDevtools, Math.round(widthPx)));
}

export interface UseDevtoolsPanelOptions {
  initialDevtoolsWidth?: number;
  dir?: "ltr" | "rtl";
  showNewTab: boolean;
  visible: boolean;
  webViewReady: boolean;
  page: Pick<SpiritDesktopTabPageApi, "request">;
  webViewRef: RefObject<SpiritDesktopWebViewPageApi | null>;
  pageSlotRef: RefObject<HTMLDivElement | null>;
  devtoolsRegionRef: RefObject<HTMLDivElement | null>;
}

export function useDevtoolsPanel({
  initialDevtoolsWidth,
  dir = "ltr",
  showNewTab,
  visible,
  webViewReady,
  page,
  webViewRef,
  pageSlotRef,
  devtoolsRegionRef,
}: UseDevtoolsPanelOptions) {
  const [devtoolsOpen, setDevtoolsOpen] = useState(false);
  const [devtoolsWidthPx, setDevtoolsWidthPx] = useState<number>(() =>
    typeof initialDevtoolsWidth === "number" &&
    Number.isFinite(initialDevtoolsWidth) &&
    initialDevtoolsWidth >= DEVTOOLS_MIN_WIDTH_PX
      ? Math.round(initialDevtoolsWidth)
      : DEFAULT_DEVTOOLS_WIDTH_PX,
  );
  const [pageSlotWidthPx, setPageSlotWidthPx] = useState(0);

  if (showNewTab && devtoolsOpen) {
    setDevtoolsOpen(false);
  }

  const devtoolsDragCursor = useDragResizeCursor();
  const devtoolsDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const activeDevtoolsWebViewRef = useRef<SpiritDesktopWebViewPageApi | null>(null);

  const persistDevtoolsWidth = useCallback(
    (widthPx: number) => {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        void page
          .request("setLayout", { [DEVTOOLS_WIDTH_SETTING_KEY]: Math.round(widthPx) })
          .catch((error: unknown) => {
            warnBrowserError("persist DevTools width", error);
          });
      }, 150);
    },
    [page],
  );

  useEffect(() => () => window.clearTimeout(saveTimerRef.current), []);

  const toggleDevtools = useCallback(() => {
    setDevtoolsOpen((open) => !open);
  }, []);

  // Subscribe to DevTools toggle shortcuts triggered inside the native WebView.
  useEffect(() => {
    const wv = webViewRef.current;
    if (!webViewReady || !wv) {
      return;
    }
    return wv.onDevToolsToggle(toggleDevtools);
  }, [toggleDevtools, webViewReady, webViewRef]);

  const resetDevtoolsDrag = useEffectEvent(() => {
    if (!devtoolsDragRef.current) {
      return;
    }
    devtoolsDragCursor.end();
    devtoolsDragRef.current = null;
    webViewRef.current?.setInteractive(true);
  });

  useEffect(() => {
    if (!devtoolsOpen) {
      resetDevtoolsDrag();
    }
  }, [devtoolsOpen]);

  // Manage embedded DevTools lifecycle.
  useEffect(() => {
    const wv = webViewRef.current;
    const devtoolsEl = devtoolsRegionRef.current;
    if (!devtoolsOpen || !webViewReady || !wv || !devtoolsEl) {
      return;
    }

    let cancelled = false;
    activeDevtoolsWebViewRef.current = wv;
    void wv.openDevTools(devtoolsEl).then(
      () => {
        if (cancelled && activeDevtoolsWebViewRef.current !== wv) {
          void wv.closeDevTools().catch((error: unknown) => {
            warnBrowserError("close cancelled DevTools", error);
          });
        }
      },
      (error: unknown) => {
        warnBrowserError("open DevTools", error);
        if (!cancelled) {
          setDevtoolsOpen(false);
        }
      },
    );

    return () => {
      cancelled = true;
      if (activeDevtoolsWebViewRef.current === wv) {
        activeDevtoolsWebViewRef.current = null;
      }
      resetDevtoolsDrag();
      void wv.closeDevTools().catch((error: unknown) => {
        warnBrowserError("close DevTools", error);
      });
    };
  }, [devtoolsOpen, devtoolsRegionRef, webViewReady, webViewRef]);

  const clampWidthToSlot = useEffectEvent((slot: HTMLDivElement) => {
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
  });

  // Clamp DevTools width when container resizes.
  useEffect(() => {
    const slot = pageSlotRef.current;
    if (!slot || !devtoolsOpen) {
      return;
    }

    const handleResize = () => clampWidthToSlot(slot);
    const observer = new ResizeObserver(handleResize);
    observer.observe(slot);
    handleResize();

    return () => observer.disconnect();
  }, [devtoolsOpen, pageSlotRef]);

  // F12 shortcut when focus is inside the iframe chrome (address bar, buttons, etc.).
  useEffect(() => {
    if (!visible || showNewTab) {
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
  }, [showNewTab, toggleDevtools, visible]);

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
    [pageSlotRef, persistDevtoolsWidth],
  );

  const maxDevtoolsWidthPx = Math.max(
    DEVTOOLS_MIN_WIDTH_PX,
    pageSlotWidthPx - DEVTOOLS_MIN_WIDTH_PX - DEVTOOLS_SPLITTER_WIDTH_PX,
  );

  const growDirection = dir === "rtl" ? ("right" as const) : ("left" as const);

  const onResizePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      devtoolsDragRef.current = { startX: event.clientX, startWidth: devtoolsWidthPx };
      webViewRef.current?.setInteractive(false);
      devtoolsDragCursor.start(
        resizeCursor(devtoolsWidthPx, DEVTOOLS_MIN_WIDTH_PX, maxDevtoolsWidthPx, growDirection),
      );
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [devtoolsDragCursor, devtoolsWidthPx, growDirection, maxDevtoolsWidthPx, webViewRef],
  );

  const onResizePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const drag = devtoolsDragRef.current;
      if (!drag) {
        return;
      }
      const delta = dir === "rtl" ? event.clientX - drag.startX : drag.startX - event.clientX;
      const next = applyDevtoolsWidth(drag.startWidth + delta);
      const totalWidth = pageSlotRef.current?.getBoundingClientRect().width ?? 0;
      const max = Math.max(
        DEVTOOLS_MIN_WIDTH_PX,
        totalWidth - DEVTOOLS_MIN_WIDTH_PX - DEVTOOLS_SPLITTER_WIDTH_PX,
      );
      devtoolsDragCursor.update(resizeCursor(next, DEVTOOLS_MIN_WIDTH_PX, max, growDirection));
    },
    [applyDevtoolsWidth, devtoolsDragCursor, dir, growDirection, pageSlotRef],
  );

  const onResizePointerEnd = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (devtoolsDragRef.current) {
        devtoolsDragCursor.end();
        devtoolsDragRef.current = null;
        webViewRef.current?.setInteractive(true);
      }
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [devtoolsDragCursor, webViewRef],
  );

  return {
    devtoolsOpen,
    devtoolsWidthPx,
    maxDevtoolsWidthPx,
    resizeGrowDirection: growDirection,
    toggleDevtools,
    onResizePointerDown,
    onResizePointerMove,
    onResizePointerEnd,
  };
}
