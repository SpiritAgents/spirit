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
  type PickerScriptOutcome,
} from "../lib/browser-element-picker.js";
import { warnBrowserError } from "../lib/browser-errors.js";

const PICKER_CLEANUP_SCRIPT =
  "if(window.__spiritPickerCleanup){window.__spiritPickerCleanup();window.__spiritPickerCleanup=null;}";

function isPickedElement(outcome: unknown): outcome is PickerMarqueeResult {
  if (!outcome || typeof outcome !== "object") {
    return false;
  }
  const record = outcome as Partial<PickerMarqueeResult>;
  return (
    typeof record.tagName === "string" &&
    Boolean(record.tagName) &&
    typeof record.outerHTML === "string" &&
    Boolean(record.outerHTML)
  );
}

function isCancelledOutcome(outcome: unknown): boolean {
  return Boolean(
    outcome &&
    typeof outcome === "object" &&
    "cancelled" in outcome &&
    (outcome as { cancelled?: unknown }).cancelled === true,
  );
}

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
    let guestSettled = false;
    activePickerWebViewRef.current = wv;

    // Insert crosshair CSS concurrently with the event-driven picker script; the script
    // returns a Promise that resolves once the user picks an element or cancels.
    void wv
      .insertCss(PICKER_INJECT_CSS)
      .then((key) => {
        if (cancelled) {
          if (typeof key === "string" && key) {
            void wv.removeCss(key).catch((error: unknown) => {
              warnBrowserError("picker remove cancelled CSS", error);
            });
          }
          return;
        }
        cssKey = typeof key === "string" ? key : undefined;
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          warnBrowserError("picker inject CSS", error);
        }
      });

    void (async () => {
      try {
        const outcome = (await wv.executeScript(buildPickerInjectScript())) as PickerScriptOutcome;
        if (cancelled) {
          // If the picker script resolved late without guest cleanup (e.g. a queued inject
          // finished after host cancel), run cleanup once more unless another session owns wv.
          if (outcome !== null && activePickerWebViewRef.current !== wv) {
            void wv.executeScript(PICKER_CLEANUP_SCRIPT).catch((error: unknown) => {
              warnBrowserError("picker cleanup cancelled script", error);
            });
          }
          return;
        }

        if (outcome === null || isCancelledOutcome(outcome)) {
          guestSettled = true;
          onExitPicker();
          return;
        }

        if (isPickedElement(outcome)) {
          guestSettled = true;
          try {
            const screenshotDataUrl = await wv.capture({
              x: outcome.x,
              y: outcome.y,
              width: Math.max(outcome.width, 1),
              height: Math.max(outcome.height, 1),
            });
            if (!cancelled) {
              await attachPickedElement(outcome, screenshotDataUrl);
            }
          } catch (error) {
            warnBrowserError("picker capture or attach", error);
          }
          if (!cancelled) {
            onExitPicker();
          }
        }
      } catch (error) {
        if (!cancelled) {
          warnBrowserError("picker inject", error);
          guestSettled = true;
          onExitPicker();
        }
      }
    })();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onExitPicker();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      cancelled = true;
      if (activePickerWebViewRef.current === wv) {
        activePickerWebViewRef.current = null;
      }
      window.removeEventListener("keydown", handleKeyDown, true);
      if (!guestSettled) {
        void wv.executeScript(PICKER_CLEANUP_SCRIPT).catch((error: unknown) => {
          warnBrowserError("picker cleanup script", error);
        });
      }
      if (cssKey) {
        void wv.removeCss(cssKey).catch((error: unknown) => {
          warnBrowserError("picker remove CSS", error);
        });
      }
    };
  }, [isPickerActive, showNewTab, visible, webViewReady, webViewRef]);

  return { isPickerActive, togglePicker, exitPicker };
}
