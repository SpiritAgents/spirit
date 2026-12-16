import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { truncateOuterHtml } from "@spiritagent/ui/composer";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopWebViewPageApi,
} from "@spiritagent/extension-sdk";
import {
  buildPickerInjectScript,
  PICKER_INJECT_CSS,
  type PickerMarqueeResult,
} from "../lib/browser-element-picker.js";
import { warnBrowserError } from "../lib/browser-errors.js";

const PICKER_CLEANUP_SCRIPT =
  "if(window.__spiritPickerCleanup){window.__spiritPickerCleanup();window.__spiritPickerCleanup=null;}window.__spiritPickerDone=false;";

export interface UseElementPickerOptions {
  webViewRef: RefObject<SpiritDesktopWebViewPageApi | null>;
  page: Pick<SpiritDesktopTabPageApi, "addAttachment">;
  showNewTab: boolean;
  webViewReady: boolean;
  visible: boolean;
  pageUrl: string;
  navigationToken: number;
}

export function useElementPicker({
  webViewRef,
  page,
  showNewTab,
  webViewReady,
  visible,
  pageUrl,
  navigationToken,
}: UseElementPickerOptions) {
  const [isPickerActive, setIsPickerActive] = useState(false);
  const [lastNavigationToken, setLastNavigationToken] = useState(navigationToken);
  const activePickerWebViewRef = useRef<SpiritDesktopWebViewPageApi | null>(null);

  if (navigationToken !== lastNavigationToken) {
    setLastNavigationToken(navigationToken);
    if (isPickerActive) {
      setIsPickerActive(false);
    }
  } else if (showNewTab && isPickerActive) {
    setIsPickerActive(false);
  }

  const exitPicker = useCallback(() => {
    setIsPickerActive(false);
  }, []);

  const togglePicker = useCallback(() => {
    setIsPickerActive((active) => !active);
  }, []);

  const attachPickedElement = useEffectEvent(
    (result: PickerMarqueeResult, screenshotDataUrl: string) =>
      page.addAttachment({
        kind: "browserElement",
        tagName: result.tagName.toLowerCase(),
        outerHtml: truncateOuterHtml(result.outerHTML),
        screenshotDataUrl,
        pageUrl,
      }),
  );

  const onExitPicker = useEffectEvent(() => {
    exitPicker();
  });

  useEffect(() => {
    const wv = webViewRef.current;
    if (!isPickerActive || showNewTab || !webViewReady || !wv || !visible) {
      return;
    }

    let cssKey: string | undefined;
    let cancelled = false;
    let frameId = 0;
    let syncInFlight = false;
    activePickerWebViewRef.current = wv;

    void (async () => {
      try {
        await wv.executeScript(buildPickerInjectScript());
        if (cancelled) {
          if (activePickerWebViewRef.current !== wv) {
            void wv.executeScript(PICKER_CLEANUP_SCRIPT).catch((error: unknown) => {
              warnBrowserError("picker cleanup cancelled script", error);
            });
          }
          return;
        }
        const key = await wv.insertCss(PICKER_INJECT_CSS);
        if (cancelled) {
          if (typeof key === "string" && key) {
            void wv.removeCss(key).catch((error: unknown) => {
              warnBrowserError("picker remove cancelled CSS", error);
            });
          }
          return;
        }
        cssKey = typeof key === "string" ? key : undefined;
      } catch (error) {
        warnBrowserError("picker inject", error);
      }
    })();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onExitPicker();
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
          if (done && !cancelled) {
            const result = (await wv.executeScript(
              "window.__spiritPickerResult",
            )) as PickerMarqueeResult | null;
            if (cancelled) {
              return;
            }
            await wv.executeScript(PICKER_CLEANUP_SCRIPT);
            if (result && result.tagName && result.outerHTML && !cancelled) {
              try {
                const screenshotDataUrl = await wv.capture({
                  x: result.x,
                  y: result.y,
                  width: Math.max(result.width, 1),
                  height: Math.max(result.height, 1),
                });
                if (!cancelled) {
                  await attachPickedElement(result, screenshotDataUrl);
                }
              } catch (error) {
                warnBrowserError("picker capture or attach", error);
              }
              if (!cancelled) {
                onExitPicker();
              }
            }
          }
        } catch (error) {
          warnBrowserError("picker tick", error);
        } finally {
          syncInFlight = false;
        }
      })();
    };

    frameId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (activePickerWebViewRef.current === wv) {
        activePickerWebViewRef.current = null;
      }
      cancelAnimationFrame(frameId);
      window.removeEventListener("keydown", handleKeyDown, true);
      void wv.executeScript(PICKER_CLEANUP_SCRIPT).catch((error: unknown) => {
        warnBrowserError("picker cleanup script", error);
      });
      if (cssKey) {
        void wv.removeCss(cssKey).catch((error: unknown) => {
          warnBrowserError("picker remove CSS", error);
        });
      }
    };
  }, [isPickerActive, showNewTab, visible, webViewReady, webViewRef]);

  return { isPickerActive, togglePicker, exitPicker };
}
