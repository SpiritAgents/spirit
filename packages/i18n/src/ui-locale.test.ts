import { describe, expect, it } from "vitest";

import {
  getLocaleDirection,
  isRtlLocale,
  LOCALE_DIRECTION,
  matchLocaleTag,
  resolveUiLocalePreference,
  RTL_LANGUAGE_SUBTAGS,
  RTL_SCRIPT_SUBTAGS,
  SYSTEM_LANGUAGE,
  VALID_LANGUAGES,
} from "./ui-locale.js";

describe("locale direction metadata and helpers", () => {
  it("resolves all installed locales consistently between LOCALE_DIRECTION and getLocaleDirection", () => {
    for (const locale of VALID_LANGUAGES) {
      expect(LOCALE_DIRECTION[locale]).toBe(getLocaleDirection(locale));
      expect(isRtlLocale(locale)).toBe(LOCALE_DIRECTION[locale] === "rtl");
    }
  });

  it("identifies all canonical RTL language subtags and regional/POSIX variants", () => {
    for (const subtag of RTL_LANGUAGE_SUBTAGS) {
      expect(isRtlLocale(subtag), `expected ${subtag} to be RTL`).toBe(true);
      expect(getLocaleDirection(subtag)).toBe("rtl");
    }

    for (const tag of [
      "ar-SA",
      "ar-EG",
      "ar_AE",
      "AR-MA",
      "ar_SA.UTF-8",
      "he-IL",
      "he_IL.UTF-8",
      "iw-IL",
      "fa-IR",
      "fa_AF",
      "ur-PK",
      "ur-IN",
      "ps-AF",
      "sd-PK",
      "ug-CN",
      "yi-001",
      "dv-MV",
      "ckb-IQ",
      "syr-SY",
      "nqo-GN",
      "  ar-SA  ",
    ]) {
      expect(isRtlLocale(tag), `expected ${tag} to be RTL`).toBe(true);
      expect(getLocaleDirection(tag)).toBe("rtl");
    }
  });

  it("identifies explicit RTL script subtags and respects explicit LTR script overrides", () => {
    for (const script of RTL_SCRIPT_SUBTAGS) {
      expect(isRtlLocale(`az-${script}`), `expected az-${script} to be RTL`).toBe(true);
      expect(isRtlLocale(`ku-${script}-IQ`), `expected ku-${script}-IQ to be RTL`).toBe(true);
      expect(getLocaleDirection(`pa-${script}-PK`)).toBe("rtl");
    }

    // Explicit non-RTL scripts override RTL primary language subtags.
    expect(isRtlLocale("ar-Latn")).toBe(false);
    expect(isRtlLocale("ar-Latn-EG")).toBe(false);
    expect(isRtlLocale("ug-Cyrl")).toBe(false);
    expect(isRtlLocale("he-Latn-IL")).toBe(false);
    expect(getLocaleDirection("ar-Latn")).toBe("ltr");
  });

  it("ignores BCP 47 extension singletons and returns LTR for LTR, empty, or malformed inputs", () => {
    for (const tag of [
      "en-US",
      "zh-Hans-CN",
      "zh-Hant-TW",
      "ja-JP",
      "ko-KR",
      "de-DE",
      "fr-CA",
      "es-419",
      "pt-BR",
      "ru-RU",
      "en-u-ca-arab",
      "en-x-arab",
      SYSTEM_LANGUAGE,
      "",
      "   ",
      "-ar",
      "123",
      "arabic",
      null,
      undefined,
    ]) {
      expect(isRtlLocale(tag), `expected ${String(tag)} to be LTR`).toBe(false);
      expect(getLocaleDirection(tag)).toBe("ltr");
    }
  });

  it("keeps matchLocaleTag and resolveUiLocalePreference behavior intact for LTR and RTL locales", () => {
    expect(LOCALE_DIRECTION.ar).toBe("rtl");
    expect(matchLocaleTag("en-GB")).toBe("en-US");
    expect(matchLocaleTag("zh_CN")).toBe("zh-Hans-CN");
    expect(matchLocaleTag("zh-HK")).toBe("zh-Hant-TW");
    expect(matchLocaleTag("pt")).toBe("pt-BR");
    expect(matchLocaleTag("ar")).toBe("ar");
    expect(matchLocaleTag("ar-SA")).toBe("ar");
    expect(matchLocaleTag("ar-EG")).toBe("ar");
    expect(resolveUiLocalePreference("ja", ["en-US"])).toBe("ja");
    expect(resolveUiLocalePreference("ar", ["en-US"])).toBe("ar");
    expect(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ru-RU"])).toBe("ru");
    expect(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ar-SA"])).toBe("ar");
    expect(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ar-EG"])).toBe("ar");
  });
});
