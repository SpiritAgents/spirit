import { useCallback, useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { EXTENSION_PAGE_CONTEXT, type ExtensionPageIdentity } from "@/lib/extension-page-frame";
import { getSharedHostThemeSnapshot, subscribeHostThemeChanges } from "@/lib/extension-view-tokens";
import { getLocaleDirection, registerLocaleFrameSync } from "@/lib/i18n";

/** Keep all sandboxed surfaces in sync with the same document tokens and locale. */
export function useExtensionPageContext(
  frame: RefObject<HTMLIFrameElement | null>,
  identity: ExtensionPageIdentity | null,
  context: Record<string, unknown>,
  useTranslucency?: boolean,
  attempt = 0,
  visible = true,
) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const lastSync = useRef<{ attempt: number; signature: string } | undefined>(undefined);
  const wasVisibleRef = useRef(visible);

  const sendContext = useCallback(
    (locale = language, force = false) => {
      const target = frame.current?.contentWindow;
      if (!target || !identity) return;
      const themeSnapshot = getSharedHostThemeSnapshot();
      const payload = {
        type: EXTENSION_PAGE_CONTEXT,
        ...identity,
        ...context,
        locale,
        dir: getLocaleDirection(locale),
        theme: {
          htmlClassName: themeSnapshot.htmlClassName,
          htmlStyle: themeSnapshot.htmlStyle,
          cssText: themeSnapshot.cssText,
          useTranslucency,
        },
      };
      const signature = JSON.stringify(payload);
      if (
        force ||
        attempt !== lastSync.current?.attempt ||
        signature !== lastSync.current.signature
      ) {
        lastSync.current = { attempt, signature };
        target.postMessage(payload, "*");
      }
    },
    [frame, identity, context, language, useTranslucency, attempt],
  );

  // A cached page can request context before the host listener attaches. Avoid
  // duplicating the synchronous locale update on the following React render, and
  // skip pushing background updates to hidden frames until they become visible again.
  useEffect(() => {
    if (visible) {
      wasVisibleRef.current = true;
      sendContext(undefined, false);
      return;
    }
    if (wasVisibleRef.current) {
      wasVisibleRef.current = false;
      sendContext(undefined, false);
    }
  }, [sendContext, visible]);

  const refresh = useEffectEvent((locale?: string) => sendContext(locale, false));
  const observeActive = identity !== null && visible;
  useEffect(() => {
    if (!observeActive) return;
    const unregisterLocale = registerLocaleFrameSync((locale) => refresh(locale));
    const unregisterTheme = subscribeHostThemeChanges(() => refresh());
    return () => {
      unregisterTheme();
      unregisterLocale();
    };
  }, [observeActive]);

  return sendContext;
}
