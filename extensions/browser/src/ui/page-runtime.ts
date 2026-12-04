import i18next from "i18next";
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
