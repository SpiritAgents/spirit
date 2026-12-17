import { describe, expect, it } from "vitest";

import {
  getLocaleDirection,
  isRtlLocale,
  LOCALE_DIRECTION,
  matchLocaleTag,
  resolveUiLocalePreference,
  SYSTEM_LANGUAGE,
  VALID_LANGUAGES,
} from "./ui-locale.js";

describe("locale direction metadata and helpers", () => {
  it("resolves all installed locales consistently between LOCALE_DIRECTION and getLocaleDirection", () => {
    for (const locale of VALID_LANGUAGES) {
      expect(LOCALE_DIRECTION[locale]).toBe(getLocaleDirection(locale));
    }
  });

  it("recognizes regional and POSIX variants of RTL languages", () => {
    for (const tag of [
      "ar_AE",
      "AR-MA",
      "ar_SA.UTF-8",
      "he_IL.UTF-8",
      "iw-IL",
      "ckb-IQ",
      "  ar-SA  ",
    ]) {
      expect(isRtlLocale(tag), `expected ${tag} to be RTL`).toBe(true);
    }
  });

  it("identifies explicit RTL script subtags and respects explicit LTR script overrides", () => {
    expect(isRtlLocale("az-Arab")).toBe(true);
    expect(isRtlLocale("pa-Arab-PK")).toBe(true);
    expect(isRtlLocale("ar-Latn-EG")).toBe(false);
    expect(isRtlLocale("ug-Cyrl")).toBe(false);
  });

  it("ignores BCP 47 extension singletons and returns LTR for LTR, empty, or malformed inputs", () => {
    for (const tag of [
      "en-US",
      "zh-Hans-CN",
      "es-419",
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
    }
  });

  it("maps OS tags to installed packs and gives a stored preference priority", () => {
    expect(matchLocaleTag("en-GB")).toBe("en-US");
    expect(matchLocaleTag("zh_CN")).toBe("zh-Hans-CN");
    expect(matchLocaleTag("zh-HK")).toBe("zh-Hant-TW");
    expect(matchLocaleTag("pt")).toBe("pt-BR");
    expect(matchLocaleTag("ar-SA")).toBe("ar");
    expect(matchLocaleTag("zz-ZZ")).toBeUndefined();
    expect(resolveUiLocalePreference(undefined, ["de-DE"])).toBe("de");
    expect(resolveUiLocalePreference("ar", ["en-US"])).toBe("ar");
    expect(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ru-RU"])).toBe("ru");
    expect(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ar-SA"])).toBe("ar");
  });
});
