import { describe, expect, test } from "vitest";

import { buildActionPaletteItems, isLocaleOptionAction } from "@/lib/action-palette";

const LABELS: Record<string, string> = {
  "settings.langSystem": "System",
  "settings.langEnUS": "English",
  "settings.langZhHansCN": "简体中文",
  "settings.langZhHantTW": "繁體中文",
  "settings.langJa": "日本語",
  "settings.langKo": "한국어",
  "settings.langDe": "Deutsch",
  "settings.langFr": "Français",
  "settings.langEs": "Español",
  "settings.langPtBR": "Português (Brasil)",
  "settings.langRu": "Русский",
  "settings.langAr": "العربية",
};

const t = (key: string) => LABELS[key] ?? key;

describe("action palette locale options", () => {
  test("includes Arabic locale option and matches English alias, code, and endonym queries", () => {
    const allLocales = buildActionPaletteItems("", t, "locale").filter(isLocaleOptionAction);
    const arOption = allLocales.find((item) => item.value === "ar");
    expect(arOption).toEqual({
      id: "action:locale:ar",
      kind: "locale-option",
      value: "ar",
      labelKey: "settings.langAr",
    });

    for (const query of ["Arabic", "arabic", "ar", "العربية"]) {
      const matches = buildActionPaletteItems(query, t, "locale").filter(isLocaleOptionAction);
      expect(matches.some((item) => item.value === "ar")).toBe(true);
    }
  });
});
