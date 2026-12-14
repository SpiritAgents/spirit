import i18next from "i18next";
import { describe, expect, it } from "vitest";

import { resources } from "./all-resources.js";

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function flattenKeys(record: Record<string, unknown>, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(result, flattenKeys(value as Record<string, unknown>, fullKey));
    } else if (typeof value === "string") {
      result[fullKey] = value;
    }
  }
  return result;
}

describe("Russian plural localization (ru)", () => {
  it("defines _one, _few, _many, and _other for every plural key group in en-US", () => {
    const enFlat = flattenKeys(resources["en-US"].translation as Record<string, unknown>);
    const ruFlat = flattenKeys(resources.ru.translation as Record<string, unknown>);

    const pluralGroups = new Set<string>();
    for (const key of Object.keys(enFlat)) {
      if (PLURAL_SUFFIX.test(key)) {
        pluralGroups.add(key.replace(PLURAL_SUFFIX, ""));
      }
    }

    expect(pluralGroups.size).toBeGreaterThan(0);

    for (const group of pluralGroups) {
      for (const form of ["one", "few", "many", "other"] as const) {
        const ruKey = `${group}_${form}`;
        expect(typeof ruFlat[ruKey], `missing Russian plural key ${ruKey}`).toBe("string");
        expect(ruFlat[ruKey]?.trim().length, `empty Russian plural key ${ruKey}`).toBeGreaterThan(
          0,
        );
      }
    }
  });

  it("resolves tool.diagnosticsIssueCount and all process.* counts in Russian without English fallback", async () => {
    const instance = i18next.createInstance();
    await instance.init({
      lng: "ru",
      fallbackLng: "en-US",
      resources,
      interpolation: { escapeValue: false },
    });

    expect(instance.t("tool.diagnosticsIssueCount", { count: 0 })).toBe("0 проблем");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 1 })).toBe("1 проблема");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 2 })).toBe("2 проблемы");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 5 })).toBe("5 проблем");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 21 })).toBe("21 проблема");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 22 })).toBe("22 проблемы");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 1.5 })).toBe("1.5 проблемы");

    expect(instance.t("process.thought", { count: 0 })).toBe("0 Мыслей");
    expect(instance.t("process.thought", { count: 1 })).toBe("1 Мысль");
    expect(instance.t("process.thought", { count: 2 })).toBe("2 Мысли");
    expect(instance.t("process.thought", { count: 5 })).toBe("5 Мыслей");
    expect(instance.t("process.thought", { count: 21 })).toBe("21 Мысль");
    expect(instance.t("process.thought", { count: 22 })).toBe("22 Мысли");

    const processKeys: ReadonlyArray<[string, string]> = [
      ["process.explored", "Исследовано"],
      ["process.viewed", "Просмотрено"],
      ["process.created", "Создано"],
      ["process.edited", "Отредактировано"],
      ["process.deleted", "Удалено"],
      ["process.asked", "Спрошено"],
      ["process.diagnosed", "Диагностировано"],
      ["process.generated", "Сгенерировано"],
      ["process.ran", "Выполнено"],
      ["process.delegated", "Делегировано"],
      ["process.other", "Другое"],
    ];

    for (const [key, expectedLabel] of processKeys) {
      for (const count of [0, 1, 2, 5, 21, 22]) {
        expect(instance.t(key, { count })).toBe(`${count} ${expectedLabel}`);
      }
    }
  });
});
