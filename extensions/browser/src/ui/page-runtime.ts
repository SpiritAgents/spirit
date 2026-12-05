import i18next from "i18next";
import { flushSync } from "react-dom";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-toolkit/desktop-ui";
import { resources } from "../locales.js";

export const bridge = (
  window as unknown as {
    spirit: {
      tab: SpiritDesktopTabPageApi;
      webViews: SpiritDesktopWebViewsPageApi;
    };
  }
).spirit;

export async function createPageI18n(locale: string) {
  const instance = i18next.createInstance();
  await instance.use(cjkSpacingPlugin).init({
    resources,
    lng: locale,
    fallbackLng: FALLBACK_LANGUAGE,
    interpolation: { escapeValue: false },
  });
  return instance;
}

export function subscribePageContext<TContext extends { locale: string }>(
  api: { onContextChange(listener: (context: TContext) => void): () => void },
  i18n: { language: string; changeLanguage(lng: string): Promise<unknown> },
  onContext: (context: TContext) => void,
): () => void {
  let registering = true;
  const unsubscribe = api.onContextChange((context) => {
    const apply = () => {
      onContext(context);
      if (i18n.language !== context.locale) {
        void i18n.changeLanguage(context.locale);
      }
    };
    if (registering) {
      apply();
      return;
    }
    try {
      flushSync(apply);
    } catch {
      apply();
    }
  });
  registering = false;
  return unsubscribe;
}
