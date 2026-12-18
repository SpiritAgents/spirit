import { useCallback, useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { EXTENSION_PAGE_CONTEXT, type ExtensionPageIdentity } from "@/lib/extension-page-frame";
import { collectHostDocumentChrome, collectHostThemeCssText } from "@/lib/extension-view-tokens";
import { getLocaleDirection, registerLocaleFrameSync } from "@/lib/i18n";

/** Keep all sandboxed surfaces in sync with the same document tokens and locale. */
export function useExtensionPageContext(
  frame: RefObject<HTMLIFrameElement | null>,
  identity: ExtensionPageIdentity | null,
  context: Record<string, unknown>,
  useTranslucency?: boolean,
  attempt = 0,
) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const lastSync = useRef<{ attempt: number; signature: string } | undefined>(undefined);
  const sendContext = useCallback(
    (locale = language, force = true) => {
      const target = frame.current?.contentWindow;
      if (!target || !identity) return;
      const payload = {
        type: EXTENSION_PAGE_CONTEXT,
        ...identity,
        ...context,
        locale,
        dir: getLocaleDirection(locale),
        theme: {
          ...collectHostDocumentChrome(),
          cssText: collectHostThemeCssText(),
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
  // duplicating the synchronous locale update on the following React render.
  useEffect(() => {
    sendContext(undefined, false);
  }, [sendContext]);

  const refresh = useEffectEvent((locale?: string) => sendContext(locale));
  const attached = identity !== null;
  useEffect(() => {
    if (!attached) return;
    const unregister = registerLocaleFrameSync((locale) => refresh(locale));
    const observer = new MutationObserver(() => refresh());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => {
      observer.disconnect();
      unregister();
    };
  }, [attached]);

  return sendContext;
}
