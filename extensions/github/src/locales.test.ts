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
  it("preserves non-plural keys and interpolation placeholders", () => {
    const enFlat = flattenStrings(resources["en-US"].translation as Record<string, unknown>);
    const arFlat = flattenStrings(resources.ar.translation as Record<string, unknown>);

    const enNonPluralKeys = Object.keys(enFlat).filter((key) => !PLURAL_SUFFIX.test(key));
    for (const key of enNonPluralKeys) {
      expect(typeof arFlat[key], `missing key ${key} in ar`).toBe("string");
      expect(arFlat[key]!.trim().length, `empty key ${key} in ar`).toBeGreaterThan(0);
      expect(extractPlaceholders(arFlat[key]!), `placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(enFlat[key]!),
      );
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

  it("covers the Arabic plural categories for task counts", () => {
    const arFlat = flattenStrings(resources.ar.translation as Record<string, unknown>);
    for (const form of ["zero", "one", "two", "few", "many", "other"] as const) {
      const key = `workspace.prListTasksCount_${form}`;
      expect(typeof arFlat[key], `missing ${key}`).toBe("string");
      expect(arFlat[key]!.trim().length, `empty ${key}`).toBeGreaterThan(0);
    }
  });
});
