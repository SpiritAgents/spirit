import assert from "node:assert/strict";
import i18next from "i18next";
import { test } from "vitest";

import { flattenMessageCatalog } from "@spiritagent/extension-toolkit";
import { cjkSpacingPlugin, VALID_LANGUAGES } from "@spiritagent/i18n";

import { resources } from "./locales.js";

test("GitHub owns complete catalogs for every Spirit locale", () => {
  assert.deepEqual(Object.keys(resources).sort(), [...VALID_LANGUAGES].sort());
  const expectedKeys = Object.keys(flattenMessageCatalog(resources.en.translation)).sort();
  for (const [locale, { translation }] of Object.entries(resources)) {
    assert.deepEqual(Object.keys(flattenMessageCatalog(translation)).sort(), expectedKeys, locale);
  }
});

test("GitHub locale messages preserve interpolation and rich-text placeholders", () => {
  const expected = placeholders(resources.en.translation);
  for (const [locale, { translation }] of Object.entries(resources)) {
    assert.deepEqual(placeholders(translation), expected, locale);
  }
});

test("PR authorization copy localizes title, description, and action", () => {
  for (const [locale, { translation }] of Object.entries(resources)) {
    const { prUnauthorized, prAuthorizationDescription, prAuthorize } = translation.workspace;
    assert.ok(prUnauthorized.length > 0, locale);
    assert.match(prAuthorizationDescription, /GitHub/u, locale);
    assert.ok(prAuthorize.length > 0, locale);
  }
});

test("Pull Request keywords use canonical localized terminology", () => {
  const expected = {
    en: "pull requests",
    "zh-CN": "拉取请求",
    "zh-TW": "拉取請求",
    ja: "プルリクエスト",
    ko: "끌어오기 요청",
    de: "Pull Requests",
    fr: "demandes de tirage",
    es: "solicitudes de incorporación",
    "pt-BR": "pull requests",
    ru: "запросы на слияние",
  } as const;
  for (const [locale, label] of Object.entries(expected)) {
    assert.equal(
      resources[locale as keyof typeof resources].translation.metadata.keywords.pullRequests,
      label,
      locale,
    );
  }
});

test("translated GitHub catalogs omit English and legacy Pull Request terms", () => {
  const legacyTerms: Record<string, RegExp[]> = {
    es: [/solicitudes? de extracción/iu],
    ko: [/풀 리퀘스트/u],
  };
  for (const [locale, { translation }] of Object.entries(resources)) {
    if (locale === "en" || locale === "de" || locale === "pt-BR") {
      continue;
    }
    for (const [key, message] of Object.entries(flattenMessageCatalog(translation))) {
      assert.doesNotMatch(message, /pull[ -]?requests?/iu, `${locale}:${key}: ${message}`);
      for (const legacy of legacyTerms[locale] ?? []) {
        assert.doesNotMatch(message, legacy, `${locale}:${key}: ${message}`);
      }
    }
  }
});

test("Pull Request open statuses use canonical localized terminology", () => {
  const expected = {
    en: "Open",
    "zh-CN": "开放",
    "zh-TW": "開放",
    ja: "オープン",
    ko: "열림",
    de: "Offen",
    fr: "Ouverte",
    es: "Abierta",
    "pt-BR": "Aberta",
    ru: "Открыт",
  } as const;
  for (const [locale, label] of Object.entries(expected)) {
    assert.equal(
      resources[locale as keyof typeof resources].translation.workspace.prOpen,
      label,
      locale,
    );
  }
  assert.ok(
    resources["zh-CN"].translation.workspace.prNoOpenPullRequest.includes("开放的拉取请求"),
  );
  assert.ok(
    resources["zh-TW"].translation.workspace.prNoOpenPullRequest.includes("開放的拉取請求"),
  );
});

test("Pull Request list tabs are localized in every catalog", () => {
  const expected = {
    en: ["{{count}} Open", "{{count}} Closed"],
    "zh-CN": ["{{count}}开放", "{{count}}已关闭"],
    "zh-TW": ["{{count}}開放", "{{count}}已關閉"],
    ja: ["{{count}}件オープン", "{{count}}件クローズ"],
    ko: ["열림 {{count}}", "닫힘 {{count}}"],
    de: ["{{count}} Offen", "{{count}} Geschlossen"],
    fr: ["{{count}} Ouvertes", "{{count}} Fermées"],
    es: ["{{count}} Abiertos", "{{count}} Cerrados"],
    "pt-BR": ["{{count}} Abertos", "{{count}} Fechados"],
    ru: ["{{count}} Открытые", "{{count}} Закрытые"],
  } as const;
  for (const [locale, labels] of Object.entries(expected)) {
    const { workspace } = resources[locale as keyof typeof resources].translation;
    assert.deepEqual([workspace.prListTabOpen, workspace.prListTabClosed], labels, locale);
  }
});

test("GitHub CJK catalogs omit unconditional placeholder spaces and render script-aware spacing", () => {
  const forbidden =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}] \{\{|\}\} [\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  for (const locale of ["zh-CN", "zh-TW", "ja"] as const) {
    for (const [key, message] of Object.entries(
      flattenMessageCatalog(resources[locale].translation),
    )) {
      assert.doesNotMatch(message, forbidden, `${locale}:${key} = ${JSON.stringify(message)}`);
    }
  }

  const i18n = i18next.createInstance();
  void i18n.use(cjkSpacingPlugin).init({
    resources,
    lng: "zh-CN",
    fallbackLng: "en",
    interpolation: { escapeValue: false },
  });

  assert.equal(i18n.t("workspace.prListTabOpen", { count: 3 }), "3 开放");
  assert.equal(
    i18n.t("workspace.prNoOpenPullRequest", { branch: "main" }),
    "分支 main 没有开放的拉取请求。",
  );
  assert.equal(
    i18n.t("workspace.prNoOpenPullRequest", { branch: "主分支" }),
    "分支主分支没有开放的拉取请求。",
  );
  assert.equal(
    i18n.t("workspace.prReviewThreadOnFile", { path: "src/index.ts" }),
    "评论于 src/index.ts",
  );
  assert.equal(i18n.t("workspace.prReviewThreadOnFile", { path: "说明.md" }), "评论于说明.md");
  assert.equal(
    i18n.t("github.connectedAs", { lng: "zh-TW", login: "octocat" }),
    "以 @octocat 身份連接",
  );
  assert.equal(
    i18n.t("github.connectedAs", { lng: "ja", login: "octocat" }),
    "@octocat として接続済み",
  );
  assert.equal(
    i18n.t("workspace.prNoOpenPullRequest", { lng: "ko", branch: "main" }),
    "브랜치 main에 열린 끌어오기 요청이 없습니다.",
  );
});

function placeholders(catalog: Parameters<typeof flattenMessageCatalog>[0]) {
  return Object.fromEntries(
    Object.entries(flattenMessageCatalog(catalog)).map(([key, message]) => [
      key,
      [
        ...(message.match(/\{\{\s*[^{}]+\s*\}\}/gu) ?? []),
        ...(message.match(/<\/?[A-Za-z][^>]*>/gu) ?? []),
      ].sort(),
    ]),
  );
}
