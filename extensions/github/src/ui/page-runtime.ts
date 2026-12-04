import i18next from "i18next";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { resources } from "../locales.js";
import type {
  SpiritDesktopTabPageApi,
  SpiritDesktopViewPageApi,
} from "@spiritagent/extension-toolkit/desktop-ui";
export const bridge = (
  window as unknown as { spirit: { tab: SpiritDesktopTabPageApi; view: SpiritDesktopViewPageApi } }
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
