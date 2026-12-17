import enUS from "./locales/en-US.json" with { type: "json" };
import type { ValidLanguage } from "./ui-locale.js";

export type TranslationResource = Record<string, unknown>;

export const defaultResources = {
  "en-US": { translation: enUS },
} as const;

type LocaleLoader = () => Promise<{ default: TranslationResource }>;

// Node loads native JSON. Vite serves each locale as a JavaScript module, which
// Chromium rejects if the dynamic import still requests a JSON MIME type.
const localeImportOptions =
  typeof document === "undefined" ? { with: { type: "json" } } : undefined;

const LOCALE_LOADERS: Readonly<Record<Exclude<ValidLanguage, "en-US">, LocaleLoader>> = {
  "zh-Hans-CN": () => import("./locales/zh-Hans-CN.json", localeImportOptions),
  "zh-Hant-TW": () => import("./locales/zh-Hant-TW.json", localeImportOptions),
  ja: () => import("./locales/ja.json", localeImportOptions),
  ko: () => import("./locales/ko.json", localeImportOptions),
  de: () => import("./locales/de.json", localeImportOptions),
  fr: () => import("./locales/fr.json", localeImportOptions),
  es: () => import("./locales/es.json", localeImportOptions),
  "pt-BR": () => import("./locales/pt-BR.json", localeImportOptions),
  ru: () => import("./locales/ru.json", localeImportOptions),
  ar: () => import("./locales/ar.json", localeImportOptions),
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
