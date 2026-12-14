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
] as const;

export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: AppLocale = "en-US";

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
