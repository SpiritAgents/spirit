import i18next from "i18next";
import { describe, expect, it } from "vitest";
import { resources } from "./locales.js";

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

describe("GitHub Arabic locale (ar)", () => {
  it("matches every en-US non-plural key, placeholder, and Unicode ellipsis convention", () => {
    const enFlat = flattenStrings(resources["en-US"].translation as Record<string, unknown>);
    const arFlat = flattenStrings(resources.ar.translation as Record<string, unknown>);

    const enNonPluralKeys = Object.keys(enFlat).filter((key) => !PLURAL_SUFFIX.test(key));
    for (const key of enNonPluralKeys) {
      expect(typeof arFlat[key], `missing key ${key} in ar`).toBe("string");
      expect(arFlat[key]!.trim().length, `empty key ${key} in ar`).toBeGreaterThan(0);
      expect(extractPlaceholders(arFlat[key]!), `placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(enFlat[key]!),
      );
      expect(arFlat[key], `ASCII ellipsis in ${key}`).not.toContain("...");
    }

    const enPluralGroups = new Set(
      Object.keys(enFlat)
        .filter((key) => PLURAL_SUFFIX.test(key))
        .map((key) => key.replace(PLURAL_SUFFIX, "")),
    );
    for (const key of Object.keys(arFlat)) {
      if (PLURAL_SUFFIX.test(key)) {
        const base = key.replace(PLURAL_SUFFIX, "");
        expect(enPluralGroups.has(base), `unexpected plural key ${key}`).toBe(true);
      } else {
        expect(key in enFlat, `unexpected extra key ${key}`).toBe(true);
      }
    }
  });

  it("defines and resolves all 6 CLDR Arabic plural forms for workspace.prListTasksCount", async () => {
    const arFlat = flattenStrings(resources.ar.translation as Record<string, unknown>);
    for (const form of ["zero", "one", "two", "few", "many", "other"] as const) {
      const key = `workspace.prListTasksCount_${form}`;
      expect(typeof arFlat[key], `missing ${key}`).toBe("string");
      expect(arFlat[key]!.trim().length, `empty ${key}`).toBeGreaterThan(0);
    }

    const instance = i18next.createInstance();
    await instance.init({
      lng: "ar",
      fallbackLng: "en-US",
      resources,
      interpolation: { escapeValue: false },
    });

    expect(instance.t("workspace.prListTasksCount", { count: 0 })).toBe("لا توجد مهام");
    expect(instance.t("workspace.prListTasksCount", { count: 1 })).toBe("مهمة واحدة");
    expect(instance.t("workspace.prListTasksCount", { count: 2 })).toBe("مهمتان");
    expect(instance.t("workspace.prListTasksCount", { count: 3 })).toBe("3 مهام");
    expect(instance.t("workspace.prListTasksCount", { count: 10 })).toBe("10 مهام");
    expect(instance.t("workspace.prListTasksCount", { count: 11 })).toBe("11 مهمة");
    expect(instance.t("workspace.prListTasksCount", { count: 25 })).toBe("25 مهمة");
    expect(instance.t("workspace.prListTasksCount", { count: 100 })).toBe("100 مهمة");
    expect(instance.t("workspace.prListTasksCount", { count: 102 })).toBe("102 مهمة");
  });
});
