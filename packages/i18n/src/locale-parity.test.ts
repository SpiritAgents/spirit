import i18next from "i18next";
import { describe, expect, it } from "vitest";

import { resources } from "./all-resources.js";

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function flattenStrings(record: Record<string, unknown>, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(result, flattenStrings(value as Record<string, unknown>, fullKey));
    } else if (typeof value === "string") {
      result[fullKey] = value;
    }
  }
  return result;
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{\{([^}]+)\}\}/g)].map((match) => match[1]!.trim()).sort();
}

describe("locale key parity with en-US", () => {
  const enFlat = flattenStrings(resources["en-US"].translation as Record<string, unknown>);
  const enNonPluralKeys = Object.keys(enFlat).filter((key) => !PLURAL_SUFFIX.test(key));
  const enPluralGroups = new Map<string, Set<string>>();

  for (const key of Object.keys(enFlat)) {
    const match = key.match(PLURAL_SUFFIX);
    if (!match) {
      continue;
    }
    const base = key.slice(0, -match[0].length);
    const forms = enPluralGroups.get(base) ?? new Set<string>();
    forms.add(match[1]!);
    enPluralGroups.set(base, forms);
  }

  const nonEnglishLocales = (Object.keys(resources) as Array<keyof typeof resources>).filter(
    (locale) => locale !== "en-US",
  );

  it("includes every en-US non-plural key, plural group, and placeholder in all locales", () => {
    expect(nonEnglishLocales.length).toBe(10);

    for (const locale of nonEnglishLocales) {
      const flat = flattenStrings(resources[locale].translation as Record<string, unknown>);

      for (const key of enNonPluralKeys) {
        expect(typeof flat[key], `missing key ${key} in ${locale}`).toBe("string");
        expect(flat[key]!.trim().length, `empty key ${key} in ${locale}`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(flat[key]!),
          `mismatched interpolation placeholders for ${key} in ${locale}`,
        ).toEqual(extractPlaceholders(enFlat[key]!));
      }

      for (const [base, enForms] of enPluralGroups) {
        expect(
          base in flat,
          `unexpected bare key ${base} in ${locale}; expected pluralized forms`,
        ).toBe(false);

        for (const requiredForm of enForms) {
          const pluralKey = `${base}_${requiredForm}`;
          expect(typeof flat[pluralKey], `missing plural key ${pluralKey} in ${locale}`).toBe(
            "string",
          );
          expect(
            flat[pluralKey]!.trim().length,
            `empty plural key ${pluralKey} in ${locale}`,
          ).toBeGreaterThan(0);
        }
      }

      for (const key of Object.keys(flat)) {
        if (PLURAL_SUFFIX.test(key)) {
          const base = key.replace(PLURAL_SUFFIX, "");
          expect(
            enPluralGroups.has(base),
            `unexpected plural key ${key} in ${locale} absent from en-US`,
          ).toBe(true);
        } else {
          expect(key in enFlat, `unexpected extra key ${key} in ${locale}`).toBe(true);
        }
      }
    }
  });

  it("resolves zh-Hans-CN destructive workspace confirmation plurals accurately", async () => {
    const instance = i18next.createInstance();
    await instance.init({
      lng: "zh-Hans-CN",
      fallbackLng: "en-US",
      resources,
      interpolation: { escapeValue: false },
    });

    const zero = instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
      count: 0,
      product: { name: "Spirit" },
    });
    expect(zero).toBe("将从Spirit移除此工作区。电脑上的文件不会删除。");
    expect(zero).not.toContain("线程");

    const one = instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
      count: 1,
      product: { name: "Spirit" },
    });
    expect(one).toContain("1");
    expect(one).toContain("线程");

    const three = instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
      count: 3,
      product: { name: "Spirit" },
    });
    expect(three).toBe("将从Spirit移除此工作区，并删除3个线程。电脑上的文件不会删除。");

    expect(
      instance.t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", { count: 4 }),
    ).toBe("将删除4个线程。此操作无法撤销。");
  });
});
