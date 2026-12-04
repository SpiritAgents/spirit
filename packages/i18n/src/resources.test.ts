import assert from "node:assert/strict";
import { test } from "vitest";

import { product } from "@spiritagent/product";
import i18nHost from "./host.js";
import { resources } from "./resources.js";

const UNCONDITIONAL_CJK_PLACEHOLDER_SPACE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}] \{\{|\}\} [\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const STATIC_CJK_SPACING_VIOLATION =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}](?:[A-Za-z0-9`]|\/[A-Za-z0-9_-])|[A-Za-z0-9`][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function stripStaticExemptTokens(value: string): string {
  return value.replace(/\{\{[^{}]+\}\}/gu, " ").replace(/`[^`]+`/gu, "` `");
}

function flattenStrings(record: unknown, prefix = ""): Array<[string, string]> {
  if (typeof record === "string") {
    return [[prefix, record]];
  }
  if (!record || typeof record !== "object") {
    return [];
  }
  return Object.entries(record).flatMap(([key, value]) =>
    flattenStrings(value, prefix ? `${prefix}.${key}` : key),
  );
}

test("all locales expose the same translation keys", () => {
  const expected = Object.keys(resources.en.translation).sort();
  for (const locale of Object.values(resources)) {
    assert.deepEqual(Object.keys(locale.translation).sort(), expected);
  }
});

test("trigger authorization hints localize their navigation link with the contribution name", () => {
  for (const [locale, { translation }] of Object.entries(resources)) {
    const message = translation.automations.trigger.authorizationRequired;
    assert.equal(message.match(/<authorize>/g)?.length, 1, locale);
    assert.equal(message.match(/<\/authorize>/g)?.length, 1, locale);
    assert.match(message, /<authorize>[^<]*{{name}}[^<]*<\/authorize>/, locale);
  }
});

test("Automation trigger contribution groups use the same Automation semantics as the product", () => {
  const expected = {
    en: "Automation Triggers",
    "zh-CN": "自动化触发器",
    "zh-TW": "自動化觸發器",
    ja: "オートメーショントリガー",
    ko: "자동화 트리거",
    de: "Automatisierungs-Trigger",
    fr: "Déclencheurs d’automatisation",
    es: "Disparadores de automatización",
    "pt-BR": "Gatilhos de automação",
    ru: "Триггеры автоматизации",
  } as const;
  for (const [locale, label] of Object.entries(expected)) {
    assert.equal(
      resources[locale as keyof typeof resources].translation.marketplace
        .contributionGroupAutomationTriggers,
      label,
      locale,
    );
  }
});

test("all locales define compaction shimmer labels", () => {
  for (const [locale, { translation }] of Object.entries(resources)) {
    assert.ok(translation.app.reasoningCompactingActive.trim().length > 0, locale);
    assert.ok(translation.app.reasoningCompactingIdle.trim().length > 0, locale);
  }
  assert.equal(resources["zh-CN"].translation.app.reasoningCompactingActive, "压缩");
  assert.equal(resources["zh-CN"].translation.app.reasoningCompactingIdle, "压缩");
  assert.equal(resources["zh-TW"].translation.app.reasoningCompactingActive, "壓縮");
  assert.equal(resources["zh-TW"].translation.app.reasoningCompactingIdle, "壓縮");
  assert.equal(resources["zh-TW"].translation.app.modelPickerThinking, "思考");
});

test("all locales define process.delegated labels and omit removed tool keys", () => {
  for (const [locale, { translation }] of Object.entries(resources)) {
    const tool = translation.tool as Record<string, unknown>;
    assert.equal("lazyToolDescribe" in tool, false, locale);
    assert.equal("lazyToolDescribe_running" in tool, false, locale);
    assert.equal("lazyToolDescribe_succeeded" in tool, false, locale);
    assert.equal("executeOutput" in tool, false, locale);
    assert.ok(translation.process.delegated_one.trim().length > 0, locale);
    assert.ok(translation.process.delegated_other.trim().length > 0, locale);
  }
});

test("all locales define composer addContext labels and omit removed insert keys", () => {
  for (const [locale, { translation }] of Object.entries(resources)) {
    const composer = translation.composer as Record<string, unknown>;
    assert.equal("openInsertPanel" in composer, false, locale);
    assert.equal("insert" in composer, false, locale);
    assert.equal("insertWorkspaceFile" in composer, false, locale);
    assert.ok(translation.composer.addContext.trim().length > 0, locale);
    assert.ok(translation.composer.referenceWorkspaceFile.trim().length > 0, locale);
  }
  assert.equal(resources.en.translation.composer.addContext, "Add Context");
  assert.equal(resources["zh-CN"].translation.composer.addContext, "附加上下文");
  assert.equal(resources["zh-TW"].translation.composer.addContext, "附加上下文");
});

test("unspaced CJK locale catalogs omit unconditional spaces around interpolation placeholders", () => {
  for (const locale of ["zh-CN", "zh-TW", "ja"] as const) {
    const violations = flattenStrings(resources[locale].translation)
      .filter(([, value]) => UNCONDITIONAL_CJK_PLACEHOLDER_SPACE.test(value))
      .map(([key, value]) => `${locale}:${key} = ${JSON.stringify(value)}`);
    assert.deepEqual(violations, []);
  }
});

test("unspaced CJK locale catalogs include spaces at static CJK/Latin-or-digit boundaries", () => {
  for (const locale of ["zh-CN", "zh-TW", "ja"] as const) {
    const violations = flattenStrings(resources[locale].translation)
      .filter(([, value]) => STATIC_CJK_SPACING_VIOLATION.test(stripStaticExemptTokens(value)))
      .map(([key, value]) => `${locale}:${key} = ${JSON.stringify(value)}`);
    assert.deepEqual(violations, []);
  }
});

test("host i18n renders dynamic CJK and Latin values with script-aware spacing", () => {
  assert.equal(
    i18nHost.t("marketplace.seeMoreWithCount", {
      lng: "zh-CN",
      names: "小米、智谱 AI、自定义",
      count: 29,
    }),
    "查看小米、智谱 AI、自定义及另外 29 个",
  );
  assert.equal(
    i18nHost.t("marketplace.seeMoreWithCount", {
      lng: "zh-CN",
      names: "OpenAI、Anthropic",
      count: 29,
    }),
    "查看 OpenAI、Anthropic 及另外 29 个",
  );
  assert.equal(
    i18nHost.t("marketplace.seeMoreWithCount", {
      lng: "zh-TW",
      names: "小米、智譜 AI、自訂",
      count: 29,
    }),
    "檢視小米、智譜 AI、自訂及另外 29 個",
  );
  assert.equal(
    i18nHost.t("marketplace.seeMoreWithCount", {
      lng: "ja",
      names: "小米、智譜 AI、カスタム",
      count: 29,
    }),
    "小米、智譜 AI、カスタムと他 29 件を表示",
  );
  assert.equal(
    i18nHost.t("marketplace.seeMoreWithCount", {
      lng: "ko",
      names: "샤오미, 지푸 AI, 사용자 지정",
      count: 29,
    }),
    "샤오미, 지푸 AI, 사용자 지정 외 29개 보기",
  );
  assert.equal(
    i18nHost.t("threadSidebar.newThreadInWorkspace", { lng: "zh-CN", workspace: "我的项目" }),
    "在我的项目新建线程",
  );
  assert.equal(
    i18nHost.t("threadSidebar.newThreadInWorkspace", { lng: "zh-CN", workspace: "spirit" }),
    "在 spirit 新建线程",
  );
  assert.equal(i18nHost.t("workspace.closeTab", { lng: "zh-CN", label: "Git" }), "关闭 Git 选项卡");
  assert.equal(i18nHost.t("workspace.closeTab", { lng: "zh-CN", label: "终端" }), "关闭终端选项卡");
  assert.equal(
    i18nHost.t("tool.backgroundTaskStatus_completed", { lng: "zh-CN", task: "任务" }),
    "任务完成",
  );
  assert.equal(i18nHost.t("tool.waitForTask", { lng: "zh-CN", task: "任务" }), "等待任务完成");
  assert.equal(i18nHost.t("tray.openApp", { lng: "zh-CN" }), `打开 ${product.name}`);
  assert.equal(i18nHost.t("titleBar.hideApp", { lng: "zh-CN", appName: "应用" }), "隐藏应用");
  assert.equal(
    i18nHost.t("titleBar.hideApp", { lng: "zh-CN", appName: product.name }),
    `隐藏 ${product.name}`,
  );
  assert.equal(
    i18nHost.t("titleBar.versionDetail", { lng: "zh-CN", version: "1.0.0" }),
    "版本 1.0.0",
  );
  assert.equal(
    i18nHost.t("approval.title.createAutomationHourly", { lng: "zh-CN", title: "Daily Sync" }),
    "创建每小时运行的 Daily Sync",
  );
  assert.equal(
    i18nHost.t("approval.title.createAutomationHourly", { lng: "zh-CN", title: "每日汇报" }),
    "创建每小时运行的每日汇报",
  );
  assert.equal(
    i18nHost.t("app.modelPickerServiceTierInputLimit", {
      lng: "zh-CN",
      tokens: "272K",
      tier: "快速",
    }),
    "当输入超过 272K 时，快速不可用。",
  );
  assert.equal(
    i18nHost.t("tool.searchQueryInGlob", { lng: "zh-CN", query: "foo", glob: "*.ts" }),
    "foo 于 *.ts",
  );
  assert.equal(
    i18nHost.t("tool.searchQueryInGlob", { lng: "zh-TW", query: "foo", glob: "**/*" }),
    "foo 在 **/* 中",
  );
});
