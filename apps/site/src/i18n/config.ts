export const SUPPORTED_LOCALES = [
  "en-US",
  "zh-Hans-CN",
  "zh-Hant-TW",
  "ja",
  "ko",
  "de",
  "fr",
  "es",
  "pt-BR",
  "ru",
  "ar",
] as const;

export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export type TextDirection = "ltr" | "rtl";

export const DEFAULT_LOCALE: AppLocale = "en-US";

/** BCP 47 primary language subtags whose default script is right-to-left. */
const RTL_LANGUAGE_SUBTAGS = new Set([
  "ar",
  "ckb",
  "dv",
  "fa",
  "he",
  "iw",
  "nqo",
  "ps",
  "sd",
  "syr",
  "ug",
  "ur",
  "yi",
]);

/** BCP 47 script subtags written right-to-left (normalized lowercase). */
const RTL_SCRIPT_SUBTAGS = new Set(["adlm", "arab", "hebr", "nkoo", "syrc", "thaa"]);

/**
 * Returns whether a BCP 47 / POSIX locale tag uses a right-to-left writing system.
 * Respects explicit 4-letter script subtags (e.g. `az-Arab` -> RTL, `ar-Latn` -> LTR)
 * and falls back to the primary language subtag when no script is specified.
 */
export function isRtlLocale(locale: string | null | undefined): boolean {
  if (typeof locale !== "string") return false;
  const normalized = locale.trim().split(/[@.]/u)[0]?.replace(/_/g, "-").toLowerCase();
  if (!normalized) return false;
  const subtags = normalized.split("-");
  const primary = subtags[0];
  if (!primary || !/^[a-z]{2,3}$/u.test(primary)) return false;
  for (let index = 1; index < subtags.length; index += 1) {
    const subtag = subtags[index];
    if (subtag.length === 1) break;
    if (/^[a-z]{4}$/u.test(subtag)) {
      return RTL_SCRIPT_SUBTAGS.has(subtag);
    }
  }
  return RTL_LANGUAGE_SUBTAGS.has(primary);
}

export function getLocaleDirection(locale: string | null | undefined): TextDirection {
  return isRtlLocale(locale) ? "rtl" : "ltr";
}

const OG_LOCALE: Record<AppLocale, string> = {
  "en-US": "en_US",
  "zh-Hans-CN": "zh_CN",
  "zh-Hant-TW": "zh_TW",
  ja: "ja_JP",
  ko: "ko_KR",
  de: "de_DE",
  fr: "fr_FR",
  es: "es_ES",
  "pt-BR": "pt_BR",
  ru: "ru_RU",
  ar: "ar_AR",
};

const LOCALE_LABELS: Record<AppLocale, string> = {
  "en-US": "English (United States)",
  "zh-Hans-CN": "简体中文（中国）",
  "zh-Hant-TW": "繁體中文（台灣）",
  ja: "日本語",
  ko: "한국어",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  "pt-BR": "Português (Brasil)",
  ru: "Русский",
  ar: "العربية",
};

export function isSupportedLocale(value: string | null | undefined): value is AppLocale {
  return SUPPORTED_LOCALES.some((locale) => locale === value);
}

export function getOgLocale(locale: AppLocale): string {
  return OG_LOCALE[locale];
}

export function getLocaleLabel(locale: AppLocale): string {
  return LOCALE_LABELS[locale];
}

function matchLanguageTag(tag: string): AppLocale | null {
  const normalized = tag.trim().replace(/_/g, "-").toLowerCase();
  if (
    normalized.startsWith("zh-hant") ||
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk") ||
    normalized.startsWith("zh-mo")
  ) {
    return "zh-Hant-TW";
  }
  if (normalized.startsWith("zh")) {
    return "zh-Hans-CN";
  }
  if (normalized.startsWith("pt")) {
    return "pt-BR";
  }
  if (normalized.startsWith("ja")) return "ja";
  if (normalized.startsWith("ko")) return "ko";
  if (normalized.startsWith("de")) return "de";
  if (normalized.startsWith("fr")) return "fr";
  if (normalized.startsWith("es")) return "es";
  if (normalized.startsWith("ru")) return "ru";
  if (normalized.startsWith("ar")) return "ar";
  if (normalized.startsWith("en")) return "en-US";
  return null;
}

export function matchLocaleFromLanguageTag(tag: string): AppLocale {
  return matchLanguageTag(tag) ?? DEFAULT_LOCALE;
}

export function getLocalePath(locale: AppLocale, suffix = ""): string {
  if (!suffix) {
    return `/${locale}`;
  }

  if (suffix.startsWith("/") || suffix.startsWith("?") || suffix.startsWith("#")) {
    return `/${locale}${suffix}`;
  }

  return `/${locale}/${suffix}`;
}

export function switchLocalePath(
  pathname: string,
  nextLocale: AppLocale,
  search = "",
  hash = "",
): string {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const [, firstSegment = "", ...restSegments] = normalizedPath.split("/");
  const restPath = restSegments.filter((segment) => segment.length > 0).join("/");

  const nextPathname = isSupportedLocale(firstSegment)
    ? getLocalePath(nextLocale, restPath)
    : getLocalePath(nextLocale, normalizedPath === "/" ? "" : normalizedPath);

  return `${nextPathname}${search}${hash}`;
}
