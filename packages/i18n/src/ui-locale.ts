export const SYSTEM_LANGUAGE = "system" as const;
/** Used when the OS locale is unsupported, and as i18next `fallbackLng`. */
export const FALLBACK_LANGUAGE = "en-US" as const;

export const VALID_LANGUAGES = [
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

export type ValidLanguage = (typeof VALID_LANGUAGES)[number];
export type LanguagePreference = typeof SYSTEM_LANGUAGE | ValidLanguage;
export type TextDirection = "ltr" | "rtl";

/** Canonical BCP 47 primary language subtags written right-to-left. */
export const RTL_LANGUAGE_SUBTAGS = [
  "ar",
  "he",
  "iw",
  "fa",
  "ur",
  "ps",
  "sd",
  "ug",
  "yi",
  "dv",
  "ckb",
  "syr",
  "nqo",
] as const;

/** Canonical BCP 47 script subtags written right-to-left (e.g. `az-Arab`, `ku-Arab`). */
export const RTL_SCRIPT_SUBTAGS = ["Arab", "Hebr", "Syrc", "Thaa", "Nkoo", "Adlm"] as const;

const RTL_LANGUAGE_SUBTAG_SET: ReadonlySet<string> = new Set(RTL_LANGUAGE_SUBTAGS);
const RTL_SCRIPT_SUBTAG_SET: ReadonlySet<string> = new Set(
  RTL_SCRIPT_SUBTAGS.map((script) => script.toLowerCase()),
);

export const LOCALE_DIRECTION: Readonly<Record<ValidLanguage, TextDirection>> = {
  "en-US": "ltr",
  "zh-Hans-CN": "ltr",
  "zh-Hant-TW": "ltr",
  ja: "ltr",
  ko: "ltr",
  de: "ltr",
  fr: "ltr",
  es: "ltr",
  "pt-BR": "ltr",
  ru: "ltr",
  ar: "rtl",
};

/**
 * Returns whether a BCP 47 / POSIX locale tag uses a right-to-left writing system.
 * Respects explicit BCP 47 4-letter script subtags (e.g. `az-Arab` → RTL, `ar-Latn` → LTR)
 * and falls back to the primary language subtag when no script is specified.
 */
export function isRtlLocale(locale: string | null | undefined): boolean {
  if (typeof locale !== "string") {
    return false;
  }
  const normalized = locale.trim().split(/[@.]/u)[0]?.replace(/_/g, "-").toLowerCase();
  if (!normalized) {
    return false;
  }
  const subtags = normalized.split("-");
  const primary = subtags[0];
  if (!primary || !/^[a-z]{2,3}$/u.test(primary)) {
    return false;
  }
  for (let index = 1; index < subtags.length; index += 1) {
    const subtag = subtags[index]!;
    // Stop before BCP 47 extension / private-use singletons (`-u-`, `-t-`, `-x-`, etc.).
    if (subtag.length === 1) {
      break;
    }
    if (/^[a-z]{4}$/u.test(subtag)) {
      return RTL_SCRIPT_SUBTAG_SET.has(subtag);
    }
  }
  return RTL_LANGUAGE_SUBTAG_SET.has(primary);
}

/** Resolves the base UI text direction (`"ltr"` or `"rtl"`) for any locale tag. */
export function getLocaleDirection(locale: string | null | undefined): TextDirection {
  return isRtlLocale(locale) ? "rtl" : "ltr";
}

export const LANGUAGE_PREFERENCE_OPTIONS: readonly LanguagePreference[] = [
  SYSTEM_LANGUAGE,
  ...VALID_LANGUAGES,
];

export const LOCALE_LABEL_KEYS: Record<LanguagePreference, string> = {
  system: "settings.langSystem",
  "en-US": "settings.langEnUS",
  "zh-Hans-CN": "settings.langZhHansCN",
  "zh-Hant-TW": "settings.langZhHantTW",
  ja: "settings.langJa",
  ko: "settings.langKo",
  de: "settings.langDe",
  fr: "settings.langFr",
  es: "settings.langEs",
  "pt-BR": "settings.langPtBR",
  ru: "settings.langRu",
  ar: "settings.langAr",
};

export function isValidLanguage(v: string): v is ValidLanguage {
  return VALID_LANGUAGES.includes(v as ValidLanguage);
}

export function isLanguagePreference(v: string): v is LanguagePreference {
  return v === SYSTEM_LANGUAGE || isValidLanguage(v);
}

export function matchLocaleTag(tag: string): ValidLanguage | undefined {
  const normalized = tag.trim().replace(/_/g, "-");
  if (!normalized) {
    return undefined;
  }
  if (isValidLanguage(normalized)) {
    return normalized;
  }

  const lower = normalized.toLowerCase();
  const exact = VALID_LANGUAGES.find((lang) => lang.toLowerCase() === lower);
  if (exact) {
    return exact;
  }
  if (
    lower.startsWith("zh-hant") ||
    lower.startsWith("zh-tw") ||
    lower.startsWith("zh-hk") ||
    lower.startsWith("zh-mo")
  ) {
    return "zh-Hant-TW";
  }
  if (lower.startsWith("zh")) {
    return "zh-Hans-CN";
  }
  if (lower === "en" || lower.startsWith("en-")) {
    return "en-US";
  }
  if (lower === "pt" || lower.startsWith("pt-")) {
    return "pt-BR";
  }

  const primary = lower.split("-")[0];
  if (primary && isValidLanguage(primary)) {
    return primary;
  }
  return undefined;
}

type NavigatorLanguageTags = {
  language?: string;
  languages?: readonly string[];
};

export function collectDefaultLanguageTags(): string[] {
  const tags: string[] = [];
  const navigatorLike = (globalThis as { navigator?: NavigatorLanguageTags }).navigator;
  if (navigatorLike) {
    if (Array.isArray(navigatorLike.languages)) {
      tags.push(...navigatorLike.languages);
    }
    if (typeof navigatorLike.language === "string" && navigatorLike.language) {
      tags.push(navigatorLike.language);
    }
  }
  if (typeof process !== "undefined" && process.env) {
    for (const key of ["LC_ALL", "LC_MESSAGES", "LANG"] as const) {
      const value = process.env[key];
      if (typeof value === "string" && value.trim()) {
        const tag = value.trim().split(".")[0]?.replace(/_/g, "-");
        if (tag) {
          tags.push(tag);
        }
      }
    }
  }
  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    if (intlLocale) {
      tags.push(intlLocale);
    }
  } catch {
    // Intl may be unavailable in some test/host shims
  }
  return tags;
}

export function detectSystemLanguage(tags?: readonly string[]): ValidLanguage {
  const candidates = tags ?? collectDefaultLanguageTags();
  for (const tag of candidates) {
    const matched = matchLocaleTag(tag);
    if (matched) {
      return matched;
    }
  }
  return FALLBACK_LANGUAGE;
}

/** Resolves a stored UI-language preference to an installed locale pack. */
export function resolveUiLocalePreference(
  preference: string | undefined,
  tags?: readonly string[],
): ValidLanguage {
  if (preference && isValidLanguage(preference)) {
    return preference;
  }
  return detectSystemLanguage(tags);
}
