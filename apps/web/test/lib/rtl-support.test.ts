import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, test } from "vitest";
import { parseHTML } from "linkedom";

import { applyDocumentLanguage } from "@/lib/i18n";
import { computeSidebarShellInlineEndInsetPx } from "@/hooks/useThreadSidebarShellRightInsetPx";
import { overlaySidebarTranslucencyMaskStyle } from "@/lib/mask-styles";
import {
  paneDropIndicatorRect,
  paneDropZoneRect,
  SIDEBAR_SESSION_DROP_ZONE_ORDER,
} from "@/lib/conversation-pane-drop-preview";
import { computeWindowSplitterNextValue } from "@/lib/window-splitter-keyboard";

describe("RTL document language & direction sync", () => {
  test("applyDocumentLanguage sets both lang and dir for LTR and RTL locales", () => {
    const { document } = parseHTML("<!doctype html><html><body></body></html>");
    expect(applyDocumentLanguage("en-US", document)).toBe("ltr");
    expect(document.documentElement.lang).toBe("en-US");
    expect(document.documentElement.dir).toBe("ltr");

    expect(applyDocumentLanguage("ar", document)).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");

    expect(applyDocumentLanguage("ar-EG", document)).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar-EG");
    expect(document.documentElement.dir).toBe("rtl");

    expect(applyDocumentLanguage("zh-Hans-CN", document)).toBe("ltr");
    expect(document.documentElement.lang).toBe("zh-Hans-CN");
    expect(document.documentElement.dir).toBe("ltr");
  });
});

describe("RTL titlebar divider & overlay sidebar mask geometry", () => {
  test("computeSidebarShellInlineEndInsetPx measures from inline-start edge in LTR and RTL", () => {
    const anchorRect = { left: 0, right: 1200 };
    const ltrShell = { left: 0, right: 260 };
    const ltrDivider = { left: 259, right: 260 };
    expect(
      computeSidebarShellInlineEndInsetPx({
        anchorRect,
        shellRect: ltrShell,
        sidebarDividerRect: ltrDivider,
        rtl: false,
      }),
    ).toBe(259);

    const rtlShell = { left: 940, right: 1200 };
    const rtlDivider = { left: 940, right: 941 };
    expect(
      computeSidebarShellInlineEndInsetPx({
        anchorRect,
        shellRect: rtlShell,
        sidebarDividerRect: rtlDivider,
        rtl: true,
      }),
    ).toBe(259);
    expect(
      computeSidebarShellInlineEndInsetPx({
        anchorRect,
        shellRect: rtlShell,
        sidebarDividerRect: null,
        rtl: true,
      }),
    ).toBe(260);
  });

  test("overlaySidebarTranslucencyMaskStyle clips left in LTR and right in RTL", () => {
    expect(overlaySidebarTranslucencyMaskStyle(true, "240px", false)).toEqual({
      clipPath: "inset(0px 0px 0px 240px)",
    });
    expect(overlaySidebarTranslucencyMaskStyle(true, "240px", true)).toEqual({
      clipPath: "inset(0px 240px 0px 0px)",
    });
    expect(overlaySidebarTranslucencyMaskStyle(false, "240px", true)).toEqual({
      clipPath: "inset(0px 0px 0px 0px)",
    });
  });
});

describe("RTL pane drop-zone marquee mirroring", () => {
  const hostRect = {
    left: 100,
    top: 50,
    width: 400,
    height: 300,
    right: 500,
    bottom: 350,
    x: 100,
    y: 50,
    toJSON: () => ({}),
  } as DOMRect;

  test("sidebar-split indicator mirrors before/after horizontally in RTL", () => {
    const ltrBefore = paneDropIndicatorRect(
      hostRect,
      "before",
      SIDEBAR_SESSION_DROP_ZONE_ORDER,
      false,
    );
    const rtlBefore = paneDropIndicatorRect(
      hostRect,
      "before",
      SIDEBAR_SESSION_DROP_ZONE_ORDER,
      true,
    );
    const rtlAfter = paneDropIndicatorRect(
      hostRect,
      "after",
      SIDEBAR_SESSION_DROP_ZONE_ORDER,
      true,
    );
    const rtlSwap = paneDropIndicatorRect(hostRect, "swap", SIDEBAR_SESSION_DROP_ZONE_ORDER, true);

    expect(ltrBefore).toEqual({ x: 100, y: 50, width: 200, height: 300 });
    expect(rtlBefore).toEqual({ x: 300, y: 50, width: 200, height: 300 });
    expect(rtlAfter).toEqual({ x: 100, y: 50, width: 200, height: 300 });
    expect(rtlSwap).toEqual({ x: 100, y: 50, width: 400, height: 300 });
  });

  test("triple-col hit rect mirrors before/after while keeping swap centered", () => {
    const zones = ["before", "swap", "after"] as const;
    const rtlBefore = paneDropZoneRect(hostRect, "before", zones, true);
    const rtlSwap = paneDropZoneRect(hostRect, "swap", zones, true);
    const rtlAfter = paneDropZoneRect(hostRect, "after", zones, true);

    expect(rtlBefore.x).toBe(340);
    expect(rtlBefore.width).toBe(160);
    expect(rtlSwap.x).toBe(260);
    expect(rtlSwap.width).toBe(80);
    expect(rtlAfter.x).toBe(100);
    expect(rtlAfter.width).toBe(160);
  });
});

describe("RTL keyboard splitter inversion", () => {
  test("inverted vertical splitter makes ArrowLeft grow and ArrowRight shrink", () => {
    const base = {
      orientation: "vertical" as const,
      value: 300,
      min: 200,
      max: 500,
      step: 16,
      defaultValue: 320,
    };
    expect(computeWindowSplitterNextValue("ArrowLeft", false, { ...base, invert: false })).toBe(
      284,
    );
    expect(computeWindowSplitterNextValue("ArrowLeft", false, { ...base, invert: true })).toBe(316);
    expect(computeWindowSplitterNextValue("ArrowRight", false, { ...base, invert: true })).toBe(
      284,
    );
  });
});

describe("Document direction before first paint", () => {
  function runIndexHtmlBootScript(input: {
    storedLang?: string | null;
    resolvedLang?: string | null;
    navigatorLanguages?: string[];
    storageThrows?: boolean;
  }) {
    const html = readFileSync(path.resolve(import.meta.dirname, "../../index.html"), "utf8");
    const match = html.match(/<script>([\s\S]*?)<\/script>/u);
    expect(match).not.toBeNull();
    const storage = new Map<string, string>();
    if (input.storedLang != null) {
      storage.set("spirit-desktop-language", input.storedLang);
    }
    if (input.resolvedLang != null) {
      storage.set("spirit-desktop-resolved-language", input.resolvedLang);
    }
    const root = {
      lang: "en-US",
      dir: "ltr",
      dataset: {} as Record<string, string>,
      classList: { add: () => {} },
    };
    const navLanguages = input.navigatorLanguages ?? ["en-US"];
    const sandbox = {
      document: { documentElement: root },
      localStorage: {
        getItem: (key: string) => {
          if (input.storageThrows) {
            throw new DOMException("Storage access is denied.", "SecurityError");
          }
          return storage.get(key) ?? null;
        },
      },
      navigator: {
        languages: navLanguages,
        language: navLanguages[0] ?? "",
      },
      window: {},
    };
    vm.runInNewContext(match![1]!, sandbox);
    return root;
  }

  test("index.html boot script applies RTL pre-paint for supported Arabic OS locales, avoids flash on unsupported RTL OS locales, and follows BCP 47 script precedence", () => {
    expect(runIndexHtmlBootScript({ navigatorLanguages: ["ar-SA"] })).toMatchObject({
      lang: "ar",
      dir: "rtl",
    });
    expect(
      runIndexHtmlBootScript({ storedLang: "system", navigatorLanguages: ["ar"] }),
    ).toMatchObject({
      lang: "ar",
      dir: "rtl",
    });
    expect(runIndexHtmlBootScript({ navigatorLanguages: ["he-IL", "ar-EG"] })).toMatchObject({
      lang: "ar",
      dir: "rtl",
    });

    expect(runIndexHtmlBootScript({ navigatorLanguages: ["he-IL"] })).toMatchObject({
      lang: "en-US",
      dir: "ltr",
    });
    expect(runIndexHtmlBootScript({ navigatorLanguages: ["en-US", "ar-SA"] })).toMatchObject({
      lang: "en-US",
      dir: "ltr",
    });
    expect(
      runIndexHtmlBootScript({ storedLang: "en-US", navigatorLanguages: ["ar-SA"] }),
    ).toMatchObject({
      lang: "en-US",
      dir: "ltr",
    });
    expect(runIndexHtmlBootScript({ storedLang: "ar" })).toMatchObject({
      lang: "ar",
      dir: "rtl",
    });

    // Live navigator.languages takes precedence over stale resolvedLang under system preference,
    // matching runtime detectSystemLanguage(); resolvedLang is only a fallback when navigator is empty.
    expect(
      runIndexHtmlBootScript({
        storedLang: "system",
        resolvedLang: "ar",
        navigatorLanguages: ["en-US"],
      }),
    ).toMatchObject({ lang: "en-US", dir: "ltr" });
    expect(
      runIndexHtmlBootScript({
        storedLang: "system",
        resolvedLang: "ar",
        navigatorLanguages: ["he-IL"],
      }),
    ).toMatchObject({ lang: "en-US", dir: "ltr" });
    expect(
      runIndexHtmlBootScript({
        storedLang: "system",
        resolvedLang: "ar",
        navigatorLanguages: [],
      }),
    ).toMatchObject({ lang: "ar", dir: "rtl" });

    expect(
      runIndexHtmlBootScript({
        storageThrows: true,
        navigatorLanguages: ["ar-SA"],
      }),
    ).toMatchObject({ lang: "ar", dir: "rtl" });

    // Script subtags take precedence over primary language, and extension singletons stop scanning.
    expect(runIndexHtmlBootScript({ storedLang: "ar-Latn" }).dir).toBe("ltr");
    expect(runIndexHtmlBootScript({ storedLang: "en-US-x-arab" }).dir).toBe("ltr");
    expect(runIndexHtmlBootScript({ storedLang: "az-Arab" }).dir).toBe("rtl");
    expect(runIndexHtmlBootScript({ storedLang: "ar_EG.UTF-8" }).dir).toBe("rtl");
  });
});
