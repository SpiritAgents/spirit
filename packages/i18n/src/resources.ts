import enUS from "./locales/en-US.json" with { type: "json" };
import type { ValidLanguage } from "./ui-locale.js";

export type TranslationResource = Record<string, unknown>;

export const defaultResources = {
  "en-US": { translation: enUS },
} as const;

type LocaleLoader = () => Promise<{ default: TranslationResource }>;

const LOCALE_LOADERS: Readonly<Record<Exclude<ValidLanguage, "en-US">, LocaleLoader>> = {
  "zh-Hans-CN": () => import("./locales/zh-Hans-CN.json", { with: { type: "json" } }),
  "zh-Hant-TW": () => import("./locales/zh-Hant-TW.json", { with: { type: "json" } }),
  ja: () => import("./locales/ja.json", { with: { type: "json" } }),
  ko: () => import("./locales/ko.json", { with: { type: "json" } }),
  de: () => import("./locales/de.json", { with: { type: "json" } }),
  fr: () => import("./locales/fr.json", { with: { type: "json" } }),
  es: () => import("./locales/es.json", { with: { type: "json" } }),
  "pt-BR": () => import("./locales/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("./locales/ru.json", { with: { type: "json" } }),
  ar: () => import("./locales/ar.json", { with: { type: "json" } }),
};

const loadedLocaleCache = new Map<ValidLanguage, Promise<TranslationResource>>([
  ["en-US", Promise.resolve(enUS as TranslationResource)],
]);

/**
 * Load a locale's translation JSON on demand. `en-US` is bundled eagerly as the
 * fallback locale; all other locales are code-split into separate async chunks.
 */
export function loadLocaleResource(locale: ValidLanguage): Promise<TranslationResource> {
  const cached = loadedLocaleCache.get(locale);
  if (cached) {
    return cached;
  }
  const pending = LOCALE_LOADERS[locale as Exclude<ValidLanguage, "en-US">]()
    .then((mod) => mod.default)
    .catch((error) => {
      loadedLocaleCache.delete(locale);
      throw error;
    });
  loadedLocaleCache.set(locale, pending);
  return pending;
}
