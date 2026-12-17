import i18next from "i18next";
import { expect, it } from "vitest";

import { resources } from "./all-resources.js";
import { VALID_LANGUAGES } from "./ui-locale.js";

function translationShape(bundle: Record<string, unknown>, prefix = ""): Record<string, string[]> {
  const shape: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(bundle)) {
    const key = prefix ? `${prefix}.${name}` : name;
    if (typeof value === "object" && value && !Array.isArray(value)) {
      Object.assign(shape, translationShape(value as Record<string, unknown>, key));
    } else if (typeof value === "string" && value.trim()) {
      // Singular and dual forms may express the count through inflection.
      shape[key] = [...value.matchAll(/\{\{([^}]+)\}\}/g)]
        .map((match) => match[1]!.trim())
        .filter((field) => field !== "count" || !/_(one|two)$/.test(key))
        .sort();
    }
  }
  return shape;
}

it("ships matching translation keys, interpolation fields and plural forms for each locale", async () => {
  expect(new Set(Object.keys(resources))).toEqual(new Set(VALID_LANGUAGES));
  const base = translationShape(resources["en-US"].translation);
  for (const locale of VALID_LANGUAGES) {
    if (locale === "en-US") continue;
    const expected = { ...base };
    if (locale === "ar" || locale === "ru") {
      const forms = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
      for (const [key, fields] of Object.entries(base)) {
        if (!key.endsWith("_other")) continue;
        for (const form of forms) {
          const variant = key.replace(/_other$/, `_${form}`);
          expected[variant] ??=
            form === "two" ? fields.filter((field) => field !== "count") : fields;
        }
      }
    }
    expect(translationShape(resources[locale].translation), locale).toEqual(expected);
  }

  // Russian uses the one form for counts such as 21, which still need an explicit number.
  const t = await i18next.createInstance().init({ lng: "ru", fallbackLng: false, resources });
  const processCounts = Object.keys(base)
    .filter((key) => key.startsWith("process.") && key.endsWith("_one"))
    .map((key) => key.replace(/_one$/, ""));
  for (const key of [...processCounts, "tool.diagnosticsIssueCount"]) {
    expect(t(key, { count: 21 }), key).toContain("21");
  }
});
