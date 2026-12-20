import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";

const { DEFAULT_LOCALE, SUPPORTED_LOCALES } = (await import(
  new URL("../src/i18n/config.ts", import.meta.url).href
)) as typeof import("@/i18n/config");

const siteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function messageSignature(locale: string) {
  const source = readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), "utf8");
  return JSON.parse(source, (key, value) => {
    if (Array.isArray(value)) return "list";
    if (typeof value !== "string") return value;
    assert.ok(value.trim(), `${locale} has an empty message at ${key}`);
    return (value.match(/\{\{\w+\}\}/g) ?? []).sort();
  });
}

test("site locales share message keys and interpolation variables", () => {
  const expected = messageSignature(DEFAULT_LOCALE);
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(messageSignature(locale), expected, locale);
  }
});

test("pruned desktop fallback messages match full desktop packs across all 11 locales", async () => {
  const viteServer = await createServer({
    root: siteRoot,
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    resolve: {
      alias: {
        "@": path.join(siteRoot, "src"),
      },
    },
    ssr: {
      noExternal: [/^@spiritagent\//],
    },
  });

  try {
    const [desktopPacksMod, i18nMapMod, messagesMod, composerMod, modelPickerMod] =
      await Promise.all([
        viteServer.ssrLoadModule("/src/i18n/desktop-packs.ts"),
        viteServer.ssrLoadModule("/src/lib/desktop-i18n-map.ts"),
        viteServer.ssrLoadModule("/src/i18n/messages.ts"),
        viteServer.ssrLoadModule("@spiritagent/ui/composer"),
        viteServer.ssrLoadModule("@spiritagent/ui/model-picker"),
      ]);

    const { getDesktopPack, getPrunedDesktopFallbackMessages, pruneDesktopFallbackMessages } =
      desktopPacksMod;
    const { resolveDesktopTranslation, createDesktopTranslator } = i18nMapMod;
    const { messagesByLocale } = messagesMod;
    const { buildComposerLabels } = composerMod;
    const { buildModelPickerLabels } = modelPickerMod;

    function getByPath(object: unknown, dottedPath: string): string | undefined {
      const value = dottedPath.split(".").reduce<unknown>((current, segment) => {
        if (current && typeof current === "object" && segment in current) {
          return (current as Record<string, unknown>)[segment];
        }
        return undefined;
      }, object);
      return typeof value === "string" ? value : undefined;
    }

    function resolveFromFullPack(
      key: string,
      locale: string,
      params?: Record<string, string | number>,
    ): string | undefined {
      const localePack = getDesktopPack(locale);
      const enPack = getDesktopPack("en-US");
      const count = typeof params?.count === "number" ? params.count : undefined;
      let suffix = "";
      if (count != null) {
        if (count === 0 && getByPath(localePack, `${key}_zero`)) {
          suffix = "_zero";
        } else {
          suffix = `_${new Intl.PluralRules(locale).select(count)}`;
        }
      }
      return (
        (suffix ? getByPath(localePack, `${key}${suffix}`) : undefined) ??
        getByPath(localePack, key) ??
        (suffix ? getByPath(enPack, `${key}${suffix}`) : undefined) ??
        getByPath(enPack, key)
      );
    }

    const keysToCheck = [
      "app.goBack",
      "app.goForward",
      "app.noWorkspace",
      "app.searchModels",
      "app.doodle.letsBuild",
      "composer.selectBranch",
      "composer.selectWorkLocation",
      "composer.workLocationLocal",
      "composer.workLocationNewWorktree",
      "composer.selectApprovalLevel",
      "composer.approvalDefault",
      "composer.approvalBypass",
      "composer.placeholderEmptySession",
      "composer.placeholderContinueSession",
      "threadSidebar.loadMoreThreads",
      "threadSidebar.deleteThread",
      "threadSidebar.noWorkspaceThreads",
      "error.noBranch",
      "common.back",
      "common.cancel",
      "common.delete",
      "common.close",
      "tool.subagent",
    ];

    for (const locale of SUPPORTED_LOCALES) {
      const pruned = getPrunedDesktopFallbackMessages(locale);
      // Sanity check: pruned dictionary stays compact (far smaller than 60-96 KB full pack).
      assert.ok(
        JSON.stringify(pruned).length < 10_000,
        `${locale} pruned desktop dict unexpectedly large: ${JSON.stringify(pruned).length} bytes`,
      );

      for (const key of keysToCheck) {
        const expectedRaw = resolveFromFullPack(key, locale);
        assert.ok(expectedRaw !== undefined, `missing key ${key} in full pack for ${locale}`);
        assert.equal(pruned[key], expectedRaw, `pruned mismatch for ${locale}:${key}`);
      }

      // Verify pluralized keys across representative counts (0, 1, 2, 3, 5, 11).
      for (const count of [0, 1, 2, 3, 5, 11]) {
        const actual = resolveDesktopTranslation(
          "threadSidebar.removeWorkspaceConfirmDescription",
          locale,
          messagesByLocale[locale],
          { count },
          pruned,
        );
        const expectedTemplate = resolveFromFullPack(
          "threadSidebar.removeWorkspaceConfirmDescription",
          locale,
          { count },
        );
        assert.ok(expectedTemplate, `missing plural template for ${locale} count=${count}`);
        assert.notEqual(actual, "removeWorkspaceConfirmDescription", `${locale} count=${count}`);
      }

      // Exercise buildComposerLabels and buildModelPickerLabels end-to-end against full desktop packs.
      const { t } = createDesktopTranslator(locale, messagesByLocale[locale], pruned);
      const fullPackTranslator = (
        key: string,
        params?: Record<string, string | number | boolean | null | undefined> & {
          defaultValue?: string;
        },
      ) => {
        const fullPackValue = resolveFromFullPack(
          key,
          locale,
          params as Record<string, string | number> | undefined,
        );
        return resolveDesktopTranslation(
          key,
          locale,
          messagesByLocale[locale],
          params,
          fullPackValue !== undefined ? { [key]: fullPackValue } : {},
        );
      };

      const composerLabels = buildComposerLabels(t);
      const expectedComposerLabels = buildComposerLabels(fullPackTranslator);
      for (const [field, value] of Object.entries(composerLabels)) {
        if (typeof value === "string") {
          assert.equal(value, expectedComposerLabels[field], `composerLabels.${field} (${locale})`);
        }
      }

      const pickerLabels = buildModelPickerLabels(t);
      const expectedPickerLabels = buildModelPickerLabels(fullPackTranslator);
      for (const [field, value] of Object.entries(pickerLabels)) {
        if (typeof value === "string") {
          assert.equal(value, expectedPickerLabels[field], `pickerLabels.${field} (${locale})`);
        }
      }
      assert.equal(
        pickerLabels.effortValue?.("high"),
        expectedPickerLabels.effortValue?.("high"),
        locale,
      );
      assert.equal(
        pickerLabels.capability("languageModel"),
        expectedPickerLabels.capability("languageModel"),
        locale,
      );
      assert.equal(
        pickerLabels.detailPricingInput("$1"),
        expectedPickerLabels.detailPricingInput("$1"),
        locale,
      );
    }

    // Verify en-US `_zero` is never copied into a locale that defines plural forms
    // while intentionally omitting `_zero`.
    const enPackWithZero = {
      threadSidebar: {
        removeWorkspaceConfirmDescription_zero: "EN zero copy",
        removeWorkspaceConfirmDescription_one: "EN one copy ({{count}})",
        removeWorkspaceConfirmDescription_other: "EN other copy ({{count}})",
      },
    };
    const frPackWithoutZero = {
      threadSidebar: {
        removeWorkspaceConfirmDescription_one: "FR one ({{count}})",
        removeWorkspaceConfirmDescription_other: "FR other ({{count}})",
      },
    };
    const zhPackWithoutZero = {
      threadSidebar: {
        removeWorkspaceConfirmDescription_other: "ZH other ({{count}})",
      },
    };
    const arPackWithoutZero = {
      threadSidebar: {
        removeWorkspaceConfirmDescription_other: "AR other ({{count}})",
      },
    };

    const prunedFr = pruneDesktopFallbackMessages(frPackWithoutZero, enPackWithZero);
    assert.equal(
      "threadSidebar.removeWorkspaceConfirmDescription_zero" in prunedFr,
      false,
      "fr must not inherit en-US _zero when it defines plural forms",
    );
    assert.equal(
      resolveDesktopTranslation(
        "threadSidebar.removeWorkspaceConfirmDescription",
        "fr",
        messagesByLocale.fr,
        { count: 0 },
        prunedFr,
      ),
      "FR one (0)",
    );

    const prunedZh = pruneDesktopFallbackMessages(zhPackWithoutZero, enPackWithZero);
    assert.equal(
      "threadSidebar.removeWorkspaceConfirmDescription_zero" in prunedZh,
      false,
      "zh-Hans-CN must not inherit en-US _zero when it defines plural forms",
    );
    assert.equal(
      resolveDesktopTranslation(
        "threadSidebar.removeWorkspaceConfirmDescription",
        "zh-Hans-CN",
        messagesByLocale["zh-Hans-CN"],
        { count: 0 },
        prunedZh,
      ),
      "ZH other (0)",
    );

    const prunedAr = pruneDesktopFallbackMessages(arPackWithoutZero, enPackWithZero);
    assert.equal(
      "threadSidebar.removeWorkspaceConfirmDescription_zero" in prunedAr,
      false,
      "ar must not inherit en-US _zero when it defines plural forms",
    );
    assert.equal(
      resolveDesktopTranslation(
        "threadSidebar.removeWorkspaceConfirmDescription",
        "ar",
        messagesByLocale.ar,
        { count: 0 },
        prunedAr,
      ),
      "AR other (0)",
    );
  } finally {
    await viteServer.close();
  }
});
