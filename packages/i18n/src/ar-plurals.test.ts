import i18next from "i18next";
import { describe, expect, it } from "vitest";

import { resources } from "./all-resources.js";

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const ARABIC_PLURAL_FORMS = ["zero", "one", "two", "few", "many", "other"] as const;
const ARABIC_SAMPLE_COUNTS = [0, 1, 2, 3, 10, 11, 99, 100, 101] as const;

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

describe("Arabic plural localization (ar)", () => {
  it("defines _zero, _one, _two, _few, _many, and _other for every plural key group in en-US", () => {
    const enFlat = flattenKeys(resources["en-US"].translation as Record<string, unknown>);
    const arFlat = flattenKeys(resources.ar.translation as Record<string, unknown>);

    const pluralGroups = new Set<string>();
    for (const key of Object.keys(enFlat)) {
      if (PLURAL_SUFFIX.test(key)) {
        pluralGroups.add(key.replace(PLURAL_SUFFIX, ""));
      }
    }

    expect(pluralGroups.size).toBe(19);

    for (const group of pluralGroups) {
      for (const form of ARABIC_PLURAL_FORMS) {
        const arKey = `${group}_${form}`;
        expect(typeof arFlat[arKey], `missing Arabic plural key ${arKey}`).toBe("string");
        expect(arFlat[arKey]?.trim().length, `empty Arabic plural key ${arKey}`).toBeGreaterThan(0);
      }
    }
  });

  it("resolves every plural group across all 6 CLDR Arabic plural forms without English fallback", async () => {
    const enFlat = flattenKeys(resources["en-US"].translation as Record<string, unknown>);
    const pluralGroups = [
      ...new Set(
        Object.keys(enFlat)
          .filter((key) => PLURAL_SUFFIX.test(key))
          .map((key) => key.replace(PLURAL_SUFFIX, "")),
      ),
    ];

    const arInstance = i18next.createInstance();
    await arInstance.init({
      lng: "ar",
      fallbackLng: "en-US",
      resources,
      interpolation: { escapeValue: false },
    });

    const enInstance = i18next.createInstance();
    await enInstance.init({
      lng: "en-US",
      fallbackLng: "en-US",
      resources,
      interpolation: { escapeValue: false },
    });

    for (const group of pluralGroups) {
      for (const count of ARABIC_SAMPLE_COUNTS) {
        const params = { count, product: { name: "Spirit" } };
        const arText = arInstance.t(group, params);
        const enText = enInstance.t(group, params);
        expect(arText, `expected non-empty Arabic translation for ${group} (${count})`).not.toBe(
          "",
        );
        expect(arText, `unexpected English fallback for ${group} (${count})`).not.toBe(enText);
        expect(arText, `unresolved key returned for ${group} (${count})`).not.toBe(group);
      }
    }
  });

  it("resolves key Arabic noun plurals accurately across 0, 1, 2, 3, 10, 11, 99, 100, 101, and decimals", async () => {
    const instance = i18next.createInstance();
    await instance.init({
      lng: "ar",
      fallbackLng: "en-US",
      resources,
      interpolation: { escapeValue: false },
    });

    expect(instance.t("tool.diagnosticsIssueCount", { count: 0 })).toBe("0 مشكلات");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 1 })).toBe("مشكلة واحدة");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 2 })).toBe("مشكلتان");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 3 })).toBe("3 مشكلات");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 10 })).toBe("10 مشكلات");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 11 })).toBe("11 مشكلة");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 99 })).toBe("99 مشكلة");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 100 })).toBe("100 مشكلة");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 101 })).toBe("101 مشكلة");
    expect(instance.t("tool.diagnosticsIssueCount", { count: 1.5 })).toBe("1.5 مشكلة");

    expect(instance.t("settings.mcpToolCount", { count: 0 })).toBe("0 أدوات");
    expect(instance.t("settings.mcpToolCount", { count: 1 })).toBe("أداة واحدة");
    expect(instance.t("settings.mcpToolCount", { count: 2 })).toBe("أداتان");
    expect(instance.t("settings.mcpToolCount", { count: 3 })).toBe("3 أدوات");
    expect(instance.t("settings.mcpToolCount", { count: 10 })).toBe("10 أدوات");
    expect(instance.t("settings.mcpToolCount", { count: 11 })).toBe("11 أداة");
    expect(instance.t("settings.mcpToolCount", { count: 99 })).toBe("99 أداة");
    expect(instance.t("settings.mcpToolCount", { count: 100 })).toBe("100 أداة");
    expect(instance.t("settings.mcpToolCount", { count: 101 })).toBe("101 أداة");

    expect(instance.t("settings.mcpResourceCount", { count: 0 })).toBe("0 موارد");
    expect(instance.t("settings.mcpResourceCount", { count: 1 })).toBe("مورد واحد");
    expect(instance.t("settings.mcpResourceCount", { count: 2 })).toBe("موردان");
    expect(instance.t("settings.mcpResourceCount", { count: 3 })).toBe("3 موارد");
    expect(instance.t("settings.mcpResourceCount", { count: 11 })).toBe("11 موردًا");
    expect(instance.t("settings.mcpResourceCount", { count: 100 })).toBe("100 مورد");

    expect(instance.t("settings.mcpPromptCount", { count: 0 })).toBe("0 مطالبات");
    expect(instance.t("settings.mcpPromptCount", { count: 1 })).toBe("مطالبة واحدة");
    expect(instance.t("settings.mcpPromptCount", { count: 2 })).toBe("مطالبتان");
    expect(instance.t("settings.mcpPromptCount", { count: 3 })).toBe("3 مطالبات");
    expect(instance.t("settings.mcpPromptCount", { count: 11 })).toBe("11 مطالبة");
    expect(instance.t("settings.mcpPromptCount", { count: 100 })).toBe("100 مطالبة");

    expect(instance.t("notification.askQuestions.nQuestions", { count: 0 })).toBe(
      "0 أسئلة للإجابة عنها",
    );
    expect(instance.t("notification.askQuestions.nQuestions", { count: 1 })).toBe(
      "سؤال واحد للإجابة عنه",
    );
    expect(instance.t("notification.askQuestions.nQuestions", { count: 2 })).toBe(
      "سؤالان للإجابة عنهما",
    );
    expect(instance.t("notification.askQuestions.nQuestions", { count: 3 })).toBe(
      "3 أسئلة للإجابة عنها",
    );
    expect(instance.t("notification.askQuestions.nQuestions", { count: 11 })).toBe(
      "11 سؤالًا للإجابة عنها",
    );
    expect(instance.t("notification.askQuestions.nQuestions", { count: 100 })).toBe(
      "100 سؤال للإجابة عنها",
    );

    const removeZero = instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
      count: 0,
      product: { name: "Spirit" },
    });
    expect(removeZero).toBe(
      "سيؤدي هذا إلى إزالة مساحة العمل من Spirit. لن تُحذف الملفات الموجودة على جهازك.",
    );
    expect(removeZero).not.toContain("محادث");

    expect(
      instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
        count: 1,
        product: { name: "Spirit" },
      }),
    ).toBe(
      "سيؤدي هذا إلى إزالة مساحة العمل من Spirit وحذف محادثة واحدة. لن تُحذف الملفات الموجودة على جهازك.",
    );
    expect(
      instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
        count: 2,
        product: { name: "Spirit" },
      }),
    ).toBe(
      "سيؤدي هذا إلى إزالة مساحة العمل من Spirit وحذف محادثتين. لن تُحذف الملفات الموجودة على جهازك.",
    );
    expect(
      instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
        count: 3,
        product: { name: "Spirit" },
      }),
    ).toBe(
      "سيؤدي هذا إلى إزالة مساحة العمل من Spirit وحذف 3 محادثات. لن تُحذف الملفات الموجودة على جهازك.",
    );
    expect(
      instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
        count: 11,
        product: { name: "Spirit" },
      }),
    ).toBe(
      "سيؤدي هذا إلى إزالة مساحة العمل من Spirit وحذف 11 محادثة. لن تُحذف الملفات الموجودة على جهازك.",
    );
    expect(
      instance.t("threadSidebar.removeWorkspaceConfirmDescription", {
        count: 100,
        product: { name: "Spirit" },
      }),
    ).toBe(
      "سيؤدي هذا إلى إزالة مساحة العمل من Spirit وحذف 100 محادثة. لن تُحذف الملفات الموجودة على جهازك.",
    );

    expect(
      instance.t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", { count: 1 }),
    ).toBe("سيؤدي هذا إلى حذف محادثة واحدة. لا يمكن التراجع عن هذا الإجراء.");
    expect(
      instance.t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", { count: 2 }),
    ).toBe("سيؤدي هذا إلى حذف محادثتين. لا يمكن التراجع عن هذا الإجراء.");
    expect(
      instance.t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", { count: 5 }),
    ).toBe("سيؤدي هذا إلى حذف 5 محادثات. لا يمكن التراجع عن هذا الإجراء.");
    expect(
      instance.t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", { count: 15 }),
    ).toBe("سيؤدي هذا إلى حذف 15 محادثة. لا يمكن التراجع عن هذا الإجراء.");

    expect(instance.t("process.thought", { count: 0 })).toBe("0 أفكار");
    expect(instance.t("process.thought", { count: 1 })).toBe("فكرة واحدة");
    expect(instance.t("process.thought", { count: 2 })).toBe("فكرتان");
    expect(instance.t("process.thought", { count: 3 })).toBe("3 أفكار");
    expect(instance.t("process.thought", { count: 10 })).toBe("10 أفكار");
    expect(instance.t("process.thought", { count: 11 })).toBe("11 فكرة");
    expect(instance.t("process.thought", { count: 99 })).toBe("99 فكرة");
    expect(instance.t("process.thought", { count: 100 })).toBe("100 فكرة");
    expect(instance.t("process.thought", { count: 101 })).toBe("101 فكرة");

    const processKeys: ReadonlyArray<[string, (count: number) => string]> = [
      ["process.explored", (count) => `تم استكشاف ${count}`],
      ["process.viewed", (count) => `تم عرض ${count}`],
      ["process.created", (count) => `تم إنشاء ${count}`],
      ["process.edited", (count) => `تم تعديل ${count}`],
      ["process.deleted", (count) => `تم حذف ${count}`],
      ["process.asked", (count) => `تم طرح ${count}`],
      ["process.diagnosed", (count) => `تم تشخيص ${count}`],
      ["process.generated", (count) => `تم توليد ${count}`],
      ["process.ran", (count) => `تم تشغيل ${count}`],
      ["process.delegated", (count) => `تم تفويض ${count}`],
      ["process.other", (count) => `${count} أخرى`],
    ];

    for (const [key, expected] of processKeys) {
      for (const count of ARABIC_SAMPLE_COUNTS) {
        expect(instance.t(key, { count })).toBe(expected(count));
      }
    }
  });
});
